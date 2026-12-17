import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';

import { audit } from '../account/audit.ts';
import { composeEmail } from '../account/emails.ts';
import { indiaDateText } from '../ai/usage.ts';
import type { Db } from '../db/client.ts';
import { files, storageOverages, user } from '../db/schema.ts';
import { refusedForGood, type Email, type Mailer } from '../email.ts';
import { onPlanOf } from '../members/household.ts';
import { PAID_SOURCES } from '../plans/catalog.ts';
import { currentPlan, planInForce } from '../plans/service.ts';
import { lockUser, writeChanges, type SyncedTable } from '../sync/sync.ts';
import { MB, sizeText, usedBytes } from './quota.ts';
import type { FileStorage } from './storage.ts';

// How long files over Free's storage are kept once a paid plan has ended: STORAGE_KEEP_MONTHS (12; 0 =
// for good). Otherwise someone could pay for one month, store 10 GB and have it kept for ever.
//
// Only accounts on Free that had a paid plan, and whose files take up more than Free gives, are counted
// (storage_overages). Anyone on a plan is left alone, however much they store, and so is an account that
// only ever had the free trial or a plan given by hand: their emails say nothing is deleted. Being back
// under, or on a plan again, clears the count, and the months start over if it happens again.
//
// Three emails warn first (WARNINGS), each with the date. When it comes, the oldest uploads go until the
// rest fit in Free's storage. Written notes, flashcards and handwriting drawn in the app are never
// touched. Nothing is deleted unless the last warning was accepted by the email service at least
// LAST_NOTICE_DAYS ago, so a server that couldn't send emails only ever deletes later, never unannounced.
//
// A main account and the users it added (src/members) are one plan: their files count together, the
// count and the emails are the main account's, and the oldest files of any of them go first.

const DAY_MS = 86_400_000;

/** How long before the date each warning goes out, earliest first. */
export const WARNINGS = [{ beforeDays: 90 }, { beforeDays: 30 }, { beforeDays: 7 }] as const;
/** The least time between the last warning and the first file deleted. */
export const LAST_NOTICE_DAYS = 7;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const freeLimit = async (db: Db) => (await currentPlan(db, 'free')).storageMb * MB;

/**
 * Brings storage_overages up to date at `now`: an account newly over gets its date, `months` from now, and
 * one back under, or on a plan again, is let go. With `months` 0 every account is let go.
 */
export async function trackOverages(db: Db, months: number, now = new Date()): Promise<{ started: number; cleared: number }> {
  if (months <= 0) return { started: 0, cleared: (await db.delete(storageOverages).returning({ id: storageOverages.userId })).length };
  const limit = await freeLimit(db);
  const at = now.toISOString();
  const stored = (userId: ReturnType<typeof sql>) => sql`(SELECT coalesce(sum(f.size), 0) FROM files f WHERE ${onPlanOf(sql`f.user_id`, userId)})`;
  const cleared = await db.execute(sql`
    DELETE FROM storage_overages o
     WHERE ${planInForce(sql`o.user_id`, at)} OR ${stored(sql`o.user_id`)} <= ${limit}::bigint
    RETURNING o.user_id`);
  const started = await db.execute(sql`
    INSERT INTO storage_overages (user_id, over_since, delete_after)
    SELECT paid.user_id, ${at}::timestamptz, ${at}::timestamptz + make_interval(months => ${months}::int)
      FROM (SELECT DISTINCT s.user_id FROM subscriptions s
             WHERE s.source IN (${sql.join(PAID_SOURCES.map((source) => sql`${source}`), sql`, `)}) AND s.starts_at <= ${at}::timestamptz) paid
     WHERE NOT ${planInForce(sql`paid.user_id`, at)} AND ${stored(sql`paid.user_id`)} > ${limit}::bigint
    ON CONFLICT DO NOTHING
    RETURNING user_id`);
  return { started: started.rows.length, cleared: cleared.rows.length };
}

/** What a warning run did. `error`: why it stopped early (the next run tries again). */
export type WarningRun = { sent: number; refused: number; error?: unknown };

/**
 * Sends the warnings that are due at `now`, at most `limit` a run and `pauseMs` apart, soonest date first.
 * A late warning is passed over once the next is due. The last one sets the date at least LAST_NOTICE_DAYS
 * ahead, and says that date. An email the service refuses for good stops that account's files from being
 * deleted (nobody was told); any other failure stops the run, and the next one tries again.
 */
export async function sendOverageWarnings(
  db: Db,
  mailer: Mailer,
  { appURL, now = new Date(), limit = 500, pauseMs = 600 }: { appURL: string; now?: Date; limit?: number; pauseMs?: number },
): Promise<WarningRun> {
  const run: WarningRun = { sent: 0, refused: 0 };
  const limitBytes = await freeLimit(db);
  const rows = await db
    .select({ overage: storageOverages, email: user.email, name: user.name })
    .from(storageOverages)
    .innerJoin(user, eq(user.id, storageOverages.userId))
    .where(lte(storageOverages.deleteAfter, new Date(now.getTime() + WARNINGS[0].beforeDays * DAY_MS).toISOString()))
    .orderBy(asc(storageOverages.deleteAfter));
  let attempts = 0;
  for (const { overage, email, name } of rows) {
    if (attempts >= limit) break;
    const left = Date.parse(overage.deleteAfter) - now.getTime();
    /** How many warnings are done once this one is. */
    const done = WARNINGS.filter((w) => left <= w.beforeDays * DAY_MS).length;
    if (done <= overage.warnings) continue;
    const last = done === WARNINGS.length;
    const deleteAfter = last ? new Date(Math.max(Date.parse(overage.deleteAfter), now.getTime() + LAST_NOTICE_DAYS * DAY_MS)) : new Date(overage.deleteAfter);
    // Written before sending, so another server's run doesn't send it too.
    const mine = and(eq(storageOverages.userId, overage.userId), eq(storageOverages.warnings, overage.warnings));
    const [claimed] = await db
      .update(storageOverages)
      .set({ warnings: done, warnedAt: now.toISOString(), deleteAfter: deleteAfter.toISOString(), error: null })
      .where(mine)
      .returning({ id: storageOverages.userId });
    if (!claimed) continue;
    const ours = and(eq(storageOverages.userId, overage.userId), eq(storageOverages.warnings, done));
    if (attempts++ > 0 && pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    try {
      await mailer.send(overageEmail({ to: email, name, usedBytes: await usedBytes(db, overage.userId), limitBytes, deleteAfter, appURL }));
      run.sent++;
    } catch (error) {
      if (refusedForGood(error)) {
        await db.update(storageOverages).set({ error: String((error as Error).message).slice(0, 500) }).where(ours);
        run.refused++;
        continue;
      }
      const { warnings, warnedAt, deleteAfter: before, error: earlier } = overage;
      await db.update(storageOverages).set({ warnings, warnedAt, deleteAfter: before, error: earlier }).where(ours);
      return { ...run, error };
    }
  }
  return run;
}

/** What a deleting run did: accounts, and their files and bytes deleted. */
export type DeletionRun = { accounts: number; files: number; bytes: number };

/**
 * Deletes the extra files of accounts whose date has come, oldest first, until the rest fit in Free's
 * storage. Each file is checked again under the account's lock, so subscribing or deleting files stops
 * it at once. At most `limit` files a run; the next run goes on.
 */
export async function deleteExtraFiles(db: Db, storage: FileStorage, { now = new Date(), limit = 500 }: { now?: Date; limit?: number } = {}): Promise<DeletionRun> {
  const run: DeletionRun = { accounts: 0, files: 0, bytes: 0 };
  const limitBytes = await freeLimit(db);
  const due = await db.select({ userId: storageOverages.userId }).from(storageOverages).where(deletionDue(now)).orderBy(asc(storageOverages.deleteAfter));
  for (const { userId } of due) {
    let removed = 0;
    let bytes = 0;
    while (run.files < limit) {
      const file = await db.transaction((tx) => takeOldestExtra(tx, userId, limitBytes, now));
      if (!file) break;
      // After the record is gone; a storage hiccup here only leaves an unreachable file behind.
      await storage.remove(file.key).catch((error: unknown) => console.error('Could not remove a stored file:', error));
      removed += 1;
      bytes += file.size;
      run.files += 1;
    }
    if (removed === 0) continue;
    run.accounts += 1;
    run.bytes += bytes;
    await audit(db, userId, 'storage.extra_files_deleted', { files: removed, bytes });
  }
  return run;
}

/** Accounts whose date has come and whose last warning reached the email service long enough ago. */
const deletionDue = (now: Date) =>
  and(
    lte(storageOverages.deleteAfter, now.toISOString()),
    eq(storageOverages.warnings, WARNINGS.length),
    isNull(storageOverages.error),
    lte(storageOverages.warnedAt, new Date(now.getTime() - LAST_NOTICE_DAYS * DAY_MS).toISOString()),
  );

/**
 * Takes the oldest file on the account's plan off its records, if its extra files are still due to go: the
 * file's own record, and every card or note attachment that shows it, marked deleted so the student's
 * devices drop it at their next sync. Returns the file for the storage to remove, or null when there is
 * nothing to delete. `userId` is the main account, the plan holder; the file may be a user's it added.
 */
async function takeOldestExtra(tx: Tx, userId: string, limitBytes: number, now: Date): Promise<{ key: string; size: number } | null> {
  await lockUser(tx, userId); // the lock a purchase and a sync take
  const [due] = await tx.select({ userId: storageOverages.userId }).from(storageOverages).where(and(eq(storageOverages.userId, userId), deletionDue(now)));
  if (!due) return null;
  const state = await tx.execute(sql`SELECT ${planInForce(sql`${userId}`, now.toISOString())} AS on_plan`);
  if ((state.rows[0] as { on_plan: boolean }).on_plan) return null;
  if ((await usedBytes(tx, userId)) <= limitBytes) return null;
  // Files with an expiry (an import being read, an image no note uses yet) are cleaned up on their own.
  const [oldest] = await tx
    .select({ key: files.key, size: files.size, owner: files.userId })
    .from(files)
    .where(and(onPlanOf(files.userId, userId), isNull(files.expiresAt)))
    .orderBy(asc(files.createdAt), asc(files.key))
    .limit(1);
  if (!oldest) return null;
  // A file of a user the main account added: their records change, under their own lock (their sync's),
  // always taken after the main account's.
  const owner = oldest.owner;
  if (owner !== userId) await lockUser(tx, owner);
  const shown = await tx.execute(sql`
    SELECT table_name, row_id, data, modified_at FROM synced_rows
     WHERE user_id = ${owner} AND table_name IN ('attachments', 'note_attachments')
       AND data->>'remote_key' = ${oldest.key} AND data->>'deleted_at' IS NULL`);
  const rows = shown.rows as { table_name: SyncedTable; row_id: string; data: Record<string, unknown>; modified_at: string | Date }[];
  await writeChanges(
    tx,
    owner,
    rows.map((row) => ({
      table: row.table_name,
      id: row.row_id,
      data: { ...row.data, deleted_at: now.toISOString() },
      // Newer than the row even when the device that wrote it has its clock ahead, so the deletion wins.
      modifiedAt: new Date(Math.max(now.getTime(), new Date(row.modified_at).getTime() + 1)).toISOString(),
    })),
  );
  await tx.delete(files).where(and(eq(files.key, oldest.key), eq(files.userId, owner)));
  return { key: oldest.key, size: oldest.size };
}

/** The email that warns an account's extra files are deleted after `deleteAfter`: which, how much, and how to keep them. */
export function overageEmail({ to, name, usedBytes: used, limitBytes, deleteAfter, appURL }: { to: string; name: string; usedBytes: number; limitBytes: number; deleteAfter: Date; appURL: string }): Email {
  const date = indiaDateText(deleteAfter);
  const limit = sizeText(limitBytes);
  return composeEmail(
    to,
    `Some of your StudyMeAI files will be deleted after ${date}`,
    name,
    [
      `Your paid plan has ended. Your files take up ${sizeText(used)}, and the Free plan includes ${limit}.`,
      `We keep all of them until ${date}. After that, your oldest uploads are deleted until the rest fit in ${limit}: about ${sizeText(Math.max(0, used - limitBytes))} of pictures, PDFs and audio. Deleted files can't be brought back.`,
      'Your written notes and flashcards are not affected.',
      `To keep your files, go back to a plan with enough storage before then. Or delete the files you don't need, so the rest fit in ${limit}. Until ${date} you can open every file and save a copy.`,
    ],
    { url: `${appURL}/account`, label: 'Open StudyMeAI' },
    'You get this email because your files take up more storage than your plan includes.',
  );
}
