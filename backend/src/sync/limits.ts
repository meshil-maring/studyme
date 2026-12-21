import { sql } from 'drizzle-orm';

import { createThrottle } from '../ai/throttle.ts';
import type { Db } from '../db/client.ts';
import type { Change } from './sync.ts';

// Limits on what one account may sync (POST /api/sync), so one account can't load the server or
// grow the database without end:
// - syncs a minute (SYNC_PER_MINUTE). The app syncs every 20 s and when it comes to the front; a first
//   sync on a new device sends up to 100 requests back to back. A refused sync only waits: the next one
//   carries on from the same cursor.
// - how much synced data one account may hold (SYNC_MAX_MB). A safety cap no real student should reach.
//   At the cap, a sync that would make the account's data bigger is refused; one that doesn't (most edits,
//   and deletions) still goes through. Nothing synced is removed from the server, deletions included, so
//   deleting doesn't bring an account back under.

export type SyncLimitsConfig = {
  /** Most syncs one account may make in a minute; 0 = no limit. */
  perMinute: number;
  /** Most bytes of synced data one account may hold; 0 = no limit. */
  maxBytes: number;
};

/** Each stored row counts this much on top of its data: what Postgres keeps for a row and its index entries. */
export const ROW_BYTES = 100;
/** A row being deleted may grow by this much (its deleted_at time) without counting, even at the cap. */
export const DELETION_BYTES = 64;
/** How long a measured total stands, with what was saved since added to it, before it is measured again. */
const ESTIMATE_MS = 10 * 60_000;
/** How recent a measurement must be to refuse a sync on it. */
const FRESH_MS = 60_000;

export type SyncRefusal =
  | { status: 429; retryAfterSeconds: number; body: { error: string; code: 'sync_too_often'; retryAfterSeconds: number } }
  | { status: 413; body: { error: string; code: 'sync_full'; usedBytes: number; limitBytes: number } };

const MB = 1024 * 1024;
const mbText = (bytes: number) => `${Math.round(bytes / MB)} MB`;

/** The bytes a sync's rows bring: their JSON plus ROW_BYTES each (an upper bound for what it adds). */
export function incomingBytes(changes: Change[]): number {
  return changes.reduce((sum, c) => sum + Buffer.byteLength(JSON.stringify(c.data)) + ROW_BYTES, 0);
}

/** What the account's synced rows take in the database: each row's stored data plus ROW_BYTES. */
export async function storedBytes(db: Db, userId: string): Promise<number> {
  const result = await db.execute(sql`
    SELECT coalesce(sum(pg_column_size(data) + ${ROW_BYTES}), 0) AS bytes FROM synced_rows WHERE user_id = ${userId}`);
  return Number((result.rows[0] as { bytes: string | number } | undefined)?.bytes ?? 0);
}

/**
 * How many bytes saving these changes would add: a new row its data plus ROW_BYTES, a stored row how much
 * bigger it gets (less DELETION_BYTES when it is being deleted). Both sides are measured the same way, as
 * Postgres prints the JSON, so an unchanged row adds 0. Negative when the rows get smaller.
 */
export async function growthOf(db: Db, userId: string, changes: Change[]): Promise<number> {
  if (changes.length === 0) return 0;
  const incoming = changes.map((c) => sql`(${c.table}, ${c.id}, ${JSON.stringify(c.data)}::jsonb)`);
  const result = await db.execute(sql`
    WITH incoming (table_name, row_id, data) AS (VALUES ${sql.join(incoming, sql`, `)})
    SELECT coalesce(sum(
      CASE
        WHEN s.row_id IS NULL THEN octet_length(i.data::text) + ${ROW_BYTES}
        WHEN s.data->>'deleted_at' IS NULL AND i.data->>'deleted_at' IS NOT NULL
          THEN greatest(octet_length(i.data::text) - octet_length(s.data::text) - ${DELETION_BYTES}, 0)
        ELSE octet_length(i.data::text) - octet_length(s.data::text)
      END), 0) AS growth
      FROM incoming i
      LEFT JOIN synced_rows s ON s.user_id = ${userId} AND s.table_name = i.table_name AND s.row_id = i.row_id`);
  return Number((result.rows[0] as { growth: string | number } | undefined)?.growth ?? 0);
}

export type SyncLimits = {
  /** Null when this sync may go ahead; else why not. Counts the sync towards the minute's limit. */
  check(db: Db, userId: string, changes: Change[], now?: number): Promise<SyncRefusal | null>;
  /** After a sync was saved: adds what it brought to the account's estimate. */
  saved(userId: string, changes: Change[]): void;
};

export function createSyncLimits(config: SyncLimitsConfig): SyncLimits {
  const syncs = createThrottle(config.perMinute);
  // Per account: the last measured total, when, and what was saved since (an over-estimate).
  const known = new Map<string, { measured: number; at: number; added: number }>();

  async function measure(db: Db, userId: string, now: number): Promise<number> {
    const measured = await storedBytes(db, userId);
    if (known.size > 10_000) {
      for (const [id, entry] of known) if (now - entry.at > ESTIMATE_MS) known.delete(id);
    }
    known.set(userId, { measured, at: now, added: 0 });
    return measured;
  }

  async function used(db: Db, userId: string, now: number, within: number): Promise<number> {
    const entry = known.get(userId);
    if (entry && now - entry.at < within) return entry.measured + entry.added;
    return measure(db, userId, now);
  }

  return {
    async check(db, userId, changes, now = Date.now()) {
      if (!syncs.take(userId, now)) {
        const retryAfterSeconds = syncs.waitSeconds(userId, now);
        return {
          status: 429,
          retryAfterSeconds,
          body: {
            error: `This account synced more than ${config.perMinute} times in a minute. Syncing carries on in a moment.`,
            code: 'sync_too_often',
            retryAfterSeconds,
          },
        };
      }
      if (config.maxBytes <= 0 || changes.length === 0) return null;
      const bringing = incomingBytes(changes);
      if ((await used(db, userId, now, ESTIMATE_MS)) + bringing <= config.maxBytes) return null;

      // Near the cap: look properly before refusing.
      const usedBytes = await used(db, userId, now, FRESH_MS);
      if (usedBytes + bringing <= config.maxBytes) return null;
      const growth = await growthOf(db, userId, changes);
      if (growth <= 0 || usedBytes + growth <= config.maxBytes) return null;
      return {
        status: 413,
        body: {
          error:
            `Your notes, cards and study history take up ${mbText(usedBytes)}, the most one account can sync ` +
            `(${mbText(config.maxBytes)}). Changes that add more stay on this device and aren't synced; everything ` +
            'already synced is kept.',
          code: 'sync_full',
          usedBytes,
          limitBytes: config.maxBytes,
        },
      };
    },
    saved(userId, changes) {
      const entry = known.get(userId);
      if (entry) entry.added += incomingBytes(changes);
    },
  };
}
