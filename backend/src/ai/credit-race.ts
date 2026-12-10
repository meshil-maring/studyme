import { randomUUID } from 'node:crypto';

import { eq, inArray } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { user } from '../db/schema.ts';
import { TRIAL_PLAN } from '../plans/catalog.ts';
import { addSubscription, currentPlans, planOf } from '../plans/service.ts';
import { dayOf } from './usage.ts';
import { balanceOf, charge, refund, type ChargeResult } from './credits.ts';

// The check behind `npm run credits:race` (scripts/credit-race.ts; pilot-checklist.md, section 0): do AI
// credits hold up when requests come at the same moment, on a real Postgres database? The tests can't
// show it: they run on PGlite, which has one connection, so nothing there really happens at once.
//
// Makes no AI request. Each race runs on its own throwaway account (credit-race-…@example.invalid) and
// every one is deleted at the end, with all its rows; no other account is read or changed. Each account
// gets a free trial that has already ended, so the server's trial sweep leaves it on Free meanwhile.

export type RaceCheck = { name: string; ok: boolean; detail: string };

export type RaceReport = {
  /** Charges sent at once in each race. */
  requests: number;
  /** The plan the throwaway accounts were on, and its AI credits a day. */
  plan: string;
  dailyCredits: number;
  checks: RaceCheck[];
  /** Throwaway accounts that couldn't be deleted (ids), to remove by hand. */
  leftOver: string[];
};

const ACTION = 'credit_race';
const MODEL = 'none';
const credits = (n: number) => `${n} ${n === 1 ? 'credit' : 'credits'}`;

/** Runs every race; `requests` charges are sent at once in each (2 to 9: the server's pool has 10 connections). */
export async function creditRace(db: Db, { requests = 8, now = () => new Date() }: { requests?: number; now?: () => Date } = {}): Promise<RaceReport> {
  if (!Number.isInteger(requests) || requests < 2 || requests > 9) throw new Error('requests must be a whole number from 2 to 9.');
  const made: string[] = [];
  const checks: RaceCheck[] = [];

  // Free, unless Free gives no AI credits: then the cheapest plan that does, given for an hour.
  const plans = await currentPlans(db);
  const free = plans[0];
  const given = free.dailyCredits > 0 ? null : plans.find((p) => p.dailyCredits > 0);
  if (free.dailyCredits === 0 && !given) throw new Error('No plan gives any AI credits, so there is nothing to race for.');
  const plan = given ?? free;

  async function account(): Promise<string> {
    const id = `credit-race-${randomUUID()}`;
    await db.insert(user).values({ id, name: 'Credit race check', email: `${id}@example.invalid` });
    made.push(id);
    const at = now();
    // One trial per account ever: an ended one keeps the trial sweep from starting another.
    await addSubscription(db, { userId: id, plan: TRIAL_PLAN, source: 'trial', startsAt: new Date(at.getTime() - 2 * 86_400_000), endsAt: new Date(at.getTime() - 86_400_000) });
    if (given) await addSubscription(db, { userId: id, plan: given.id, source: 'grant', startsAt: new Date(at.getTime() - 60_000), endsAt: new Date(at.getTime() + 3_600_000) });
    return id;
  }

  /** `run` at once, `requests` times: what each gave back, and the errors of those that failed (e.g. the database refused a row). */
  async function atOnce<T>(run: () => Promise<T>): Promise<{ results: T[]; errors: string[] }> {
    const settled = await Promise.allSettled(Array.from({ length: requests }, run));
    return {
      results: settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])),
      errors: settled.flatMap((r) => (r.status === 'rejected' ? [r.reason instanceof Error ? r.reason.message : String(r.reason)] : [])),
    };
  }
  const count = (results: ChargeResult[], kind: ChargeResult['kind']) => results.filter((r) => r.kind === kind).length;

  /**
   * A race's check: failed when any request failed with an error, or when `judge` says so. When the day
   * or the plan changed while it ran, it says to run again instead.
   */
  async function check(name: string, id: string, startDay: string, errors: string[], judge: () => Promise<{ ok: boolean; detail: string }>) {
    const [{ plan: after }, endDay] = [await planOf(db, id, now()), dayOf(now())];
    if (endDay !== startDay || after.id !== plan.id) {
      checks.push({ name, ok: false, detail: 'The day (midnight India time) or the plan changed while it ran. Run it again.' });
      return;
    }
    const judged = await judge();
    if (errors.length === 0) checks.push({ name, ...judged });
    else checks.push({ name, ok: false, detail: `${judged.detail}; ${errors.length} failed with an error: ${errors[0]}` });
  }

  try {
    const allowance = plan.dailyCredits;

    // 1. Many small charges against a few credits: only as many as fit are taken.
    {
      const id = await account();
      const day = dayOf(now());
      const price = Math.max(1, Math.ceil(allowance / 3));
      const fit = Math.min(requests, Math.floor(allowance / price));
      const { results, errors } = await atOnce(() => charge(db, { userId: id, action: ACTION, model: MODEL, credits: price }, now()));
      await check(`${requests} charges of ${credits(price)} at once, with ${credits(allowance)} a day`, id, day, errors, async () => {
        const used = (await balanceOf(db, id, now())).used;
        const taken = count(results, 'charged');
        return {
          ok: taken === fit && count(results, 'short') === requests - fit && used === fit * price,
          detail: `${taken} taken and ${count(results, 'short')} refused (expected ${fit} and ${requests - fit}); ${credits(used)} used (expected ${fit * price})`,
        };
      });
    }

    // 2. Each charge needs the whole day's credits: exactly one is taken.
    {
      const id = await account();
      const day = dayOf(now());
      const { results, errors } = await atOnce(() => charge(db, { userId: id, action: ACTION, model: MODEL, credits: allowance }, now()));
      await check(`${requests} charges of all ${credits(allowance)} at once`, id, day, errors, async () => {
        const used = (await balanceOf(db, id, now())).used;
        const taken = count(results, 'charged');
        return { ok: taken === 1 && used === allowance, detail: `${taken} taken (expected 1); ${credits(used)} used (expected ${allowance})` };
      });
    }

    // 3. The same request sent again and again with one Idempotency-Key: charged once.
    {
      const id = await account();
      const day = dayOf(now());
      const key = { key: `race-${randomUUID()}`, hash: 'same-request' };
      const { results, errors } = await atOnce(() => charge(db, { userId: id, action: ACTION, model: MODEL, credits: 1, key }, now()));
      await check(`${requests} copies of one request with the same Idempotency-Key, at once`, id, day, errors, async () => {
        const used = (await balanceOf(db, id, now())).used;
        const taken = count(results, 'charged');
        return {
          ok: taken === 1 && count(results, 'running') === requests - 1 && used === 1,
          detail: `${taken} taken and ${count(results, 'running')} told it is still running (expected 1 and ${requests - 1}); ${credits(used)} used (expected 1)`,
        };
      });
    }

    // 4. One failed request's refund, sent again and again at once: given back once.
    {
      const id = await account();
      const day = dayOf(now());
      const first = await charge(db, { userId: id, action: ACTION, model: MODEL, credits: 1 }, now());
      if (first.kind !== 'charged') {
        checks.push({ name: `${requests} refunds of one charge at once`, ok: false, detail: `The charge to refund wasn't taken (${first.kind}).` });
      } else {
        const { results, errors } = await atOnce(() => refund(db, first.charge, now()));
        await check(`${requests} refunds of one charge at once`, id, day, errors, async () => {
          const used = (await balanceOf(db, id, now())).used;
          const done = results.filter(Boolean).length;
          return { ok: done === 1 && used === 0, detail: `${done} given back (expected 1); ${credits(used)} used after (expected 0)` };
        });
      }
    }
  } finally {
    // Their subscriptions, credit rows and AI use go with them (foreign keys).
    if (made.length > 0) await db.delete(user).where(inArray(user.id, made)).catch(() => undefined);
  }

  const leftOver: string[] = [];
  for (const id of made) {
    const [row] = await db.select({ id: user.id }).from(user).where(eq(user.id, id)).catch(() => [{ id }]);
    if (row) leftOver.push(id);
  }
  return { requests, plan: plan.name, dailyCredits: plan.dailyCredits, checks, leftOver };
}
