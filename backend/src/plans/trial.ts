import { randomUUID } from 'node:crypto';

import { and, asc, eq, gt, isNull, lte, sql } from 'drizzle-orm';

import { composeEmail } from '../account/emails.ts';
import { creditsText } from '../ai/credits.ts';
import { dayOf, indiaTimeText } from '../ai/usage.ts';
import type { Db } from '../db/client.ts';
import { planVersions, subscriptionEmails, subscriptions, user } from '../db/schema.ts';
import { refusedForGood, type Email, type Mailer } from '../email.ts';
import { MB, sizeText } from '../files/quota.ts';
import { TRIAL_PLAN } from './catalog.ts';
import { currentPlan, toPlan, type Plan } from './service.ts';

// Each account's one free trial: TRIAL_DAYS days (7 by default) of Starter, with no card. It starts
// when the account is made (the sign-up hook in src/auth/auth.ts). Accounts made before trials
// existed get theirs the first time the server starts after that (startMissingTrials, which runs
// hourly), so existing users start theirs on launch day. The same sweep catches a sign-up whose
// trial couldn't start. When the trial ends the account is on Free, and nothing is deleted: what
// doesn't fit Free's limits stays, it just can't grow (README "Plans").
//
// Two emails remind the student before it ends: 3 days before (day 5 of 7) and 1 day before (day 7).

const DAY_MS = 86_400_000;

export type TrialReminderKind = 'trial_ends_in_3_days' | 'trial_ends_tomorrow';

/** Earliest first. Each is due from `before` the trial ends until the next one is due (the last: until it ends). */
export const TRIAL_REMINDERS: readonly { kind: TrialReminderKind; before: number }[] = [
  { kind: 'trial_ends_in_3_days', before: 3 * DAY_MS },
  { kind: 'trial_ends_tomorrow', before: DAY_MS },
];

/**
 * Starts the user's free trial at `now`, for `days` days, unless they already had one: one per
 * account, ever (an ended or revoked one counts). Returns the trial, or null when none started.
 */
export async function startTrial(db: Db, userId: string, days: number, now = new Date()): Promise<{ id: string; endsAt: string } | null> {
  if (days <= 0) return null;
  const plan = await currentPlan(db, TRIAL_PLAN);
  const [row] = await db
    .insert(subscriptions)
    .values({
      id: randomUUID(),
      userId,
      planVersionId: plan.versionId,
      source: 'trial',
      startsAt: now.toISOString(),
      endsAt: new Date(now.getTime() + days * DAY_MS).toISOString(),
    })
    // The one-trial-per-account index (subscriptions_one_trial_idx).
    .onConflictDoNothing()
    .returning({ id: subscriptions.id, endsAt: subscriptions.endsAt });
  return row ? { id: row.id, endsAt: new Date(row.endsAt!).toISOString() } : null;
}

/**
 * Starts a free trial at `now` for every user who never had one: on launch day, everyone who signed
 * up before trials existed; after that, anyone whose sign-up couldn't start theirs. Returns how many.
 * A user a main account added (src/members) has the main account's plan, and never a trial of its own.
 */
export async function startMissingTrials(db: Db, days: number, now = new Date()): Promise<number> {
  if (days <= 0) return 0;
  const plan = await currentPlan(db, TRIAL_PLAN);
  const endsAt = new Date(now.getTime() + days * DAY_MS).toISOString();
  const result = await db.execute(sql`
    INSERT INTO subscriptions (id, user_id, plan_version_id, source, starts_at, ends_at)
    SELECT gen_random_uuid()::text, u.id, ${plan.versionId}::bigint, 'trial', ${now.toISOString()}::timestamptz, ${endsAt}::timestamptz
      FROM "user" u
     WHERE NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.source = 'trial')
       AND NOT EXISTS (SELECT 1 FROM account_members m WHERE m.member_id = u.id)
    ON CONFLICT DO NOTHING
    RETURNING id`);
  return result.rows.length;
}

/** What a reminder run did. `error`: why it stopped early (the next run tries again). */
export type ReminderRun = { sent: number; refused: number; error?: unknown };

/**
 * Sends the free trial reminders that are due at `now` (the hourly sweep), at most `limit` a run and
 * `pauseMs` apart, so a whole launch day's worth doesn't hit the email service's rate limit at once.
 * A reminder isn't sent when the trial was revoked or another plan carries on after it, and a late
 * one is skipped once the next is due. An email the service refuses for good (a bad address) isn't
 * tried again; any other failure (the service down, its rate or daily limit) stops the run, and the
 * next run tries again while the reminder is still due.
 */
export async function sendTrialReminders(
  db: Db,
  mailer: Mailer,
  { now = new Date(), limit = 1_000, pauseMs = 600 }: { now?: Date; limit?: number; pauseMs?: number } = {},
): Promise<ReminderRun> {
  const run: ReminderRun = { sent: 0, refused: 0 };
  const free = await currentPlan(db, 'free');
  let attempts = 0;
  // The later reminder first: it has less time left to go out in.
  for (let i = TRIAL_REMINDERS.length - 1; i >= 0 && attempts < limit; i--) {
    const reminder = TRIAL_REMINDERS[i];
    const due = await dueReminders(db, reminder, TRIAL_REMINDERS[i + 1]?.before ?? 0, now, limit - attempts);
    for (const trial of due) {
      const key = { subscriptionId: trial.id, kind: reminder.kind };
      // Written before sending, so another server's run doesn't send it too.
      const [claimed] = await db
        .insert(subscriptionEmails)
        .values({ ...key, sentAt: now.toISOString() })
        .onConflictDoNothing()
        .returning({ id: subscriptionEmails.subscriptionId });
      if (!claimed) continue;
      if (attempts++ > 0 && pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
      const which = and(eq(subscriptionEmails.subscriptionId, key.subscriptionId), eq(subscriptionEmails.kind, key.kind));
      try {
        // endsAt is never null here: dueReminders only finds trials that end.
        await mailer.send(trialReminderEmail({ to: trial.email, name: trial.name, endsAt: new Date(trial.endsAt!), trial: toPlan(trial.version), free, now }));
        run.sent++;
      } catch (error) {
        if (refusedForGood(error)) {
          await db.update(subscriptionEmails).set({ error: String((error as Error).message).slice(0, 500) }).where(which);
          run.refused++;
          continue;
        }
        await db.delete(subscriptionEmails).where(which);
        return { ...run, error };
      }
    }
  }
  return run;
}

/**
 * Trials for which `reminder` is due at `now` and wasn't sent: started, not revoked, ending within
 * `reminder.before` but not yet within `nextBefore` (when the next reminder is due instead), and
 * longer than `reminder.before` (a short trial skips the early reminder). Soonest to end first.
 */
async function dueReminders(db: Db, reminder: (typeof TRIAL_REMINDERS)[number], nextBefore: number, now: Date, limit: number) {
  return db
    .select({
      id: subscriptions.id,
      endsAt: subscriptions.endsAt,
      email: user.email,
      name: user.name,
      version: planVersions,
    })
    .from(subscriptions)
    .innerJoin(user, eq(user.id, subscriptions.userId))
    .innerJoin(planVersions, eq(planVersions.id, subscriptions.planVersionId))
    .where(
      and(
        eq(subscriptions.source, 'trial'),
        isNull(subscriptions.revokedAt),
        lte(subscriptions.startsAt, now.toISOString()),
        lte(subscriptions.endsAt, new Date(now.getTime() + reminder.before).toISOString()),
        gt(subscriptions.endsAt, new Date(now.getTime() + nextBefore).toISOString()),
        sql`${subscriptions.endsAt} - ${subscriptions.startsAt} > ${`${reminder.before / 1000} seconds`}::interval`,
        sql`NOT EXISTS (SELECT 1 FROM subscription_emails e WHERE e.subscription_id = ${subscriptions.id} AND e.kind = ${reminder.kind})`,
        // Nothing to remind about when another plan carries on when the trial ends.
        sql`NOT EXISTS (
          SELECT 1 FROM subscriptions o
           WHERE o.user_id = ${subscriptions.userId} AND o.id <> ${subscriptions.id} AND o.revoked_at IS NULL
             AND o.starts_at <= ${subscriptions.endsAt} AND (o.ends_at IS NULL OR o.ends_at > ${subscriptions.endsAt}))`,
      ),
    )
    .orderBy(asc(subscriptions.endsAt))
    .limit(limit);
}

/** "today", "tomorrow", "in 3 days": from `now` to `then` in India days. */
function whenText(then: Date, now: Date): string {
  const days = Math.round((Date.parse(dayOf(then)) - Date.parse(dayOf(now))) / DAY_MS);
  return days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
}

const changesText = (n: number | null) =>
  n === null ? 'unlimited changes from AI apps like ChatGPT and Claude' : `${n} ${n === 1 ? 'change' : 'changes'} a day from AI apps like ChatGPT and Claude`;

/**
 * The email reminding a student their free trial ends at `endsAt`: when, what Free gives instead of the
 * trial's plan, and that nothing is deleted.
 * PLACEHOLDER (Gate 4, billing): once plans can be bought, add how to keep the trial's plan, with a button
 * (docs/billing-design.md).
 */
export function trialReminderEmail({ to, name, endsAt, trial, free, now }: { to: string; name: string; endsAt: Date; trial: Plan; free: Plan; now: Date }): Email {
  const when = whenText(endsAt, now);
  const storage = (plan: Plan) => sizeText(plan.storageMb * MB);
  return composeEmail(
    to,
    `Your StudyMeAI ${trial.name} trial ends ${when}`,
    name,
    [
      `Your free ${trial.name} trial ends ${when}, on ${indiaTimeText(endsAt)} India time.`,
      `After that, your account is on the ${free.name} plan: ${creditsText(free.dailyCredits)} a day instead of ${trial.dailyCredits}, ` +
        `${changesText(free.mcpWritesPerDay)} instead of ${trial.mcpWritesPerDay ?? 'unlimited'}, and ${storage(free)} of storage instead of ${storage(trial)}.`,
      `Nothing is deleted: your notes, flashcards and files all stay. If your files take up more than ${storage(free)}, you can still open all of them; you just can't add new ones until there's room.`,
    ],
    undefined,
    'You get this email because your StudyMeAI account has a free trial.',
  );
}
