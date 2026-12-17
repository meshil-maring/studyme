import { and, eq, ne, sql } from 'drizzle-orm';

import { indiaDateText } from '../ai/usage.ts';
import type { Db } from '../db/client.ts';
import { files, storageOverages } from '../db/schema.ts';
import { holderOf, onPlanOf } from '../members/household.ts';
import { planOf } from '../plans/service.ts';

// Each plan's file storage: what is stored, and what the plan gives (src/plans). Everything stored counts
// (attachments, AI apps' images, handwriting imports and the drawings they keep); profile photos don't.
// A main account and the users it added (src/members) share one plan, so their files count together.
// Being over, after moving to a smaller plan, stops new files until the plan is back under. Nothing is
// removed for it, except on Free long after a paid plan ended (retention.ts).

export const MB = 1024 * 1024;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Bytes stored on the user's plan: theirs, and everyone else's on it (src/members), not counting `exceptKey`
 * (a file being replaced, or uploaded again).
 */
export async function usedBytes(db: Db | Tx, userId: string, exceptKey = ''): Promise<number> {
  const [row] = await db
    .select({ total: sql<string | number>`coalesce(sum(${files.size}), 0)` })
    .from(files)
    .where(and(onPlanOf(files.userId, userId), ne(files.key, exceptKey)));
  return Number(row?.total ?? 0);
}

/** A size for people: 350 KB, 1.5 MB, 100 MB, 10 GB. */
export function sizeText(bytes: number): string {
  const round = (n: number) => (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10);
  if (bytes >= 1024 * MB) return `${round(bytes / (1024 * MB))} GB`;
  if (bytes >= MB) return `${round(bytes / MB)} MB`;
  return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
}

/**
 * Until when the extra files of an account on Free are kept, now that its paid plan has ended
 * (retention.ts); null when no date is set for them. The date is the plan holder's, for everyone on it.
 */
export async function keptUntil(db: Db, userId: string): Promise<Date | null> {
  const [row] = await db.select({ at: storageOverages.deleteAfter }).from(storageOverages).where(eq(storageOverages.userId, holderOf(userId)));
  return row ? new Date(row.at) : null;
}

/** Why a file can't be stored: the message for the user, and the numbers for the app. */
export type StorageRefusal = { message: string; code: 'storage_full'; usedBytes: number; limitBytes: number };

/** A refusal as the JSON the app gets with a 413: `{ error, code: 'storage_full', usedBytes, limitBytes }`. */
export const refusalBody = ({ message, ...numbers }: StorageRefusal) => ({ error: message, ...numbers });

/**
 * Null when `size` more bytes fit in the user's plan storage (not counting `exceptKey`, a file being
 * replaced); else what to tell them.
 */
export async function storageRefusal(db: Db, userId: string, size: number, exceptKey = ''): Promise<StorageRefusal | null> {
  const [used, mine] = await Promise.all([usedBytes(db, userId, exceptKey), planOf(db, userId)]);
  const limit = mine.plan.storageMb * MB;
  if (used + size <= limit) return null;
  const plan = `${mine.plan.name} plan`;
  const left = limit - used;
  const until = left < 0 && mine.source === 'free' ? await keptUntil(db, userId) : null;
  const kept = until
    ? `Everything you have is kept until ${indiaDateText(until)}; after that, your oldest files are deleted until the rest fit. Delete`
    : 'Everything you have is kept: delete';
  const message =
    left < 0
      ? `Your files take up ${sizeText(used)}, more than the ${sizeText(limit)} your ${plan} includes, so nothing new can be ` +
        `stored. ${kept} files you no longer need to get back under ${sizeText(limit)}.`
      : left === 0
        ? `Your ${plan}'s ${sizeText(limit)} of file storage is full. Delete files you no longer need to make room.`
        : `This file needs ${sizeText(size)}, but only ${sizeText(left)} of your ${plan}'s ${sizeText(limit)} of file storage ` +
          'is left. Delete files you no longer need to make room.';
  return { message, code: 'storage_full', usedBytes: used, limitBytes: limit };
}
