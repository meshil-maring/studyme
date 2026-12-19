import { createHash } from 'node:crypto';

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';

import { dayOf, nextReset, untilText } from '../ai/usage.ts';
import type { Db } from '../db/client.ts';
import { mcpIdempotency, mcpUsage } from '../db/schema.ts';
import { planHolderOf } from '../members/household.ts';
import { PATH_READ_TOOLS } from './path-tools.ts';
import { REMINDER_READ_TOOLS } from './reminder-tools.ts';

// How many changes AI apps may make through MCP each day: the plan's mcpWritesPerDay (null = no
// daily limit). The rules:
// - Reads never count (READ_TOOLS). Every other tool is a change.
// - One tool call is one change, however many records it touches (add_cards with 200 cards counts
//   once). Each call in a JSON-RPC batch counts on its own.
// - A change is counted before it runs, so two at once can't both take the last one, and given back
//   if it fails (an error answer or an exception): only changes that work count.
// - Sent again with the same idempotency_key, a change gets its first answer back without being made
//   or counted again (for a day).
// - Days start at midnight India time, like AI credits.
// - Plans with no daily limit are still counted: a paid plan's day over MCP_FLAG_WRITES_PER_DAY is
//   flagged for review, never blocked. The per-minute limits (routes.ts) apply to every plan.
// - A main account and the users it added (src/members) share one plan, so one day's count: it is kept
//   under the main account, whichever of them the AI app works for.

/** Tools that only read. Every other tool changes the account, and counts. */
export const READ_TOOLS: ReadonlySet<string> = new Set([
  'get_study_stats',
  'list_decks',
  'get_deck',
  'list_folders',
  'list_notes',
  'get_note',
  'get_note_part',
  'list_note_attachments',
  ...PATH_READ_TOOLS,
  ...REMINDER_READ_TOOLS,
]);

export const isWriteTool = (name: string) => !READ_TOOLS.has(name);

/** A change counted on a plan's day (`userId`: the plan holder), until it is given back. */
export type CountedWrite = { userId: string; day: string };

/**
 * Counts one change on the user's plan's day if its daily `limit` (null = none) has room: what was
 * counted and the day's total, or null when the day's changes are used up.
 */
export async function countWrite(db: Db, user: string, limit: number | null, now = new Date()): Promise<{ counted: CountedWrite; writes: number } | null> {
  if (limit !== null && limit < 1) return null;
  const userId = await planHolderOf(db, user);
  const day = dayOf(now);
  const [row] = await db
    .insert(mcpUsage)
    .values({ userId, day, writes: 1 })
    .onConflictDoUpdate({
      target: [mcpUsage.userId, mcpUsage.day],
      set: { writes: sql`${mcpUsage.writes} + 1` },
      ...(limit === null ? {} : { setWhere: sql`${mcpUsage.writes} + 1 <= ${limit}` }),
    })
    .returning({ writes: mcpUsage.writes });
  return row ? { counted: { userId, day }, writes: row.writes } : null;
}

/** Gives a counted change back: it failed. */
export async function giveBack(db: Db, { userId, day }: CountedWrite): Promise<void> {
  await db
    .update(mcpUsage)
    .set({ writes: sql`greatest(${mcpUsage.writes} - 1, 0)` })
    .where(and(eq(mcpUsage.userId, userId), eq(mcpUsage.day, day)));
}

/** Changes AI apps made today (India time) on the user's plan, for everyone on it. */
export async function writesToday(db: Db, user: string, now = new Date()): Promise<number> {
  const userId = await planHolderOf(db, user);
  const [row] = await db
    .select({ writes: mcpUsage.writes })
    .from(mcpUsage)
    .where(and(eq(mcpUsage.userId, userId), eq(mcpUsage.day, dayOf(now))));
  return row?.writes ?? 0;
}

/** Flags the day for review the first time it goes over `threshold` changes (0 = never). True when it flagged it now. */
export async function flagIfOver(db: Db, { userId, day }: CountedWrite, writes: number, threshold: number): Promise<boolean> {
  if (threshold < 1 || writes <= threshold) return false;
  const flagged = await db
    .update(mcpUsage)
    .set({ flaggedAt: new Date().toISOString() })
    .where(and(eq(mcpUsage.userId, userId), eq(mcpUsage.day, day), isNull(mcpUsage.flaggedAt)))
    .returning({ day: mcpUsage.day });
  return flagged.length > 0;
}

const changes = (n: number) => `${n} ${n === 1 ? 'change' : 'changes'}`;

/** What the AI app is told when the day's changes are used up. */
export function limitMessage(limit: number, planName: string, now = new Date()): string {
  return (
    `Today's ${changes(limit)} from AI apps on the ${planName} plan ${limit === 1 ? 'is' : 'are'} used up, so this change ` +
    `was not made. Reading still works, and changes can be made again after midnight India time (${untilText(nextReset(now), now)}).`
  );
}

// ---------------------------------------------------------------------------------------------------
// idempotency_key: the same change sent again gets its first answer.

/** How long a key keeps its answer. */
export const KEY_HOURS = 24;
/** A change held this long without an answer was cut off (the server stopped): its key may run again. */
const CUT_OFF_MINUTES = 10;

export const KEY_USED_FOR_OTHER =
  'This idempotency_key was already used for a different change. Use a new key for each change, and the same key only to retry that same change.';
export const KEY_STILL_RUNNING =
  'This change (the same idempotency_key) is still being made. Wait a moment, then send it again with the same key to get its answer.';

/** A tool's arguments as text with the keys in order, so the same arguments always read the same. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Fingerprint of a call: the tool and its arguments. */
export const argsHash = (tool: string, args: unknown) => createHash('sha256').update(`${tool}\n${stableJson(args)}`).digest('hex');

export type Claim =
  /** Not seen before: the key is now held for this change, so run it. */
  | { kind: 'new' }
  /** Made before: send back this answer. */
  | { kind: 'done'; result: CallToolResult }
  /** The same change is being made right now. */
  | { kind: 'running' }
  /** The key was used for a different change. */
  | { kind: 'other' };

/** Holds `key` for this change, or says what became of it before. */
export async function claimKey(db: Db, userId: string, key: string, tool: string, hash: string, now = new Date()): Promise<Claim> {
  const dayAgo = new Date(now.getTime() - KEY_HOURS * 3_600_000).toISOString();
  const cutOff = new Date(now.getTime() - CUT_OFF_MINUTES * 60_000).toISOString();
  // A key older than a day, or a change cut off while being made, is free again.
  await db
    .delete(mcpIdempotency)
    .where(
      and(
        eq(mcpIdempotency.userId, userId),
        eq(mcpIdempotency.key, key),
        or(lt(mcpIdempotency.createdAt, dayAgo), and(isNull(mcpIdempotency.result), lt(mcpIdempotency.createdAt, cutOff))),
      ),
    );
  const held = await db
    .insert(mcpIdempotency)
    .values({ userId, key, tool, argsHash: hash, createdAt: now.toISOString() })
    .onConflictDoNothing()
    .returning({ key: mcpIdempotency.key });
  if (held.length > 0) return { kind: 'new' };
  const [row] = await db
    .select()
    .from(mcpIdempotency)
    .where(and(eq(mcpIdempotency.userId, userId), eq(mcpIdempotency.key, key)));
  // Gone again in between (its change just failed): busy for now, and sending it again runs it.
  if (!row) return { kind: 'running' };
  if (row.tool !== tool || row.argsHash !== hash) return { kind: 'other' };
  return row.result ? { kind: 'done', result: row.result as CallToolResult } : { kind: 'running' };
}

/** Keeps the answer of a change made with a key. */
export async function keepAnswer(db: Db, userId: string, key: string, result: CallToolResult): Promise<void> {
  await db
    .update(mcpIdempotency)
    .set({ result: result as Record<string, unknown> })
    .where(and(eq(mcpIdempotency.userId, userId), eq(mcpIdempotency.key, key)));
}

/** Lets a key go when its change failed or was refused, so sending it again runs it. */
export async function releaseKey(db: Db, userId: string, key: string): Promise<void> {
  await db.delete(mcpIdempotency).where(and(eq(mcpIdempotency.userId, userId), eq(mcpIdempotency.key, key), isNull(mcpIdempotency.result)));
}

/** Removes keys older than a day (the hourly sweep). */
export async function removeOldKeys(db: Db, now = new Date()): Promise<number> {
  const dayAgo = new Date(now.getTime() - KEY_HOURS * 3_600_000).toISOString();
  const removed = await db.delete(mcpIdempotency).where(lt(mcpIdempotency.createdAt, dayAgo)).returning({ key: mcpIdempotency.key });
  return removed.length;
}
