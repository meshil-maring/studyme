import { and, eq, ne, sql } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { files } from '../db/schema.ts';
import { planOf } from '../plans/service.ts';

// Each user's file storage: what they store, and what their plan gives them (src/plans). Everything
// stored for a user counts (attachments, AI apps' images, handwriting imports and the drawings they
// keep); profile photos don't. Being over, after moving to a smaller plan, never removes anything: it
// only stops new files until the user is back under.

export const MB = 1024 * 1024;

/** Bytes the user stores, not counting `exceptKey` (a file being replaced, or uploaded again). */
export async function usedBytes(db: Db, userId: string, exceptKey = ''): Promise<number> {
  const [row] = await db
    .select({ total: sql<string | number>`coalesce(sum(${files.size}), 0)` })
    .from(files)
    .where(and(eq(files.userId, userId), ne(files.key, exceptKey)));
  return Number(row?.total ?? 0);
}

/** A size for people: 350 KB, 1.5 MB, 100 MB, 10 GB. */
export function sizeText(bytes: number): string {
  const round = (n: number) => (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10);
  if (bytes >= 1024 * MB) return `${round(bytes / (1024 * MB))} GB`;
  if (bytes >= MB) return `${round(bytes / MB)} MB`;
  return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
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
  const message =
    left < 0
      ? `Your files take up ${sizeText(used)}, more than the ${sizeText(limit)} your ${plan} includes, so nothing new can be ` +
        `stored. Everything you have is kept: delete files you no longer need to get back under ${sizeText(limit)}.`
      : left === 0
        ? `Your ${plan}'s ${sizeText(limit)} of file storage is full. Delete files you no longer need to make room.`
        : `This file needs ${sizeText(size)}, but only ${sizeText(left)} of your ${plan}'s ${sizeText(limit)} of file storage ` +
          'is left. Delete files you no longer need to make room.';
  return { message, code: 'storage_full', usedBytes: used, limitBytes: limit };
}
