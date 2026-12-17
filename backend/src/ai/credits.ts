import { and, eq, gte, isNotNull, lt, lte, sql } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { adRewards, aiUsage, creditBalances, creditLedger } from '../db/schema.ts';
import { planHolderOf } from '../members/household.ts';
import { currentPlan, planAt, subscriptionHistory, type Plan, type SubscriptionRow } from '../plans/service.ts';
import { addDays, dayOf, lastMomentOf, nextReset, untilText } from './usage.ts';

// AI credits (README "AI credits"). Each plan gives a daily allowance (its dailyCredits) that resets
// at midnight India time. Each AI request costs a set price (credit-prices.ts), paid from the day's
// allowance first and then, on a plan with rollover (Pro Max), from credits carried over from earlier
// days. Every movement is a row in credit_ledger:
//
// - A charge is taken before the request runs, and only if it fits what is left. The user's
//   credit_balances row is locked meanwhile, so two requests at once can't both take the last
//   credits. It is `held` while the request runs, then `charged` (with what the request really cost
//   us) or, when the request failed, `refunded`: its credits go back where they came from. A charge
//   left held by a server that stopped is refunded by the hourly sweep.
// - A request sent with an Idempotency-Key is charged once: sent again within a day, it gets the
//   first answer back, or is told it is still being answered.
// - On a plan with rollover, each finished day's unused credits are carried over (a `rollover` row),
//   up to the plan's rolloverCap, the next time the user's credits are looked at. Credits carried over
//   can be spent only on a plan with rollover; they are kept if the user moves to another plan.
// - On a plan with ads, credits earned by watching a rewarded ad (ad_rewards, src/ads) add to that day's
//   allowance. They are never carried over.
// - Everyone on one plan, a main account and the users it added (src/members), spends from one pool: the
//   functions here take any of them and keep every row under the plan holder, the main account.

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** What a user can spend now. */
export type Balance = {
  plan: Plan;
  /** Today, India time. */
  day: string;
  /** AI credits taken from today's allowance, requests still running included. */
  used: number;
  /** What is left of today's allowance, credits earned from ads included. */
  left: number;
  /** Credits earned today by watching rewarded ads (src/ads), on top of the plan's dailyCredits. */
  bonus: number;
  /** Credits carried over, which can be spent once today's are used up; null on a plan without rollover. */
  rollover: number | null;
};

/** All a user can spend now: what is left of today's allowance, then the credits carried over. */
export const spendable = (balance: Balance) => balance.left + (balance.rollover ?? 0);

/** A request's price, taken while it runs. */
export type Charge = { id: number; userId: string; day: string; credits: number; fromRollover: number };

export type ChargeResult =
  /** Taken; `balance` is what is left after it. */
  | { kind: 'charged'; charge: Charge; balance: Balance }
  /** It doesn't fit what is left: nothing was taken. */
  | { kind: 'short'; balance: Balance }
  /** The same request was answered before with this key: its answer, and nothing was taken. */
  | { kind: 'replayed'; answer: Record<string, unknown> }
  /** The same request with this key is still being answered. */
  | { kind: 'running' }
  /** This key was used for a different request. */
  | { kind: 'other' };

/** How long an Idempotency-Key, and the answer kept with it, count. */
export const KEY_HOURS = 24;
/**
 * A charge still held after this long was left by a server that stopped. A request takes about 12
 * minutes at most: 3 for each try, tried twice, and a page tried again on the vision fallback model.
 */
export const STALE_HELD_MINUTES = 30;

/**
 * The user's plan now, Free's newest version, and their subscriptions, for their plan on days gone by;
 * and the first day they could have had credits to carry over (their first subscription's, or today).
 */
async function plansOf(db: Db, userId: string, now: Date) {
  const [history, free] = await Promise.all([subscriptionHistory(db, userId), currentPlan(db, 'free')]);
  const firstDay = history.map((s) => dayOf(new Date(s.startsAt))).reduce((first, day) => (day < first ? day : first), dayOf(now));
  return { history, free, plan: planAt(history, now) ?? free, firstDay };
}

type BalanceRow = typeof creditBalances.$inferSelect;

/**
 * Locks the user's credit_balances row, so their credits change one request at a time. It is made the
 * first time their credits are looked at, with the days from `firstDay` still to be carried over: a
 * Pro Max subscriber who didn't open the app for a while still gets those days.
 */
async function lockBalance(tx: Tx, userId: string, firstDay: string): Promise<BalanceRow> {
  await tx.insert(creditBalances).values({ userId, rolledThrough: addDays(firstDay, -1) }).onConflictDoNothing();
  const [row] = await tx.select().from(creditBalances).where(eq(creditBalances.userId, userId)).for('update');
  return row;
}

/**
 * Carries over the unused credits of each finished day since the last time, on the days when the user's
 * plan (at the day's end) had rollover: up to that plan's rolloverCap, never taking any away. Returns
 * the credits carried over now.
 */
async function rollOver(tx: Tx, row: BalanceRow, history: SubscriptionRow[], free: Plan, today: string): Promise<number> {
  const yesterday = addDays(today, -1);
  if (row.rolledThrough >= yesterday) return row.rollover;
  const days: { day: string; plan: Plan }[] = [];
  if (free.rolloverCap > 0 || history.some((s) => s.version.rolloverCap > 0)) {
    // A year back at most: any cap is reached long before.
    const yearAgo = addDays(today, -366);
    for (let day = row.rolledThrough >= yearAgo ? addDays(row.rolledThrough, 1) : yearAgo; day <= yesterday; day = addDays(day, 1)) {
      const plan = planAt(history, lastMomentOf(day)) ?? free;
      if (plan.rolloverCap > 0) days.push({ day, plan });
    }
  }
  let rollover = row.rollover;
  if (days.length > 0) {
    const usage = await tx
      .select({ day: aiUsage.day, credits: aiUsage.credits })
      .from(aiUsage)
      .where(and(eq(aiUsage.userId, row.userId), gte(aiUsage.day, days[0].day), lte(aiUsage.day, yesterday)));
    const used = new Map(usage.map((u) => [u.day, u.credits]));
    const carried: (typeof creditLedger.$inferInsert)[] = [];
    for (const { day, plan } of days) {
      const unused = Math.max(plan.dailyCredits - (used.get(day) ?? 0), 0);
      const next = Math.max(rollover, Math.min(rollover + unused, plan.rolloverCap));
      if (next > rollover) carried.push({ userId: row.userId, kind: 'rollover', day, credits: next - rollover, status: 'done' });
      rollover = next;
    }
    if (carried.length > 0) await tx.insert(creditLedger).values(carried);
  }
  await tx.update(creditBalances).set({ rollover, rolledThrough: yesterday, updatedAt: sql`now()` }).where(eq(creditBalances.userId, row.userId));
  return rollover;
}

async function usedOn(tx: Tx, userId: string, day: string): Promise<number> {
  const [row] = await tx.select({ credits: aiUsage.credits }).from(aiUsage).where(and(eq(aiUsage.userId, userId), eq(aiUsage.day, day)));
  return row?.credits ?? 0;
}

/** Credits earned on `day` by watching rewarded ads. */
async function bonusOn(tx: Tx, userId: string, day: string): Promise<number> {
  const [row] = await tx
    .select({ credits: sql<string | number | null>`sum(${adRewards.credits})` })
    .from(adRewards)
    .where(and(eq(adRewards.userId, userId), eq(adRewards.day, day)));
  return Number(row?.credits ?? 0);
}

const balance = (plan: Plan, day: string, used: number, rollover: number, bonus: number): Balance => ({
  plan,
  day,
  used,
  left: Math.max(plan.dailyCredits + bonus - used, 0),
  bonus,
  rollover: plan.rolloverCap > 0 ? rollover : null,
});

/** What the user can spend now (their plan's pool), once any finished days' unused credits are carried over. */
export async function balanceOf(db: Db, user: string, now = new Date()): Promise<Balance> {
  const userId = await planHolderOf(db, user);
  const { history, free, plan, firstDay } = await plansOf(db, userId, now);
  const today = dayOf(now);
  return db.transaction(async (tx) => {
    const row = await lockBalance(tx, userId, firstDay);
    const rollover = await rollOver(tx, row, history, free, today);
    return balance(plan, today, await usedOn(tx, userId, today), rollover, await bonusOn(tx, userId, today));
  });
}

export type ChargeRequest = {
  userId: string;
  /** The action (its name in ai_requests) and the model asked. */
  action: string;
  model: string;
  /** Its price (credit-prices.ts). */
  credits: number;
  /** The Idempotency-Key it was sent with, and a hash of the request. */
  key?: { key: string; hash: string };
};

/** A request sent before with its Idempotency-Key: answered (its answer), still being answered, or a different request. */
export type SeenRequest = Extract<ChargeResult, { kind: 'replayed' | 'running' | 'other' }>;

/** A request seen before with this key, or null when the key is new (or older than a day: then it is let go). */
async function seenKey(tx: Tx, userId: string, { key, hash }: { key: string; hash: string }, now: Date): Promise<SeenRequest | null> {
  const [row] = await tx
    .select({ id: creditLedger.id, status: creditLedger.status, requestHash: creditLedger.requestHash, answer: creditLedger.answer, createdAt: creditLedger.createdAt })
    .from(creditLedger)
    .where(and(eq(creditLedger.userId, userId), eq(creditLedger.requestKey, key)));
  if (!row) return null;
  if (Date.parse(row.createdAt) <= now.getTime() - KEY_HOURS * 3_600_000) {
    await tx.update(creditLedger).set({ requestKey: null, requestHash: null, answer: null }).where(eq(creditLedger.id, row.id));
    return null;
  }
  if (row.requestHash !== hash) return { kind: 'other' };
  if (row.status === 'charged' && row.answer) return { kind: 'replayed', answer: row.answer };
  return { kind: 'running' };
}

/**
 * What charge() would say about a request sent before with this key, taking nothing: for a request
 * that may not be charged now (paused by the AI ceiling). Null when the key is new.
 */
export async function seenRequest(db: Db, user: string, key: { key: string; hash: string }, now = new Date()): Promise<SeenRequest | null> {
  const userId = await planHolderOf(db, user);
  return db.transaction((tx) => seenKey(tx, userId, key, now));
}

/**
 * Takes a request's price before it runs: from today's allowance first, then from the credits carried
 * over; nothing when that doesn't fit. A request sent before with the same key isn't charged again. The
 * charge is the plan holder's (its `userId`), whoever on the plan asked.
 */
export async function charge(db: Db, request: ChargeRequest, now = new Date()): Promise<ChargeResult> {
  const { credits } = request;
  const userId = await planHolderOf(db, request.userId);
  const { history, free, plan, firstDay } = await plansOf(db, userId, now);
  const today = dayOf(now);
  return db.transaction(async (tx): Promise<ChargeResult> => {
    const row = await lockBalance(tx, userId, firstDay);
    if (request.key) {
      const seen = await seenKey(tx, userId, request.key, now);
      if (seen) return seen;
    }
    const rollover = await rollOver(tx, row, history, free, today);
    const used = await usedOn(tx, userId, today);
    const bonus = await bonusOn(tx, userId, today);
    const before = balance(plan, today, used, rollover, bonus);
    const fromToday = Math.min(credits, before.left);
    const fromRollover = credits - fromToday;
    if (fromRollover > (before.rollover ?? 0)) return { kind: 'short', balance: before };

    await tx
      .insert(aiUsage)
      .values({ userId, day: today, credits: fromToday })
      .onConflictDoUpdate({ target: [aiUsage.userId, aiUsage.day], set: { credits: sql`${aiUsage.credits} + ${fromToday}` } });
    if (fromRollover > 0) {
      await tx
        .update(creditBalances)
        .set({ rollover: sql`${creditBalances.rollover} - ${fromRollover}`, updatedAt: sql`now()` })
        .where(eq(creditBalances.userId, userId));
    }
    const [entry] = await tx
      .insert(creditLedger)
      .values({
        userId,
        kind: 'charge',
        day: today,
        credits,
        fromRollover,
        status: 'held',
        action: request.action,
        model: request.model,
        requestKey: request.key?.key ?? null,
        requestHash: request.key?.hash ?? null,
      })
      .returning({ id: creditLedger.id });
    return {
      kind: 'charged',
      charge: { id: entry.id, userId, day: today, credits, fromRollover },
      balance: balance(plan, today, used + fromToday, rollover - fromRollover, bonus),
    };
  });
}

/**
 * Marks a charge as paid for: its credits stay taken. With what the request really cost us, in
 * micro-dollars (null when the provider didn't say), and for a request sent with a key, its answer to
 * give again.
 */
export async function settle(
  db: Db,
  charge: Charge,
  { costMicroUsd, answer = null }: { costMicroUsd: number | null; answer?: Record<string, unknown> | null },
): Promise<void> {
  const cost = costMicroUsd === null ? null : Math.max(0, Math.ceil(costMicroUsd));
  // One transaction: if counting it on its day fails, the charge stays held, so it can still be given back.
  await db.transaction(async (tx) => {
    const settled = await tx
      .update(creditLedger)
      .set({ status: 'charged', costMicroUsd: cost, answer, settledAt: sql`now()` })
      .where(and(eq(creditLedger.id, charge.id), eq(creditLedger.status, 'held')))
      .returning({ id: creditLedger.id });
    // Refunded meanwhile by the sweep, which a request can't take long enough for: nothing to count.
    if (settled.length === 0) return;
    await tx
      .update(aiUsage)
      .set({ count: sql`${aiUsage.count} + 1`, microUsd: sql`${aiUsage.microUsd} + ${cost ?? 0}` })
      .where(and(eq(aiUsage.userId, charge.userId), eq(aiUsage.day, charge.day)));
  });
}

/**
 * Gives a charge's credits back where they came from: the request failed, so it costs nothing. If its
 * day's unused credits were carried over meanwhile (it ran past midnight), its credits from that day
 * are carried over now. False when it wasn't held (it was charged or refunded already).
 */
export async function refund(db: Db, charge: Charge, now = new Date()): Promise<boolean> {
  const today = dayOf(now);
  // Only a charge from an earlier day can have had its day carried over.
  const past = charge.day < today ? await plansOf(db, charge.userId, now) : null;
  return db.transaction(async (tx) => {
    // The row exists: the charge made it.
    const row = await lockBalance(tx, charge.userId, today);
    const [entry] = await tx
      .update(creditLedger)
      .set({ status: 'refunded', requestKey: null, requestHash: null, answer: null, settledAt: sql`now()` })
      .where(and(eq(creditLedger.id, charge.id), eq(creditLedger.status, 'held')))
      .returning({ day: creditLedger.day, credits: creditLedger.credits, fromRollover: creditLedger.fromRollover });
    if (!entry) return false;
    const fromDay = entry.credits - entry.fromRollover;
    if (fromDay > 0) {
      await tx
        .update(aiUsage)
        .set({ credits: sql`greatest(${aiUsage.credits} - ${fromDay}, 0)` })
        .where(and(eq(aiUsage.userId, charge.userId), eq(aiUsage.day, entry.day)));
    }
    let back = entry.fromRollover;
    const dayPlan = past && entry.day <= row.rolledThrough ? (planAt(past.history, lastMomentOf(entry.day)) ?? past.free) : null;
    if (dayPlan && fromDay > 0 && dayPlan.rolloverCap > 0) back += Math.min(fromDay, Math.max(dayPlan.rolloverCap - (row.rollover + back), 0));
    if (back > 0) {
      await tx
        .update(creditBalances)
        .set({ rollover: sql`${creditBalances.rollover} + ${back}`, updatedAt: sql`now()` })
        .where(eq(creditBalances.userId, charge.userId));
    }
    return true;
  });
}

/** Refunds charges still held after STALE_HELD_MINUTES, left by a server that stopped mid-request (the hourly sweep). */
export async function refundStaleCharges(db: Db, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - STALE_HELD_MINUTES * 60_000).toISOString();
  const stale = await db
    .select({ id: creditLedger.id, userId: creditLedger.userId, day: creditLedger.day, credits: creditLedger.credits, fromRollover: creditLedger.fromRollover })
    .from(creditLedger)
    .where(and(eq(creditLedger.status, 'held'), lt(creditLedger.createdAt, before)))
    .limit(500);
  let refunded = 0;
  for (const held of stale) if (await refund(db, held, now)) refunded++;
  return refunded;
}

/** Lets go of Idempotency-Keys older than KEY_HOURS, and the answers kept with them (the hourly sweep). */
export async function releaseOldKeys(db: Db, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - KEY_HOURS * 3_600_000).toISOString();
  const released = await db
    .update(creditLedger)
    .set({ requestKey: null, requestHash: null, answer: null })
    .where(and(isNotNull(creditLedger.requestKey), lt(creditLedger.createdAt, before)))
    .returning({ id: creditLedger.id });
  return released.length;
}

/**
 * The `usage` the API answers with, in AI credits: used and left of today's allowance (the plan's
 * `limit`, plus `bonus` earned from rewarded ads today), the credits carried over (null on a plan
 * without rollover), what this request cost, and when the allowance resets.
 */
export function usageView(balance: Balance, now = new Date(), cost?: number) {
  return {
    used: balance.used,
    limit: balance.plan.dailyCredits,
    left: balance.left,
    bonus: balance.bonus,
    rollover: balance.rollover,
    ...(cost !== undefined ? { cost } : {}),
    resetsAt: nextReset(now).toISOString(),
  };
}

export const creditsText = (n: number) => `${n} AI ${n === 1 ? 'credit' : 'credits'}`;

/**
 * Why a request was refused: the credits it needs and those left, and the plan's daily credits and when
 * they reset. Every app build shows it as it is, so it doesn't mention the lighter version: builds from
 * before 2026-12-10 can't ask for it. Newer ones offer it from the refusal's `lighter` (src/ai/routes.ts).
 */
export function outOfCreditsMessage(needed: number, balance: Balance, now = new Date()): string {
  const carried = balance.rollover ? `, counting ${balance.rollover} carried over` : '';
  return (
    `This needs ${creditsText(needed)} and you have ${spendable(balance)} left today${carried}. ` +
    `The ${balance.plan.name} plan gives ${creditsText(balance.plan.dailyCredits)} a day; yours reset at midnight India time (${untilText(nextReset(now), now)}).`
  );
}
