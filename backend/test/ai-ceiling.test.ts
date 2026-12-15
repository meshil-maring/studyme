import { randomUUID } from 'node:crypto';

import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { deleteAccount } from '../src/account/deletion.ts';
import { ceilingBanner, ceilingStrip } from '../src/admin/pages.ts';
import { createCeiling, monthOf, monthStart, nextMonth, sendCeilingAlerts, type Ceiling, type CeilingState } from '../src/ai/ceiling.ts';
import { deletedSpendSince, forgetRequests, spendByDay, spentSince } from '../src/ai/log.ts';
import type { ModelRequest } from '../src/ai/model.ts';
import { dayOf } from '../src/ai/usage.ts';
import { aiCeilingAlerts, aiRequests, aiUsage, deletedAiSpend, user } from '../src/db/schema.ts';
import type { Email, Mailer } from '../src/email.ts';
import { configWarnings, readEnv } from '../src/env.ts';
import { TRIAL_PLAN, type PlanId } from '../src/plans/catalog.ts';
import { addSubscription } from '../src/plans/service.ts';
import { PAGE_HEIGHT, serializeSheets } from '../src/share/app/ink.ts';
import { createTestServer, flatPricing, refuseWrites } from './helpers.ts';

// The AI ceiling (src/ai/ceiling.ts): what a month's AI has cost us against AI_MONTHLY_BUDGET_USD,
// what happens to requests once it is reached (paused on the free plan and for reading handwriting,
// the fast model for everyone else), the emails admins get at 80% and 100%, and the admin pages'
// banner. No AI is asked: the model is a fake one.

type Server = Awaited<ReturnType<typeof createTestServer>>;

const MILLION = 1_000_000;
const ADMINS = ['boss@example.com', 'second@example.com'];
const asked: ModelRequest[] = [];
/** While set, the fake AI waits for it before answering: a request still being answered. */
let hold: Promise<void> | null = null;

let server: Server;
/** The user whose requests make up the month's spend. */
let spender: string;

beforeAll(async () => {
  server = await createTestServer(
    {
      OPENROUTER_API_KEY: 'test-key',
      AI_MODEL: 'smart-model',
      AI_FAST_MODEL: 'fast-model',
      AI_VISION_MODEL: 'vision-model',
      // US dollars a million tokens: micro-dollars a token.
      AI_MODEL_PRICES: 'smart-model=3/15,fast-model=1/5,vision-model=3/15',
      AI_MONTHLY_BUDGET_USD: '1',
      ADMIN_EMAILS: ADMINS.join(', '),
    },
    {
      // 2 AI credits a request, 1 on the fast model.
      credits: flatPricing(2, 1),
      aiModel: async (request) => {
        asked.push(request);
        if (hold) await hold;
        return { text: 'TITLE: The Water Cycle\n\n## Evaporation\nWater turns to vapour.', model: request.model };
      },
    },
  );
  spender = (await server.signUp('spender@example.com')).user.id;
});
afterAll(() => server.close());

beforeEach(async () => {
  asked.length = 0;
  await server.db.delete(aiRequests);
  await server.db.delete(aiCeilingAlerts);
  await server.db.delete(deletedAiSpend);
});

/** Logs a request that cost us `dollars` (null: the provider didn't say), this month unless `createdAt` says. */
const spend = (dollars: number | null, more: Partial<typeof aiRequests.$inferInsert> = {}) =>
  server.db.insert(aiRequests).values({ userId: spender, action: 'make_note', model: 'smart-model', status: 'ok', cost: dollars, ...more });

/** A ceiling of `dollars` on the same database, reading the spend afresh every time (null: none). */
const ceilingOf = (dollars: number | null): Ceiling =>
  createCeiling(server.db, { ...server.env.ai, monthlyBudgetMicroUsd: dollars === null ? null : dollars * MILLION }, { cacheMs: 0 });

/** When this month ends. */
const resumesAt = () => monthStart(nextMonth(monthOf())).toISOString();

describe('the India month', () => {
  it('starts at midnight India time on the first', () => {
    expect(monthOf(new Date('2026-11-30T18:29:59.999Z'))).toBe('2026-11');
    expect(monthOf(new Date('2026-11-30T18:30:00.000Z'))).toBe('2026-12');
    expect(monthStart('2026-12').toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(nextMonth('2026-12')).toBe('2027-01');
    expect(nextMonth('2027-01')).toBe('2027-02');
    expect(nextMonth('2027-09')).toBe('2027-10');
  });
});

describe('AI_MONTHLY_BUDGET_USD', () => {
  it('is a budget in US dollars, or no ceiling when it is empty', () => {
    const budget = (value?: string) =>
      readEnv({ NODE_ENV: 'test', ...(value === undefined ? {} : { AI_MONTHLY_BUDGET_USD: value }) }).ai.monthlyBudgetMicroUsd;
    expect(budget()).toBeNull();
    expect(budget('')).toBeNull();
    expect(budget('  ')).toBeNull();
    expect(budget('50')).toBe(50 * MILLION);
    expect(budget('12.5')).toBe(12_500_000);
    for (const wrong of ['0', '-5', 'fifty', '$50', '2000000']) {
      expect(() => budget(wrong)).toThrow(/^AI_MONTHLY_BUDGET_USD must be an amount of US dollars more than 0/);
    }
  });

  it('is asked for when the server starts in production with the AI on', () => {
    const warned = (extra: NodeJS.ProcessEnv, isDev: boolean) => {
      const source = { NODE_ENV: 'test', ...extra };
      return configWarnings(source, { ...readEnv(source), isDev }).filter((w) => w.includes('AI_MONTHLY_BUDGET_USD'));
    };
    expect(warned({ OPENROUTER_API_KEY: 'k' }, false)).toEqual([expect.stringMatching(/^AI_MONTHLY_BUDGET_USD is not set, so there is no AI ceiling/)]);
    expect(warned({ OPENROUTER_API_KEY: 'k', AI_MONTHLY_BUDGET_USD: '50' }, false)).toEqual([]);
    // Not while developing, nor with the AI off.
    expect(warned({ OPENROUTER_API_KEY: 'k' }, true)).toEqual([]);
    expect(warned({}, false)).toEqual([]);
  });
});

describe('the AI key', () => {
  const warned = (extra: NodeJS.ProcessEnv, isDev: boolean) => {
    const source = { NODE_ENV: 'test', ...extra };
    return configWarnings(source, { ...readEnv(source), isDev }).filter((w) => w.startsWith('No AI key'));
  };

  it('is asked for when the server starts in production without it', () => {
    expect(warned({}, false)).toEqual([
      "No AI key is set (OPENROUTER_API_KEY, or AI_API_KEY for another provider), so nothing that needs the AI works: the AI assistant and handwriting imports say they are not set up yet, and profile photos can't be added because the AI checks them.",
    ]);
    // A key under either name is enough.
    expect(warned({ AI_API_KEY: 'k' }, false)).toEqual([]);
    expect(warned({ OPENROUTER_API_KEY: 'k' }, false)).toEqual([]);
    // Not while developing.
    expect(warned({}, true)).toEqual([]);
  });

  it("doesn't mention profile photos when OpenAI alone checks them", () => {
    const openai = warned({ MODERATION_PROVIDER: 'openai', OPENAI_MODERATION_API_KEY: 'o' }, false);
    expect(openai).toHaveLength(1);
    expect(openai[0]).not.toContain('profile photos');
    // With both, the AI's check still has to work, so photos still can't be added.
    expect(warned({ MODERATION_PROVIDER: 'ai+openai', OPENAI_MODERATION_API_KEY: 'o' }, false)[0]).toContain('profile photos');
  });
});

describe("the month's spend", () => {
  it('adds up what the answered and failed requests of this India month cost us', async () => {
    const now = new Date();
    const start = monthStart(monthOf(now));
    await spend(0.25); // reported by the provider: 250,000 micro-dollars
    await spend(0.1, { status: 'error' }); // failed, but still paid for: 100,000
    await spend(null, { inputTokens: 1000, outputTokens: 100 }); // not reported: smart-model's price, 3,000 + 1,500
    await spend(null, { status: 'cached', inputTokens: 1000, outputTokens: 100 }); // a kept answer costs nothing
    await spend(7, { createdAt: new Date(start.getTime() - 1).toISOString() }); // last month
    expect(await spentSince(server.db, start, server.env.ai.prices)).toBe(354_500);
    expect(await server.ceiling.state(now)).toEqual({
      month: monthOf(now),
      spentMicroUsd: 354_500,
      limitMicroUsd: MILLION,
      percent: 35,
      reached: false,
      resumesAt: monthStart(nextMonth(monthOf(now))),
    });
  });

  it('splits into India days, failed requests shown apart, adding up to the same spend', async () => {
    const since = new Date('2026-12-08T18:30:00.000Z'); // midnight starting 9 December, India time
    await spend(9, { createdAt: '2026-12-08T18:29:59.999Z' }); // 8 December in India: before `since`
    await spend(0.004, { createdAt: '2026-12-08T18:30:00.000Z' }); // 9 December, 00:00 in India
    await spend(0.002, { createdAt: '2026-12-09T18:29:59.999Z' }); // 9 December, 23:59:59 in India
    await spend(0.003, { createdAt: '2026-12-09T18:30:00.000Z' }); // 10 December, 00:00 in India
    await spend(0.001, { status: 'error', createdAt: '2026-12-10T10:00:00.000Z' }); // failed, still paid for
    await spend(0.5, { status: 'cached', createdAt: '2026-12-10T10:00:00.000Z' }); // a kept answer costs nothing
    const days = await spendByDay(server.db, since, server.env.ai.prices);
    expect(days).toEqual([
      { day: '2026-12-10', microUsd: 4000, failedMicroUsd: 1000 },
      { day: '2026-12-09', microUsd: 6000, failedMicroUsd: 0 },
    ]);
    expect(days.map((d) => d.day)).toEqual([dayOf(new Date('2026-12-10T10:00:00.000Z')), dayOf(new Date('2026-12-09T18:29:59.999Z'))]);
    expect(days.reduce((n, d) => n + d.microUsd, 0)).toBe(await spentSince(server.db, since, server.env.ai.prices));
  });

  it('is read at most once a minute, unless asked for afresh', async () => {
    const ceiling = createCeiling(server.db, server.env.ai);
    await spend(0.5);
    expect((await ceiling.state()).spentMicroUsd).toBe(500_000);
    await spend(0.5);
    expect(await ceiling.state()).toMatchObject({ spentMicroUsd: 500_000, reached: false });
    expect(await ceiling.state(new Date(), { fresh: true })).toMatchObject({ spentMicroUsd: MILLION, percent: 100, reached: true });
    // A new month starts from nothing.
    expect((await ceiling.state(monthStart(nextMonth(monthOf())))).spentMicroUsd).toBe(0);
  });

  it('pauses nothing without a ceiling', async () => {
    const none = ceilingOf(null);
    await spend(100);
    expect(await none.rule(spender, 'text')).toEqual({ kind: 'normal' });
    expect(await none.rule(spender, 'vision')).toEqual({ kind: 'normal' });
    expect(await none.state()).toMatchObject({ spentMicroUsd: 100 * MILLION, limitMicroUsd: null, percent: null, reached: false });
  });
});

describe("a deleted account's AI requests", () => {
  /** Deletes an account as its emailed link does (src/account/deletion.ts). */
  const deleteTheAccount = (userId: string) =>
    deleteAccount({ db: server.db, auth: server.auth, storage: server.storage, env: server.env, mailer: { send: async () => undefined } }, userId);
  /** Logs a request of `userId` that cost us `dollars` at `createdAt`, as spend does. */
  const spendAs = (userId: string, dollars: number | null, createdAt: string, more: Partial<typeof aiRequests.$inferInsert> = {}) =>
    spend(dollars, { userId, createdAt, ...more });

  it("still count in the month's spend and the admin overview's days, kept as day totals with nothing about the account", async () => {
    const ceiling = ceilingOf(1);
    const march = new Date('2026-03-15T12:00:00.000Z');
    const marchStart = monthStart('2026-03');
    const leaving = (await server.signUp('leaving-1@example.com')).user.id;
    const alsoLeaving = (await server.signUp('leaving-2@example.com')).user.id;
    await spend(0.5, { createdAt: '2026-03-10T10:00:00.000Z' }); // the spender, who stays
    await spendAs(leaving, 0.3, '2026-02-28T18:29:59.999Z'); // 28 February in India: last month
    await spendAs(leaving, 0.25, '2026-02-28T18:30:00.000Z'); // 1 March, 00:00 in India
    await spendAs(leaving, 0.1, '2026-03-02T10:00:00.000Z', { status: 'error' }); // failed, still paid for
    await spendAs(leaving, null, '2026-03-02T11:00:00.000Z', { model: 'fast-model', inputTokens: 1000, outputTokens: 100 }); // not reported: 1,000 + 500
    await spendAs(leaving, null, '2026-03-02T12:00:00.000Z', { status: 'cached', inputTokens: 1000, outputTokens: 100 }); // a kept answer costs nothing
    await spendAs(alsoLeaving, 0.15, '2026-03-02T13:00:00.000Z'); // the same India day as the other deleted account's
    const before = { state: await ceiling.state(march), days: await spendByDay(server.db, marchStart, server.env.ai.prices) };
    expect(before.state).toMatchObject({ spentMicroUsd: 1_001_500, reached: true });
    expect(before.days).toEqual([
      { day: '2026-03-10', microUsd: 500_000, failedMicroUsd: 0 },
      { day: '2026-03-02', microUsd: 251_500, failedMicroUsd: 100_000 },
      { day: '2026-03-01', microUsd: 250_000, failedMicroUsd: 0 },
    ]);

    await deleteTheAccount(leaving);
    await deleteTheAccount(alsoLeaving);

    // Nothing of theirs is left in the log, and the month's spend is what it was: the ceiling stays reached.
    expect(await server.db.select().from(aiRequests).where(inArray(aiRequests.userId, [leaving, alsoLeaving]))).toEqual([]);
    expect(await ceiling.state(march)).toEqual(before.state);
    expect(await spendByDay(server.db, marchStart, server.env.ai.prices)).toEqual(before.days);
    // Kept: each India day's total, the failed share apart, and nothing else.
    expect(await server.db.select().from(deletedAiSpend).orderBy(deletedAiSpend.day)).toEqual([
      { day: '2026-02-28', microUsd: 300_000, failedMicroUsd: 0 },
      { day: '2026-03-01', microUsd: 250_000, failedMicroUsd: 0 },
      { day: '2026-03-02', microUsd: 251_500, failedMicroUsd: 100_000 },
    ]);
    expect(await deletedSpendSince(server.db, marchStart)).toBe(501_500);
  });

  it('are counted once even when the account then fails to go: their cost leaves the log as it joins the day totals', async () => {
    const leaving = (await server.signUp('leaving-4@example.com')).user.id;
    const marchStart = monthStart('2026-03');
    await spendAs(leaving, 0.2, '2026-03-05T10:00:00.000Z');
    expect(await spentSince(server.db, marchStart, server.env.ai.prices)).toBe(200_000);
    // The first step of deleting the account, as if the account itself then couldn't be deleted.
    await forgetRequests(server.db, leaving, server.env.ai.prices);
    expect(await server.db.select().from(aiRequests).where(eq(aiRequests.userId, leaving))).toEqual([]);
    expect(await spentSince(server.db, marchStart, server.env.ai.prices)).toBe(200_000);
    // Deleting it again adds nothing more.
    await deleteTheAccount(leaving);
    expect(await spentSince(server.db, marchStart, server.env.ai.prices)).toBe(200_000);
  });

  it("don't stop the account being deleted when their day totals can't be written", async () => {
    const leaving = (await server.signUp('leaving-3@example.com')).user.id;
    await spend(0.2, { userId: leaving });
    const restore = await refuseWrites(server.db, 'deleted_ai_spend', 'insert');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await deleteTheAccount(leaving);
      expect(logged).toHaveBeenCalledWith('Account deletion: could not keep what its AI requests cost:', expect.anything());
    } finally {
      logged.mockRestore();
      await restore();
    }
    expect(await server.db.select().from(user).where(eq(user.id, leaving))).toEqual([]);
    // Its requests went with the account, the old way: the month's spend no longer has them.
    expect(await server.db.select().from(aiRequests).where(eq(aiRequests.userId, leaving))).toEqual([]);
    expect(await server.db.select().from(deletedAiSpend)).toEqual([]);
  });
});

describe('AI requests at the ceiling', () => {
  const post = (cookie: string, action: string, body: unknown) =>
    server.request(`/api/ai/${action}`, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });
  const MAKE_NOTE = { topic: 'water cycle', length: 'short' };
  const INK = serializeSheets([{ v: 1, paper: 'lined', height: PAGE_HEIGHT, strokes: [{ c: '#1f2933', w: 5, p: [100, 100, 200, 110, 300, 100] }] }]);

  /** A new user, on Free or on a plan (given by an admin, or a free trial). */
  async function onPlan(email: string, plan?: PlanId, source: 'grant' | 'trial' = 'grant') {
    const signedUp = await server.signUp(email);
    if (plan) {
      const startsAt = new Date(Date.now() - 60_000);
      await addSubscription(server.db, { userId: signedUp.user.id, plan, source, startsAt, endsAt: new Date(startsAt.getTime() + 7 * 86_400_000) });
    }
    return signedUp;
  }
  const creditsUsed = async (userId: string) =>
    (await server.db.select({ credits: aiUsage.credits }).from(aiUsage).where(eq(aiUsage.userId, userId))).reduce((n, r) => n + r.credits, 0);
  const loggedModels = async (userId: string) =>
    (await server.db.select({ model: aiRequests.model }).from(aiRequests).where(eq(aiRequests.userId, userId))).map((r) => r.model);

  it('run as asked below it', async () => {
    await spend(0.99);
    const free = await onPlan('below-free@example.com');
    const res = await post(free.cookie, 'make_note', MAKE_NOTE);
    expect(res.status).toBe(200);
    expect(asked.map((r) => r.model)).toEqual(['smart-model']);
    expect(await creditsUsed(free.user.id)).toBe(2);
  });

  it('pause on the free plan, before anything is charged, asked or logged', async () => {
    await spend(1);
    const free = await onPlan('paused-free@example.com');
    const res = await post(free.cookie, 'make_note', MAKE_NOTE);
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body).toEqual({
      error: expect.stringMatching(
        /^AI on the free plan is paused for the rest of the month: StudyMeAI's AI budget for this month has run out\. It's back on 1 [A-Z][a-z]+ \(India time\)\.$/,
      ),
      code: 'ai_paused',
      resumesAt: resumesAt(),
      // The credits, saying the same, for the app to show under its AI screens.
      usage: expect.objectContaining({ used: 0, ceiling: { kind: 'paused', message: body.error, resumesAt: resumesAt() } }),
    });
    expect(asked).toEqual([]);
    expect(await creditsUsed(free.user.id)).toBe(0);
    expect(await loggedModels(free.user.id)).toEqual([]);
  });

  it('still give a paused free student a kept answer, which costs nothing, but nothing new', async () => {
    const SUMMARY = { title: 'Water', body: 'Water evaporates, condenses and falls as rain.', format: 'quick' };
    const free = await onPlan('paused-kept@example.com');
    await spend(0.5);
    expect((await post(free.cookie, 'summarize', SUMMARY)).status).toBe(200);
    expect(await creditsUsed(free.user.id)).toBe(2);
    const before = asked.length;

    await spend(0.5); // the ceiling is reached
    const again = await post(free.cookie, 'summarize', SUMMARY);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ cached: true, usage: { cost: 0, ceiling: { kind: 'paused' } } });
    // Something new, or the same asked for afresh, is paused.
    const other = await post(free.cookie, 'summarize', { ...SUMMARY, body: 'Plants make sugar from light.' });
    const fresh = await server.request('/api/ai/summarize?fresh=1', { method: 'POST', headers: { Cookie: free.cookie }, body: JSON.stringify(SUMMARY) });
    for (const res of [other, fresh]) {
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ code: 'ai_paused' });
    }
    expect(asked.length).toBe(before);
    expect(await creditsUsed(free.user.id)).toBe(2);
    expect(await loggedModels(free.user.id)).toEqual(['smart-model', 'smart-model']); // answered, then kept
  });

  /** make_note with an Idempotency-Key, as the app sends every request. make_note keeps no answers. */
  const postKeyed = (cookie: string, key: string, query = '') =>
    server.request(`/api/ai/make_note${query}`, { method: 'POST', headers: { Cookie: cookie, 'Idempotency-Key': key }, body: JSON.stringify(MAKE_NOTE) });

  it('give an answer paid for before the pause again, for its Idempotency-Key, taking nothing', async () => {
    const free = await onPlan('paused-replay@example.com');
    await spend(0.5);
    const first = await postKeyed(free.cookie, 'replay-1');
    expect(first.status).toBe(200);
    const { usage: _paid, ...answer } = (await first.json()) as Record<string, unknown>;
    expect(await creditsUsed(free.user.id)).toBe(2);
    const before = asked.length;

    // The ceiling is reached; the answer never got to the app, which sends the request again.
    await spend(0.5);
    const again = await postKeyed(free.cookie, 'replay-1');
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ ...answer, replayed: true, usage: { cost: 0, ceiling: { kind: 'paused' } } });
    expect(asked.length).toBe(before);
    expect(await creditsUsed(free.user.id)).toBe(2);
    // A new key is a new request, which is paused.
    expect((await postKeyed(free.cookie, 'replay-2')).status).toBe(503);
  });

  it('give an answer paid for on the smart model again after the ceiling moves the student to the fast one, not charging twice', async () => {
    const trial = await onPlan('fast-replay@example.com', TRIAL_PLAN, 'trial');
    await spend(0.5);
    expect((await postKeyed(trial.cookie, 'smart-1')).status).toBe(200);
    expect(asked.at(-1)!.model).toBe('smart-model');
    // And one where the student asked for the lighter version.
    expect((await postKeyed(trial.cookie, 'light-1', '?model=fast')).status).toBe(200);
    expect(asked.at(-1)!.model).toBe('fast-model');
    expect(await creditsUsed(trial.user.id)).toBe(3);
    const before = asked.length;

    await spend(0.5); // from now on, the fast model
    for (const [key, query] of [['smart-1', ''], ['light-1', '?model=fast']]) {
      const again = await postKeyed(trial.cookie, key, query);
      expect(again.status).toBe(200);
      expect(await again.json()).toMatchObject({ replayed: true, usage: { cost: 0, ceiling: { kind: 'fast' } } });
    }
    expect(asked.length).toBe(before);
    expect(await creditsUsed(trial.user.id)).toBe(3);
  });

  it('say a request is still being answered, not paused, when the pause comes while the AI writes it', async () => {
    const free = await onPlan('paused-running@example.com');
    let release = () => {};
    hold = new Promise((resolve) => (release = resolve));
    try {
      const first = postKeyed(free.cookie, 'running-1');
      await vi.waitFor(() => expect(asked.length).toBe(1));
      await spend(1);
      const again = await postKeyed(free.cookie, 'running-1');
      expect(again.status).toBe(409);
      expect(await again.json()).toMatchObject({ code: 'still_running' });
      release();
      expect((await first).status).toBe(200);
    } finally {
      hold = null;
      release();
    }
  });

  it('keep saying the AI is paused, not that there are too many requests, however often a student asks', async () => {
    await spend(1);
    const free = await onPlan('paused-often@example.com');
    // More than AI_PER_MINUTE (10) requests in a minute.
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await post(free.cookie, 'make_note', MAKE_NOTE)).status);
    expect(codes).toEqual(Array(12).fill(503));
  });

  it('run on the fast model, at its price, for free trials and plans given by an admin', async () => {
    await spend(1.2);
    const trial = await onPlan('fast-trial@example.com', TRIAL_PLAN, 'trial');
    const given = await onPlan('fast-given@example.com', 'pro');
    for (const { cookie, user: who } of [trial, given]) {
      // Asking for the smart model makes no difference.
      const res = await post(cookie, 'make_note', MAKE_NOTE);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { usage: { cost: number } }).usage.cost).toBe(1);
      expect(asked.at(-1)!.model).toBe('fast-model');
      expect(await loggedModels(who.id)).toEqual(['fast-model']);
      expect(await creditsUsed(who.id)).toBe(1);
    }
  });

  it('are explained to the student with their credits: in the status, and in every answer and refusal', async () => {
    const free = await onPlan('told-free@example.com');
    const trial = await onPlan('told-trial@example.com', TRIAL_PLAN, 'trial');
    const usageAt = async (cookie: string, path: string) =>
      ((await (await server.request(path, { headers: { Cookie: cookie } })).json()) as { usage: object }).usage;
    const usageOf = async (res: Response) => ((await res.json()) as { usage: object }).usage;
    const STATUS = ['/api/ai', '/api/handwriting'];

    // Below it, nothing to say.
    await spend(0.99);
    for (const path of STATUS) {
      expect(await usageAt(free.cookie, path)).not.toHaveProperty('ceiling');
      expect(await usageAt(trial.cookie, path)).not.toHaveProperty('ceiling');
    }
    expect(await usageOf(await post(trial.cookie, 'make_note', MAKE_NOTE))).not.toHaveProperty('ceiling');

    await spend(0.01); // the ceiling is reached
    const fast = {
      kind: 'fast',
      message: expect.stringMatching(
        /^StudyMeAI's AI budget for this month has run out, so until 1 [A-Z][a-z]+ \(India time\) the AI answers with its lighter, faster model\.$/,
      ),
      resumesAt: resumesAt(),
    };
    const paused = { kind: 'paused', message: expect.stringMatching(/^AI on the free plan is paused for the rest of the month/), resumesAt: resumesAt() };
    for (const path of STATUS) {
      expect(await usageAt(trial.cookie, path)).toMatchObject({ ceiling: fast });
      expect(await usageAt(free.cookie, path)).toMatchObject({ ceiling: paused });
    }
    expect(await usageOf(await post(free.cookie, 'make_note', MAKE_NOTE))).toMatchObject({ ceiling: paused });
    // An answer, the same request sent again with its key, and too few credits left.
    const keyed = () =>
      server.request('/api/ai/make_note', { method: 'POST', headers: { Cookie: trial.cookie, 'Idempotency-Key': 'told-1' }, body: JSON.stringify(MAKE_NOTE) });
    expect(await usageOf(await keyed())).toMatchObject({ cost: 1, ceiling: fast });
    const replayed = await keyed();
    expect(await replayed.json()).toMatchObject({ replayed: true, usage: { cost: 0, ceiling: fast } });
    await server.db.insert(aiUsage).values({ userId: trial.user.id, day: dayOf(new Date()), credits: MILLION }).onConflictDoUpdate({
      target: [aiUsage.userId, aiUsage.day],
      set: { credits: MILLION },
    });
    const short = await post(trial.cookie, 'make_note', { ...MAKE_NOTE, topic: 'clouds' });
    expect(short.status).toBe(429);
    expect(await usageOf(short)).toMatchObject({ left: 0, ceiling: fast });
  });

  it('pause reading handwriting for everyone: it has no cheaper model', async () => {
    await spend(1);
    const given = await onPlan('hw-given@example.com', 'pro_max');
    const res = await post(given.cookie, 'read_handwriting', { title: 'Leaf parts', ink: INK, style: 'exact' });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: expect.stringMatching(/^Reading handwriting is paused for the rest of the month: StudyMeAI's AI budget for this month has run out\./),
      code: 'ai_paused',
      resumesAt: resumesAt(),
      // The credits say what happens to the student's other AI: the fast model.
      usage: expect.objectContaining({ ceiling: expect.objectContaining({ kind: 'fast' }) }),
    });
    expect(asked).toEqual([]);
    expect(await creditsUsed(given.user.id)).toBe(0);
  });

  it('refuse new handwriting imports for everyone, and allow them again below it', async () => {
    const given = await onPlan('hw-import@example.com', 'pro');
    const create = (id: string) =>
      server.request('/api/handwriting/imports', { method: 'POST', headers: { Cookie: given.cookie }, body: JSON.stringify({ id }) });
    await spend(1);
    const id = randomUUID();
    const refused = await create(id);
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: expect.stringMatching(/^Reading handwriting is paused/), code: 'ai_paused', resumesAt: resumesAt() });
    await server.db.delete(aiRequests);
    expect((await create(id)).status).toBe(200);
  });
});

describe('alert emails', () => {
  const sent: Email[] = [];
  const mailer: Mailer = { send: async (email) => void sent.push(email) };
  const alerts = (ceiling: Ceiling = server.ceiling, { admins = ADMINS, using = mailer }: { admins?: string[]; using?: Mailer } = {}) =>
    sendCeilingAlerts(server.db, ceiling, { mailer: using, admins, adminURL: 'http://localhost:4000/admin' });
  const levelsMarked = async () => (await server.db.select({ level: aiCeilingAlerts.level }).from(aiCeilingAlerts)).map((r) => r.level).sort((a, b) => a - b);

  beforeEach(() => {
    sent.length = 0;
  });

  it('go to every admin once at 80% of the ceiling, and once at 100%', async () => {
    await spend(0.79);
    expect(await alerts()).toBeNull();
    await spend(0.01);
    expect(await alerts()).toBe(80);
    expect(sent.map((e) => e.to)).toEqual(ADMINS);
    expect(sent[0].subject).toMatch(/^StudyMeAI: AI spend at 80% of [A-Z][a-z]+ \d{4}'s ceiling$/);
    expect(sent[0].text).toContain('has cost $0.80 of the $1.00 ceiling (AI_MONTHLY_BUDGET_USD), 80%.');
    expect(sent[0].text).toContain('The admin pages show the spend: http://localhost:4000/admin');
    expect(sent[0].html).toContain('<p>');
    // Once a month.
    expect(await alerts()).toBeNull();
    expect(sent).toHaveLength(2);

    await spend(0.25);
    expect(await alerts()).toBe(100);
    expect(sent).toHaveLength(4);
    expect(sent[2].subject).toMatch(/^StudyMeAI: AI ceiling reached for [A-Z][a-z]+ \d{4}$/);
    expect(sent[2].text).toContain('has reached its ceiling: $1.05 of the $1.00 ceiling (AI_MONTHLY_BUDGET_USD), 105%.');
    expect(sent[2].text).toMatch(/Until 1 [A-Z][a-z]+, AI on the free plan and reading handwriting are paused, and everyone else's AI uses the fast model\./);
    expect(await alerts()).toBeNull();
    expect(await levelsMarked()).toEqual([80, 100]);
  });

  it('send only the 100% email when both are reached at once', async () => {
    await spend(1.5);
    expect(await alerts()).toBe(100);
    expect(sent.map((e) => e.subject)).toEqual([expect.stringMatching(/ceiling reached/), expect.stringMatching(/ceiling reached/)]);
    expect(await levelsMarked()).toEqual([80, 100]);
  });

  it('are tried again next time when they could not go out', async () => {
    await spend(0.9);
    const down: Mailer = {
      send: async () => {
        throw new Error('Resend is down');
      },
    };
    await expect(alerts(server.ceiling, { using: down })).rejects.toThrow('Resend is down');
    expect(await levelsMarked()).toEqual([]);
    expect(await alerts()).toBe(80);
    expect(sent).toHaveLength(2);
  });

  it('start again when the ceiling changes', async () => {
    await spend(0.9);
    expect(await alerts()).toBe(80);
    // Raised to $2: 45%, nothing to say until it reaches 80% of that.
    const raised = ceilingOf(2);
    expect(await alerts(raised)).toBeNull();
    await spend(0.7);
    expect(await alerts(raised)).toBe(80);
    expect(sent.at(-1)!.text).toContain('$1.60 of the $2.00 ceiling');
  });

  it('are not sent without admins or a ceiling', async () => {
    await spend(5);
    expect(await alerts(server.ceiling, { admins: [] })).toBeNull();
    expect(await alerts(ceilingOf(null))).toBeNull();
    expect(sent).toEqual([]);
    expect(await levelsMarked()).toEqual([]);
  });
});

describe('the admin pages', () => {
  const state = (spent: number, limit: number | null): CeilingState => ({
    month: '2026-12',
    spentMicroUsd: spent,
    limitMicroUsd: limit,
    percent: limit === null ? null : Math.floor((spent * 100) / limit),
    reached: limit !== null && spent >= limit,
    resumesAt: monthStart('2027-01'),
  });

  it("show the month's spend against the ceiling, as a warning from 80%", () => {
    expect(ceilingBanner(state(12_340_000, null))).toMatch(/^<p class="small">AI this month \(India time\): \$12\.34\. No AI ceiling: AI_MONTHLY_BUDGET_USD isn/);
    expect(ceilingBanner(state(25_000_000, 50 * MILLION))).toBe('<p class="small">AI this month (India time): $25.00 of the $50.00 ceiling (50%).</p>');
    expect(ceilingBanner(state(41_000_000, 50 * MILLION))).toMatch(
      /^<p class="error" role="status">AI this month \(India time\): \$41\.00 of the \$50\.00 ceiling \(82%\)\. At 100%, AI on the free plan and reading handwriting pause/,
    );
    expect(ceilingBanner(state(50_000_000, 50 * MILLION))).toMatch(
      /^<p class="error" role="status"><strong>AI ceiling reached:<\/strong> \$50\.00 of the \$50\.00 ceiling \(100%\)\. Until 1 January, AI on the free plan and reading handwriting are paused/,
    );
  });

  it('draw it as a bar of the ceiling, amber from 80% and red once it is reached', () => {
    /** The strip's class and its bar's width, checking it says what ceilingBanner says. */
    const strip = (spent: number, limit: number | null) => {
      const html = ceilingStrip(state(spent, limit));
      expect(html).toContain(ceilingBanner(state(spent, limit)));
      return [/^<div class="([^"]+)">/.exec(html)?.[1], /<span class="fill" style="width:([^"]+)"><\/span>/.exec(html)?.[1] ?? null];
    };
    expect(strip(12_340_000, null)).toEqual(['ceiling', null]);
    expect(strip(25_000_000, 50 * MILLION)).toEqual(['ceiling', '50.0%']);
    expect(strip(39_500_000, 50 * MILLION)).toEqual(['ceiling', '79.0%']);
    expect(strip(40_000_000, 50 * MILLION)).toEqual(['ceiling warn', '80.0%']);
    expect(strip(50_000_000, 50 * MILLION)).toEqual(['ceiling bad', '100.0%']);
    expect(strip(60_000_000, 50 * MILLION)).toEqual(['ceiling bad', '100.0%']);
  });

  it('show it at the top of each page', async () => {
    const { cookie, user: admin } = await server.signUp('boss@example.com');
    await server.db.update(user).set({ emailVerified: true }).where(eq(user.id, admin.id));
    await spend(0.85);
    for (const path of ['/admin', '/admin/plans/plus', `/admin/users/${admin.id}`]) {
      const res = await server.app.request(`http://localhost:4000${path}`, { headers: { Cookie: cookie } });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('AI this month (India time): $0.8500 of the $1.00 ceiling (85%). At 100%');
    }
  });
});
