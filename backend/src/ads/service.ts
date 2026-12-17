import { and, count, eq, lte, sql } from 'drizzle-orm';

import { dayOf } from '../ai/usage.ts';
import type { Db } from '../db/client.ts';
import { adBreaks, adRewards, user } from '../db/schema.ts';
import type { AdsConfig } from '../env.ts';
import { planHolderOf } from '../members/household.ts';
import { planOf } from '../plans/service.ts';
import type { RewardCallback } from './verify.ts';

// Ads (README "Ads"), only on a plan whose terms say so (Free). Two kinds, both kept away from study:
// - A break ad: full screen, at most one every ADS_BREAK_MINUTES. The app asks for one only at a break
//   (leaving a study session, a quiz or a review), and shows it only when this says yes. A new student's
//   first is a whole interval away, and watching a rewarded ad starts the interval again.
// - A rewarded ad, which the student chooses to watch: Google's signed callback (verify.ts) gives
//   ADS_REWARD_CREDITS AI credits for that day, up to ADS_REWARDS_PER_DAY ads a day.
// A main account and the users it added (src/members) share one plan and its AI credits, so rewarded ads
// are the plan's too: kept under the main account, with one daily limit. Break ads are each person's own.

const MINUTE = 60_000;

export type AdsView =
  | { ads: false }
  | {
      ads: true;
      /** When the next break ad may show. */
      breaks: { everyMinutes: number; nextAt: string };
      /** Rewarded ads: how many a day, watched today, left today, and the AI credits each gives. */
      rewards: { perDay: number; today: number; left: number; credits: number };
    };

const nextBreak = (last: string, config: AdsConfig) => new Date(Date.parse(last) + config.breakMinutes * MINUTE).toISOString();

/** Makes the user's ad_breaks row when there is none, as if they had just had a break ad. */
const startBreaks = (db: Pick<Db, 'insert'>, userId: string, now: Date) =>
  db.insert(adBreaks).values({ userId, lastBreakAt: now.toISOString() }).onConflictDoNothing();

async function rewardsOn(db: Pick<Db, 'select'>, userId: string, day: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(adRewards).where(and(eq(adRewards.userId, userId), eq(adRewards.day, day)));
  return Number(row?.n ?? 0);
}

/** Whether the user sees ads, when their next break ad may show, and what rewarded ads their plan has left today. */
export async function adsOf(db: Db, config: AdsConfig, userId: string, now = new Date()): Promise<AdsView> {
  const { plan } = await planOf(db, userId, now);
  if (!plan.ads) return { ads: false };
  await startBreaks(db, userId, now);
  const [row] = await db.select({ last: adBreaks.lastBreakAt }).from(adBreaks).where(eq(adBreaks.userId, userId));
  const today = await rewardsOn(db, await planHolderOf(db, userId), dayOf(now));
  return {
    ads: true,
    breaks: { everyMinutes: config.breakMinutes, nextAt: nextBreak(row.last, config) },
    rewards: { perDay: config.rewardsPerDay, today, left: Math.max(config.rewardsPerDay - today, 0), credits: config.rewardCredits },
  };
}

/**
 * The app is at a break and has an ad ready: may it show it? Yes only when the plan has ads and the last
 * break ad was at least ADS_BREAK_MINUTES ago; then that time is now, so two asking at once get one yes.
 */
export async function claimBreak(db: Db, config: AdsConfig, userId: string, now = new Date()): Promise<{ show: boolean; nextAt: string | null }> {
  const { plan } = await planOf(db, userId, now);
  if (!plan.ads) return { show: false, nextAt: null };
  await startBreaks(db, userId, now);
  const due = new Date(now.getTime() - config.breakMinutes * MINUTE).toISOString();
  const claimed = await db
    .update(adBreaks)
    .set({ lastBreakAt: now.toISOString() })
    .where(and(eq(adBreaks.userId, userId), lte(adBreaks.lastBreakAt, due)))
    .returning({ last: adBreaks.lastBreakAt });
  if (claimed.length > 0) return { show: true, nextAt: nextBreak(claimed[0].last, config) };
  const [row] = await db.select({ last: adBreaks.lastBreakAt }).from(adBreaks).where(eq(adBreaks.userId, userId));
  return { show: false, nextAt: nextBreak(row.last, config) };
}

export type RewardResult =
  /** The credits were added to today's. */
  | 'granted'
  /** This view was rewarded already (Google sent the callback again). */
  | 'repeated'
  /** Today's rewarded ads are used up. */
  | 'limit'
  /** The account's plan has no ads (or rewarded ads are off), or there is no such account. */
  | 'not_eligible';

/**
 * Gives a rewarded ad's AI credits to the plan of the user who watched it, once per view and up to the
 * plan's daily limit.
 */
export async function grantReward(db: Db, config: AdsConfig, callback: RewardCallback, now = new Date()): Promise<RewardResult> {
  const { userId, transactionId } = callback;
  const [account] = await db.select({ id: user.id }).from(user).where(eq(user.id, userId));
  if (!account || config.rewardsPerDay === 0) return 'not_eligible';
  if (!(await planOf(db, userId, now)).plan.ads) return 'not_eligible';
  const holder = await planHolderOf(db, userId);
  const day = dayOf(now);
  return db.transaction(async (tx) => {
    // One reward at a time per plan, so two callbacks at once can't both take the day's last one.
    await startBreaks(tx, holder, now);
    await tx.select({ userId: adBreaks.userId }).from(adBreaks).where(eq(adBreaks.userId, holder)).for('update');
    const [seen] = await tx.select({ id: adRewards.transactionId }).from(adRewards).where(eq(adRewards.transactionId, transactionId));
    if (seen) return 'repeated';
    if ((await rewardsOn(tx, holder, day)) >= config.rewardsPerDay) return 'limit';
    await tx.insert(adRewards).values({ transactionId, userId: holder, day, credits: config.rewardCredits, adUnit: callback.adUnit });
    // They just watched an ad: no break ad for another whole interval.
    await startBreaks(tx, userId, now);
    await tx
      .update(adBreaks)
      .set({ lastBreakAt: sql`greatest(${adBreaks.lastBreakAt}, ${now.toISOString()}::timestamptz)` })
      .where(eq(adBreaks.userId, userId));
    return 'granted';
  });
}
