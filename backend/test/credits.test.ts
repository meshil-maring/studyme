import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_PRICING, INPUT_BLOCK_TOKENS, pricesProblem, requestCredits, type CreditPricing } from '../src/ai/credit-prices.ts';
import { ACTION_NAMES } from '../src/ai/registry.ts';
import {
  balanceOf,
  charge,
  outOfCreditsMessage,
  refund,
  refundStaleCharges,
  releaseOldKeys,
  settle,
  spendable,
  usageView,
  type Balance,
  type Charge,
  type ChargeResult,
} from '../src/ai/credits.ts';
import { costByAction, cutOffShare, logRequest, outputTokensByAction, suggestedCap, suggestedCredits } from '../src/ai/log.ts';
import { CUT_OFF_MESSAGE, type AiModel } from '../src/ai/model.ts';
import { outputCap } from '../src/ai/output-caps.ts';
import { actionModels, creditPriceWarnings, priceList, unpricedRequests, whatPlansBuy } from '../src/ai/price-list.ts';
import {
  answerMicroUsd,
  BUILT_IN_PRICES,
  CREDIT_MICRO_USD,
  estimateInputTokens,
  FALLBACK_PRICE,
  parsePrices,
  PICTURE_TOKENS,
  priceOf,
  textTokens,
  tokensMicroUsd,
} from '../src/ai/pricing.ts';
import { addDays, dayOf, lastMomentOf, nextReset, untilText } from '../src/ai/usage.ts';
import { openDatabase, type Database } from '../src/db/client.ts';
import { aiRequests, aiUsage, creditBalances, creditLedger, subscriptions, user } from '../src/db/schema.ts';
import { aiConfigWarnings, readEnv, type AiConfig } from '../src/env.ts';
import { LAUNCH_PLANS, type PlanId } from '../src/plans/catalog.ts';
import { ask as askForImport } from '../src/handwriting/ai.ts';
import { addSubscription, planAt, planOf, subscriptionHistory, type Plan } from '../src/plans/service.ts';
import { refuseWrites } from './helpers.ts';

// AI credits: set prices per action and model, the India day, each plan's daily allowance, charging,
// settling and refunding, retries with an Idempotency-Key, Pro Max's rollover, and measuring what
// requests really cost (npm run ai:caps). No AI is asked: these are the rules on their own, with an
// in-memory database.

const HAIKU = BUILT_IN_PRICES['anthropic/claude-haiku-5.5'];
const SONNET = BUILT_IN_PRICES['anthropic/claude-sonnet-5.5'];

/** A price table like the one npm run ai:caps suggests, for a smart and a fast model. */
const PRICING: CreditPricing = {
  prices: { make_note: { 'smart-model': 25, 'fast-model': 3 }, flashcards: { 'fast-model': 2 } },
  unpriced: { fast: 1, other: 20 },
  blockTokens: 20_000,
};

const aiWith = (pricing: CreditPricing, extra: NodeJS.ProcessEnv = {}): AiConfig => ({
  ...readEnv({ NODE_ENV: 'test', AI_MODEL: 'smart-model', AI_FAST_MODEL: 'fast-model', AI_VISION_MODEL: 'vision-model', ...extra }).ai,
  credits: pricing,
});

describe('prices in AI credits', () => {
  const ai = aiWith(PRICING);

  it("costs an action's set price on its model, and the placeholder where it has none", () => {
    expect(requestCredits(ai, 'make_note', 'smart-model', 1000)).toBe(25);
    expect(requestCredits(ai, 'make_note', 'fast-model', 1000)).toBe(3);
    expect(requestCredits(ai, 'flashcards', 'fast-model', 1000)).toBe(2);
    // No price set: 1 on the fast model, 20 on any other.
    expect(requestCredits(ai, 'quiz', 'smart-model', 1000)).toBe(20);
    expect(requestCredits(ai, 'quiz', 'fast-model', 1000)).toBe(1);
    expect(requestCredits(ai, 'flashcards', 'smart-model', 1000)).toBe(20);
    // Names that are also properties of every object are not prices.
    expect(requestCredits(ai, 'constructor', 'fast-model', 1000)).toBe(1);
    expect(requestCredits(ai, 'make_note', 'toString', 1000)).toBe(20);
  });

  it('costs the price once for every started 20,000 input tokens', () => {
    expect(INPUT_BLOCK_TOKENS).toBe(20_000);
    expect(requestCredits(ai, 'make_note', 'smart-model', 0)).toBe(25);
    expect(requestCredits(ai, 'make_note', 'smart-model', 20_000)).toBe(25);
    expect(requestCredits(ai, 'make_note', 'smart-model', 20_001)).toBe(50);
    expect(requestCredits(ai, 'make_note', 'smart-model', 100_000)).toBe(125);
    expect(requestCredits(ai, 'quiz', 'fast-model', 45_000)).toBe(3);
  });

  it('takes only whole numbers of credits, 0 or more, as prices', () => {
    expect(pricesProblem(DEFAULT_PRICING.prices)).toBeNull();
    expect(pricesProblem({ quiz: { m: 0 } })).toBeNull();
    expect(pricesProblem({ quiz: { m: 1.5 } })).toBe('The price of quiz on m must be a whole number of AI credits, 0 or more, not 1.5.');
    expect(pricesProblem({ quiz: { m: -1 } })).toMatch(/quiz on m .* not -1/);
    expect(pricesProblem({ quiz: { m: Number.NaN } })).toMatch(/not NaN/);
  });

  it('prices every request at 1 credit on the free model production runs, so none is left on the placeholder', () => {
    const free = 'nvidia/nemotron-3.5-super-vl:free';
    const source = { NODE_ENV: 'test', AI_MODEL: free, AI_FAST_MODEL: free, AI_VISION_MODEL: free };
    const { ai } = readEnv(source);
    const requests = [...ACTION_NAMES, 'handwriting-import:read', 'handwriting-import:organize', 'handwriting-import:extras', 'handwriting-import:draw'];
    for (const name of requests) expect([name, requestCredits(ai, name, free, 1_000)]).toEqual([name, 1]);
    expect(new Set(Object.values(priceList(ai)).flatMap((models) => Object.values(models)))).toEqual(new Set([1]));
    expect(unpricedRequests(ai)).toEqual([]);
    // A long input still costs once for every started block.
    expect(requestCredits(ai, 'chat', free, INPUT_BLOCK_TOKENS + 1)).toBe(2);
    // On another model, the placeholder still applies.
    expect(requestCredits(ai, 'chat', 'some-other-model', 1_000)).toBe(20);
  });

  it('uses the price table in the code, and warns about the settings from before plans', () => {
    expect(readEnv({ NODE_ENV: 'test', AI_DAILY_CREDITS: '15' }).ai.credits).toEqual(DEFAULT_PRICING);
    const source = { NODE_ENV: 'test', AI_DAILY_TOKENS: '60', AI_DAILY_CREDITS: '15', AI_FAST_MODEL: 'my-fast-model' };
    const warnings = aiConfigWarnings(source, readEnv(source).ai);
    expect(warnings).toEqual([
      'AI_DAILY_TOKENS, AI_DAILY_CREDITS no longer do anything: each plan gives its own AI credits a day (README "Plans").',
      "No price in US dollars for my-fast-model: when the provider doesn't report what a request cost, it is logged at the dearest price. Set AI_MODEL_PRICES.",
    ]);
    expect(aiConfigWarnings({ NODE_ENV: 'test', AI_DAILY_CREDITS: '15' }, readEnv({ NODE_ENV: 'test' }).ai)).toEqual([
      'AI_DAILY_CREDITS no longer does anything: each plan gives its own AI credits a day (README "Plans").',
    ]);
    expect(aiConfigWarnings({ NODE_ENV: 'test' }, readEnv({ NODE_ENV: 'test' }).ai)).toEqual([]);
  });
});

describe('the price list', () => {
  it('knows which models each action can use: the vision model, the smart one with its lighter version, or the fast one', () => {
    const ai = aiWith(PRICING);
    expect(actionModels(ai, 'read_handwriting')).toEqual({ smart: 'vision-model' });
    expect(actionModels(ai, 'make_note')).toEqual({ smart: 'smart-model', fast: 'fast-model' });
    expect(actionModels(ai, 'summarize')).toEqual({ smart: 'smart-model', fast: 'fast-model' }); // picks by format
    expect(actionModels(ai, 'flashcards')).toEqual({ fast: 'fast-model' });
    // With one model for both, there is no lighter version.
    expect(actionModels(aiWith(PRICING, { AI_FAST_MODEL: 'smart-model' }), 'make_note')).toEqual({ smart: 'smart-model' });
  });

  it('shows what each action costs on each model', () => {
    const list = priceList(aiWith(PRICING));
    expect(list.make_note).toEqual({ smart: 25, fast: 3 });
    expect(list.flashcards).toEqual({ fast: 2 });
    expect(list.quiz).toEqual({ smart: 20, fast: 1 });
    expect(list.read_handwriting).toEqual({ smart: 20 });
  });

  it("shows how many of each request a plan's daily credits buy", () => {
    const plans = [
      { name: 'Free', dailyCredits: 3 },
      { name: 'Pro', dailyCredits: 100 },
    ];
    const prices = [
      { request: 'make_note on smart-model', credits: 20 },
      { request: 'flashcards on fast-model', credits: 1 },
      { request: 'chat on fast-model', credits: 3 },
      { request: 'quiz on smart-model', credits: 40 },
      { request: 'free one', credits: 0 },
    ];
    expect(whatPlansBuy(prices, plans)).toEqual([
      { request: 'make_note on smart-model', credits: 20, Free: 0, Pro: 5 },
      { request: 'flashcards on fast-model', credits: 1, Free: 3, Pro: 100 },
      { request: 'chat on fast-model', credits: 3, Free: 1, Pro: 33 },
      { request: 'quiz on smart-model', credits: 40, Free: 0, Pro: 2 }, // 2.5: only whole requests
      { request: 'free one', credits: 0, Free: 'no limit', Pro: 'no limit' },
    ]);
  });

  it('warns at startup about requests with no set price, until every one has one', () => {
    const ai = aiWith(PRICING);
    const unpriced = unpricedRequests(ai);
    expect(unpriced).toContain('quiz on smart-model');
    expect(unpriced).toContain('handwriting-import:read on vision-model');
    expect(unpriced).toContain('handwriting-import:draw on smart-model');
    expect(unpriced).not.toContain('make_note on smart-model');
    expect(creditPriceWarnings(ai)).toEqual([
      expect.stringMatching(
        /^\d+ AI requests have no price in AI credits \(enhance_note on smart-model, enhance_note on fast-model, ask_selection on smart-model and \d+ more\), so they cost the placeholder: 1 on the fast model, 20 on any other\. Fill in CREDIT_PRICES \(src\/ai\/credit-prices\.ts\) from npm run ai:caps before launch\.$/,
      ),
    ]);

    // Prices npm run ai:caps is about to suggest don't count, but only under the configured model's name.
    const after = unpricedRequests(ai, [
      { action: 'quiz', model: 'smart-model' },
      { action: 'enhance_note', model: 'anthropic/claude-sonnet-5.5' },
    ]);
    expect(after).not.toContain('quiz on smart-model');
    expect(after).toContain('quiz on fast-model');
    expect(after).toContain('enhance_note on smart-model');
    expect(after).toHaveLength(unpriced.length - 1);

    // Every request priced: no warning.
    const prices: CreditPricing['prices'] = {};
    for (const pair of unpriced) {
      const [action, model] = pair.split(' on ');
      prices[action] = { ...prices[action], [model]: 5 };
    }
    expect(creditPriceWarnings(aiWith({ ...PRICING, prices: { ...PRICING.prices, ...prices } }))).toEqual([]);
  });
});

describe('what requests really cost us, in US dollars', () => {
  it("prices tokens at each model's dollars per million, Haiku's long prompts higher", () => {
    expect(tokensMicroUsd(HAIKU, 3000, 0)).toBe(300);
    expect(tokensMicroUsd(HAIKU, 0, 600)).toBe(300);
    expect(tokensMicroUsd(SONNET, 150, 0)).toBe(300);
    expect(tokensMicroUsd(SONNET, 0, 30)).toBe(300);
    // Past 100,000 input tokens the whole request costs $0.50 / $2.50 a million on Haiku.
    expect(tokensMicroUsd(HAIKU, 100_000, 1000)).toBe(10_000 + 500);
    expect(tokensMicroUsd(HAIKU, 100_001, 1000)).toBe(52_501); // 52,500.5 rounded up
    expect(tokensMicroUsd(HAIKU, 30, 0)).toBe(3); // 0.1 × 30 is 3.0000000000000004 in floating point
  });

  it('uses the dearest price for a model without one, so a cost is never logged too low', () => {
    expect(priceOf('someone/unknown-model', BUILT_IN_PRICES)).toBe(FALLBACK_PRICE);
    expect(FALLBACK_PRICE).toBe(SONNET);
  });

  it('reads AI_MODEL_PRICES, and refuses a pair it cannot read', () => {
    expect(parsePrices('anthropic/claude-haiku-5.5=0.10/0.50, my-model:free=0/0')).toEqual({
      'anthropic/claude-haiku-5.5': { input: 0.1, output: 0.5 },
      'my-model:free': { input: 0, output: 0 },
    });
    expect(parsePrices(undefined)).toEqual({});
    expect(() => parsePrices('my-model=cheap')).toThrow(/AI_MODEL_PRICES/);
    expect(() => parsePrices('=1/2')).toThrow(/AI_MODEL_PRICES/);
    expect(() => parsePrices('m=-1/2')).toThrow(/AI_MODEL_PRICES/);
    const ai = readEnv({ NODE_ENV: 'test', AI_MODEL_PRICES: 'my-model=1/4' }).ai;
    expect(ai.prices['my-model']).toEqual({ input: 1, output: 4 });
    expect(ai.prices['anthropic/claude-haiku-5.5']).toEqual(HAIKU);
  });

  it('is what the provider reported, else the tokens at the price, else unknown', () => {
    expect(answerMicroUsd({ inputTokens: 1, outputTokens: 1, cost: 0.0035 }, 'anthropic/claude-haiku-5.5', BUILT_IN_PRICES)).toBe(3500);
    expect(answerMicroUsd({ inputTokens: 2000, outputTokens: 1000, cost: null }, 'anthropic/claude-haiku-5.5', BUILT_IN_PRICES)).toBe(700);
    expect(answerMicroUsd(undefined, 'anthropic/claude-haiku-5.5', BUILT_IN_PRICES)).toBeNull();
  });

  it('estimates input on the high side: 1 token per 3 plain characters, 1 per other character', () => {
    expect(textTokens('abcdef')).toBe(2);
    expect(textTokens('abcdefg')).toBe(3);
    expect(textTokens('प्रकाश')).toBe(6); // Devanagari: each character counted as a token
    expect(textTokens('')).toBe(0);
  });

  it('counts each picture or PDF page as PICTURE_TOKENS, not the size of its data', () => {
    const picture = { type: 'image_url' as const, image_url: { url: `data:image/jpeg;base64,${'A'.repeat(500_000)}` } };
    const pdf = { type: 'file' as const, file: { filename: 'p.pdf', file_data: `data:application/pdf;base64,${'A'.repeat(500_000)}` } };
    const tokens = estimateInputTokens([
      { role: 'system', content: 'abc' },
      { role: 'user', content: [{ type: 'text', text: 'abc' }, picture, pdf] },
    ]);
    expect(tokens).toBe(8 + 1 + 8 + 1 + 2 * PICTURE_TOKENS);
  });
});

describe('output caps', () => {
  const caps = { key_points: { 'anthropic/claude-haiku-5.5': 1500 }, broken: { m: 0 } };
  it("lowers an action's own limit to its measured cap for that model, never raises it", () => {
    expect(outputCap('key_points', 'anthropic/claude-haiku-5.5', 5000, caps)).toBe(1500);
    expect(outputCap('key_points', 'anthropic/claude-haiku-5.5', 1000, caps)).toBe(1000);
    expect(outputCap('key_points', 'anthropic/claude-sonnet-5.5', 5000, caps)).toBe(5000); // not measured on this model
    expect(outputCap('flashcards', 'anthropic/claude-haiku-5.5', 7500, caps)).toBe(7500);
    expect(outputCap('broken', 'm', 7500, caps)).toBe(7500);
    expect(outputCap('constructor', 'm', 7500, caps)).toBe(7500);
  });

  it('suggests a cap 25% over the 99th percentile, in steps of 500', () => {
    expect(suggestedCap(1000)).toBe(1500);
    expect(suggestedCap(1200)).toBe(1500);
    expect(suggestedCap(1201)).toBe(2000);
    expect(suggestedCap(0)).toBe(500);
  });
});

describe('the India day', () => {
  it('starts at midnight IST (18:30 UTC the day before)', () => {
    expect(dayOf(new Date('2026-12-08T18:29:59Z'))).toBe('2026-12-08');
    expect(dayOf(new Date('2026-12-08T18:30:00Z'))).toBe('2026-12-09');
    expect(dayOf(new Date('2026-12-31T19:00:00Z'))).toBe('2027-01-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(lastMomentOf('2026-12-08').toISOString()).toBe('2026-12-08T18:29:59.999Z');
    expect(dayOf(lastMomentOf('2026-12-08'))).toBe('2026-12-08');
  });

  it('resets at the next midnight IST, and says how long until then', () => {
    expect(nextReset(new Date('2026-12-08T10:00:00Z')).toISOString()).toBe('2026-12-08T18:30:00.000Z');
    expect(nextReset(new Date('2026-12-08T18:30:00Z')).toISOString()).toBe('2026-12-09T18:30:00.000Z');
    expect(nextReset(new Date('2026-02-28T20:00:00Z')).toISOString()).toBe('2026-03-01T18:30:00.000Z');
    const now = new Date('2026-12-08T13:10:00Z');
    expect(untilText(nextReset(now), now)).toBe('in 5 h 20 min');
    expect(untilText(new Date('2026-12-08T13:22:00Z'), now)).toBe('in 12 min');
    expect(untilText(now, now)).toBe('in 1 min');
  });
});

describe('what the app is told', () => {
  const plan = (id: PlanId, rank: number): Plan => ({ ...LAUNCH_PLANS[id], id, rank, version: 1, versionId: rank + 1 });
  const FREE = plan('free', 0);
  const PRO_MAX = plan('pro_max', 4);
  const now = new Date('2026-12-08T13:10:00Z'); // 18:40 IST, 5 h 20 min before midnight

  it('shows usage in AI credits: used and left of the day, carried over, this request, and when it resets', () => {
    const free: Balance = { plan: FREE, day: '2026-12-08', used: 2, left: 1, bonus: 0, rollover: null };
    expect(usageView(free, now, 2)).toEqual({ used: 2, limit: 3, left: 1, bonus: 0, rollover: null, cost: 2, resetsAt: '2026-12-08T18:30:00.000Z' });
    const max: Balance = { plan: PRO_MAX, day: '2026-12-08', used: 500, left: 0, bonus: 0, rollover: 1300 };
    expect(usageView(max, now)).toEqual({ used: 500, limit: 500, left: 0, bonus: 0, rollover: 1300, resetsAt: '2026-12-08T18:30:00.000Z' });
    expect(spendable(free)).toBe(1);
    expect(spendable(max)).toBe(1300);
  });

  it("says what a refused request needs, what is left, and the plan's credits", () => {
    const free: Balance = { plan: FREE, day: '2026-12-08', used: 2, left: 1, bonus: 0, rollover: null };
    expect(outOfCreditsMessage(20, free, now)).toBe(
      'This needs 20 AI credits and you have 1 left today. The Free plan gives 3 AI credits a day; yours reset at midnight India time (in 5 h 20 min).',
    );
    expect(outOfCreditsMessage(1, { ...free, used: 3, left: 0 }, now)).toMatch(/^This needs 1 AI credit and you have 0 left today\./);
    const max: Balance = { plan: PRO_MAX, day: '2026-12-08', used: 500, left: 0, bonus: 0, rollover: 1300 };
    expect(outOfCreditsMessage(1400, max, now)).toBe(
      'This needs 1400 AI credits and you have 1300 left today, counting 1300 carried over. ' +
        'The Pro Max plan gives 500 AI credits a day; yours reset at midnight India time (in 5 h 20 min).',
    );
  });
});

describe('charging AI credits', () => {
  let database: Database;
  let db: Database['db'];
  /** 12:00 IST, 9 December 2026. */
  const NOON = new Date('2026-12-09T06:30:00Z');
  /** Midnight IST at the start of an India day. */
  const startOf = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 5.5 * 3_600_000);
  let n = 0;

  /** A new user, on `plan` from `startsAt` until `endsAt` (Free without a plan). */
  async function newUser(plan: PlanId = 'free', startsAt = new Date(NOON.getTime() - 60_000), endsAt: Date | null = null) {
    const id = `credits-user-${++n}`;
    await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
    if (plan !== 'free') await addSubscription(db, { userId: id, plan, source: 'grant', startsAt, endsAt });
    return id;
  }
  const take = (userId: string, credits: number, now = NOON, key?: { key: string; hash: string }) =>
    charge(db, { userId, action: 'key_points', model: 'fast-model', credits, key }, now);
  const charged = (result: ChargeResult): Charge => {
    if (result.kind !== 'charged') throw new Error(`Expected a charge, got ${result.kind}`);
    return result.charge;
  };
  const ledgerOf = (userId: string) =>
    db
      .select({
        kind: creditLedger.kind,
        day: creditLedger.day,
        credits: creditLedger.credits,
        fromRollover: creditLedger.fromRollover,
        status: creditLedger.status,
        costMicroUsd: creditLedger.costMicroUsd,
      })
      .from(creditLedger)
      .where(eq(creditLedger.userId, userId))
      .orderBy(creditLedger.id);
  const usageOn = async (userId: string, day: string) =>
    (await db.select().from(aiUsage).where(and(eq(aiUsage.userId, userId), eq(aiUsage.day, day))))[0];
  const storedRollover = async (userId: string) =>
    (await db.select().from(creditBalances).where(eq(creditBalances.userId, userId)))[0]?.rollover;

  beforeAll(async () => {
    database = await openDatabase('memory://');
    db = database.db;
  });
  afterAll(() => database.close());

  it("gives each plan's AI credits a day: 3, 10, 15, 100 and 500, with rollover only on Pro Max", async () => {
    const plans: [PlanId, number, number | null][] = [
      ['free', 3, null],
      ['starter', 10, null],
      ['plus', 15, null],
      ['pro', 100, null],
      ['pro_max', 500, 0],
    ];
    for (const [plan, daily, rollover] of plans) {
      const balance = await balanceOf(db, await newUser(plan), NOON);
      expect([balance.plan.id, balance.day, balance.used, balance.left, balance.rollover]).toEqual([plan, '2026-12-09', 0, daily, rollover]);
    }
  });

  it('takes a price only when it fits what is left, and nothing when it does not', async () => {
    const id = await newUser();
    expect((await take(id, 4)).kind).toBe('short'); // more than a whole day on Free
    const first = await take(id, 2);
    expect(first).toMatchObject({ kind: 'charged', charge: { userId: id, day: '2026-12-09', credits: 2, fromRollover: 0 }, balance: { used: 2, left: 1 } });
    const short = await take(id, 2);
    expect(short).toMatchObject({ kind: 'short', balance: { used: 2, left: 1, rollover: null } });
    expect((await take(id, 1)).kind).toBe('charged'); // exactly what is left
    expect(await balanceOf(db, id, NOON)).toMatchObject({ used: 3, left: 0 });
    expect(await ledgerOf(id)).toEqual([
      { kind: 'charge', day: '2026-12-09', credits: 2, fromRollover: 0, status: 'held', costMicroUsd: null },
      { kind: 'charge', day: '2026-12-09', credits: 1, fromRollover: 0, status: 'held', costMicroUsd: null },
    ]);
  });

  it('lets only as many requests at once as fit take credits', async () => {
    const id = await newUser();
    const results = await Promise.all(Array.from({ length: 8 }, () => take(id, 1)));
    expect(results.filter((r) => r.kind === 'charged')).toHaveLength(3);
    expect(results.filter((r) => r.kind === 'short')).toHaveLength(5);
    expect((await balanceOf(db, id, NOON)).used).toBe(3);
  });

  it('keeps the price of an answered request, with what it really cost us, counted once', async () => {
    const id = await newUser();
    const first = charged(await take(id, 2));
    await settle(db, first, { costMicroUsd: 1234.2 });
    await settle(db, first, { costMicroUsd: 1234.2 }); // a second time changes nothing
    const second = charged(await take(id, 1));
    await settle(db, second, { costMicroUsd: null }); // the provider didn't say
    expect(await usageOn(id, '2026-12-09')).toMatchObject({ count: 2, credits: 3, microUsd: 1235 });
    expect(await ledgerOf(id)).toEqual([
      { kind: 'charge', day: '2026-12-09', credits: 2, fromRollover: 0, status: 'charged', costMicroUsd: 1235 },
      { kind: 'charge', day: '2026-12-09', credits: 1, fromRollover: 0, status: 'charged', costMicroUsd: null },
    ]);
  });

  it('gives back the price of a failed request, once', async () => {
    const id = await newUser();
    const failed = charged(await take(id, 3));
    expect(await refund(db, failed, NOON)).toBe(true);
    expect(await refund(db, failed, NOON)).toBe(false);
    await settle(db, failed, { costMicroUsd: 500 }); // too late: it was refunded
    expect(await balanceOf(db, id, NOON)).toMatchObject({ used: 0, left: 3 });
    expect(await usageOn(id, '2026-12-09')).toMatchObject({ count: 0, credits: 0, microUsd: 0 });
    expect((await ledgerOf(id))[0]).toMatchObject({ status: 'refunded', costMicroUsd: null });
  });

  it("marks a request paid for only together with its day's count: if that fails, it can still be given back", async () => {
    const id = await newUser();
    const held = charged(await take(id, 2));
    const putBack = await refuseWrites(db, 'ai_usage', { column: 'count' });
    try {
      await expect(settle(db, held, { costMicroUsd: 700 })).rejects.toThrow();
    } finally {
      await putBack();
    }
    expect((await ledgerOf(id))[0]).toMatchObject({ status: 'held', costMicroUsd: null });
    expect(await refund(db, held, NOON)).toBe(true);
    expect(await balanceOf(db, id, NOON)).toMatchObject({ used: 0, left: 3 });
  });

  it("keeps a handwriting page's answer once it is paid for, even when the request can't be logged", async () => {
    const id = await newUser();
    const config = aiWith({ prices: {}, unpriced: { fast: 1, other: 1 }, blockTokens: INPUT_BLOCK_TOKENS });
    const model: AiModel = async () => ({ text: 'the page', usage: { inputTokens: 10, outputTokens: 5, cost: 0.0001 } });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const putBack = await refuseWrites(db, 'ai_requests', 'insert');
    try {
      const read = await askForImport(
        { db, model, config },
        {
          userId: id,
          action: 'handwriting-import:read',
          request: { model: 'vision-model', messages: [{ role: 'user', content: 'Read this page.' }], maxTokens: 100 },
          parse: (text) => text,
        },
      );
      expect(read).toMatchObject({ value: 'the page', credits: 1 });
      expect(errors).toHaveBeenCalledWith('Could not log an AI request:', expect.anything());
    } finally {
      await putBack();
      errors.mockRestore();
    }
    expect((await ledgerOf(id)).map((entry) => entry.status)).toEqual(['charged']);
  });

  it('counts a request that runs past midnight on the day it started, and the new day starts fresh', async () => {
    const id = await newUser();
    const lateEvening = new Date('2026-12-08T18:29:00Z'); // 23:59 IST, 8 December
    const afterMidnight = new Date('2026-12-08T18:31:00Z'); // 00:01 IST, 9 December
    const running = charged(await take(id, 2, lateEvening));
    expect(running.day).toBe('2026-12-08');
    expect(await balanceOf(db, id, afterMidnight)).toMatchObject({ day: '2026-12-09', used: 0, left: 3 });
    await settle(db, running, { costMicroUsd: 900 });
    const failing = charged(await take(id, 1, lateEvening));
    expect(await refund(db, failing, afterMidnight)).toBe(true);
    expect(await usageOn(id, '2026-12-08')).toMatchObject({ count: 1, credits: 2, microUsd: 900 });
    expect(await balanceOf(db, id, afterMidnight)).toMatchObject({ used: 0, left: 3 });
  });

  it('gives back credits held by a server that stopped, after 30 minutes', async () => {
    const id = await newUser();
    const now = new Date();
    const stale = charged(await take(id, 1, now));
    const fresh = charged(await take(id, 1, now));
    await db
      .update(creditLedger)
      .set({ createdAt: new Date(now.getTime() - 31 * 60_000).toISOString() })
      .where(eq(creditLedger.id, stale.id));
    expect(await refundStaleCharges(db, now)).toBe(1);
    const rows = await db.select({ id: creditLedger.id, status: creditLedger.status }).from(creditLedger).where(eq(creditLedger.userId, id));
    expect(rows.find((r) => r.id === stale.id)?.status).toBe('refunded');
    expect(rows.find((r) => r.id === fresh.id)?.status).toBe('held');
    expect((await balanceOf(db, id, now)).used).toBe(1);
  });

  describe('sent again with an Idempotency-Key', () => {
    const key = (k: string, hash = 'hash-a') => ({ key: k, hash });

    it('is charged once: told it is still running, then given the first answer', async () => {
      const id = await newUser();
      const now = new Date();
      const first = charged(await take(id, 2, now, key('k-1')));
      expect(await take(id, 2, now, key('k-1'))).toEqual({ kind: 'running' });
      await settle(db, first, { costMicroUsd: 100, answer: { body: '- point' } });
      expect(await take(id, 2, now, key('k-1'))).toEqual({ kind: 'replayed', answer: { body: '- point' } });
      expect((await balanceOf(db, id, now)).used).toBe(2);
      expect(await ledgerOf(id)).toHaveLength(1);
    });

    it('refuses the same key for a different request', async () => {
      const id = await newUser();
      const now = new Date();
      charged(await take(id, 1, now, key('k-2')));
      expect(await take(id, 1, now, key('k-2', 'hash-b'))).toEqual({ kind: 'other' });
      // Keys are per user.
      expect((await take(await newUser(), 1, now, key('k-2', 'hash-b'))).kind).toBe('charged');
    });

    it('is charged again after a failure, or after a day', async () => {
      const id = await newUser();
      const now = new Date();
      const failed = charged(await take(id, 1, now, key('k-3')));
      await refund(db, failed, now);
      const retried = charged(await take(id, 1, now, key('k-3')));
      await settle(db, retried, { costMicroUsd: 100, answer: { body: 'x' } });
      // A day later the key is let go, and the same request is a new one.
      await db
        .update(creditLedger)
        .set({ createdAt: new Date(now.getTime() - 25 * 3_600_000).toISOString() })
        .where(eq(creditLedger.id, retried.id));
      expect((await take(id, 1, now, key('k-3'))).kind).toBe('charged');
      expect((await balanceOf(db, id, now)).used).toBe(2);
    });

    it('lets go of keys and their answers after a day (the hourly sweep)', async () => {
      const id = await newUser();
      const now = new Date();
      const old = charged(await take(id, 1, now, key('k-4')));
      await settle(db, old, { costMicroUsd: 100, answer: { body: 'old' } });
      const recent = charged(await take(id, 1, now, key('k-5')));
      await db
        .update(creditLedger)
        .set({ createdAt: new Date(now.getTime() - 25 * 3_600_000).toISOString() })
        .where(eq(creditLedger.id, old.id));
      expect(await releaseOldKeys(db, now)).toBe(1);
      const rows = await db
        .select({ id: creditLedger.id, requestKey: creditLedger.requestKey, requestHash: creditLedger.requestHash, answer: creditLedger.answer })
        .from(creditLedger)
        .where(eq(creditLedger.userId, id));
      expect(rows.find((r) => r.id === old.id)).toMatchObject({ requestKey: null, requestHash: null, answer: null });
      expect(rows.find((r) => r.id === recent.id)).toMatchObject({ requestKey: 'k-5' });
    });
  });

  describe("Pro Max's rollover", () => {
    it("carries over each finished day's unused credits, also for days before the user's credits were first looked at", async () => {
      // On Pro Max from the start of 6 December; first seen at noon on the 9th.
      const id = await newUser('pro_max', startOf('2026-12-06'));
      await db.insert(aiUsage).values({ userId: id, day: '2026-12-07', credits: 100 });
      expect(await balanceOf(db, id, NOON)).toMatchObject({ day: '2026-12-09', used: 0, left: 500, rollover: 500 + 400 + 500 });
      expect((await ledgerOf(id)).map((r) => [r.kind, r.day, r.credits, r.status])).toEqual([
        ['rollover', '2026-12-06', 500, 'done'],
        ['rollover', '2026-12-07', 400, 'done'],
        ['rollover', '2026-12-08', 500, 'done'],
      ]);
      // Looked at again the same day: nothing more is carried over.
      expect((await balanceOf(db, id, NOON)).rollover).toBe(1400);
      expect(await ledgerOf(id)).toHaveLength(3);
    });

    it('carries over no more than 5,000', async () => {
      const id = await newUser('pro_max', startOf('2026-11-20')); // 19 finished days: 9,500 unused
      expect((await balanceOf(db, id, NOON)).rollover).toBe(5000);
      expect((await ledgerOf(id)).reduce((sum, r) => sum + r.credits, 0)).toBe(5000);
    });

    it("spends today's credits first, then those carried over, and gives each back where it came from", async () => {
      const id = await newUser('pro_max', startOf('2026-12-07')); // 2 finished days: 1,000 carried over
      const big = await take(id, 600);
      expect(big).toMatchObject({ kind: 'charged', charge: { credits: 600, fromRollover: 100 }, balance: { used: 500, left: 0, rollover: 900 } });
      expect(await take(id, 901)).toMatchObject({ kind: 'short', balance: { left: 0, rollover: 900 } });
      expect((await take(id, 900)).kind).toBe('charged');
      expect(await balanceOf(db, id, NOON)).toMatchObject({ used: 500, left: 0, rollover: 0 });

      await refund(db, charged(big), NOON);
      expect(await balanceOf(db, id, NOON)).toMatchObject({ used: 0, left: 500, rollover: 100 });
    });

    it('keeps credits carried over, unspendable, on a plan without rollover, and gives them back on Pro Max', async () => {
      // Pro Max 6–8 December, then Pro; Pro Max again from the 11th.
      const id = await newUser('pro_max', startOf('2026-12-06'), startOf('2026-12-09'));
      await addSubscription(db, { userId: id, plan: 'pro', source: 'grant', startsAt: startOf('2026-12-09'), endsAt: null });
      expect(await balanceOf(db, id, NOON)).toMatchObject({ plan: { id: 'pro' }, left: 100, rollover: null });
      expect((await take(id, 101)).kind).toBe('short');
      expect((await take(id, 100)).kind).toBe('charged');
      expect(await storedRollover(id)).toBe(1500);

      await addSubscription(db, { userId: id, plan: 'pro_max', source: 'grant', startsAt: startOf('2026-12-11'), endsAt: null });
      const later = new Date(NOON.getTime() + 2 * 86_400_000); // noon on the 11th
      // The days on Pro added nothing.
      expect(await balanceOf(db, id, later)).toMatchObject({ plan: { id: 'pro_max' }, day: '2026-12-11', left: 500, rollover: 1500 });
    });

    it("carries over a day's credits given back after that day was carried over", async () => {
      const id = await newUser('pro_max', startOf('2026-12-08'));
      const lateEvening = new Date('2026-12-08T18:29:00Z'); // 23:59 IST, 8 December
      const afterMidnight = new Date('2026-12-08T18:31:00Z');
      const running = charged(await take(id, 300, lateEvening));
      // Midnight: the 8th's 200 unused are carried over while the request still holds 300.
      expect((await balanceOf(db, id, afterMidnight)).rollover).toBe(200);
      await refund(db, running, afterMidnight);
      expect(await balanceOf(db, id, afterMidnight)).toMatchObject({ day: '2026-12-09', left: 500, rollover: 500 });
      expect(await usageOn(id, '2026-12-08')).toMatchObject({ credits: 0 });
    });

    it('carries nothing over on Free', async () => {
      const id = await newUser();
      await balanceOf(db, id, NOON);
      expect(await balanceOf(db, id, new Date(NOON.getTime() + 3 * 86_400_000))).toMatchObject({ left: 3, rollover: null });
      expect(await storedRollover(id)).toBe(0);
    });
  });

  it("finds a user's plan on any day just as planOf does, revoked subscriptions left out", async () => {
    const id = await newUser('starter', startOf('2026-12-01'), startOf('2026-12-05'));
    await addSubscription(db, { userId: id, plan: 'plus', source: 'grant', startsAt: startOf('2026-12-04'), endsAt: null });
    const revoked = await addSubscription(db, { userId: id, plan: 'pro_max', source: 'grant', startsAt: startOf('2026-12-02'), endsAt: null });
    await db.update(subscriptions).set({ revokedAt: new Date().toISOString() }).where(eq(subscriptions.id, revoked.id));
    const history = await subscriptionHistory(db, id);
    for (const day of ['2026-11-30', '2026-12-01', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-09']) {
      for (const at of [startOf(day), lastMomentOf(day)]) {
        expect(planAt(history, at)?.id ?? 'free').toBe((await planOf(db, id, at)).plan.id);
      }
    }
    expect(planAt(history, lastMomentOf('2026-12-03'))?.id).toBe('starter');
    expect(planAt(history, lastMomentOf('2026-12-04'))?.id).toBe('plus');
    expect(planAt(history, lastMomentOf('2026-11-30'))).toBeNull();
  });
});

describe('measuring requests (npm run ai:caps)', () => {
  let database: Database;
  const since = () => new Date(Date.now() - 60_000);
  beforeEach(async () => {
    database = await openDatabase('memory://');
    await database.db.insert(user).values({ id: 'caps-user', name: 'caps', email: 'caps@example.com' });
  });
  afterEach(() => database.close());

  const log = (action: string, model: string, inputTokens: number, outputTokens: number, cost: number | null, status: 'ok' | 'error' | 'cached' = 'ok') =>
    logRequest(database.db, { userId: 'caps-user', action, model, status, usage: { inputTokens, outputTokens, cost }, durationMs: 1 });

  it('gives the 50th and 99th percentile and the most output per action and model, answered requests only', async () => {
    for (let i = 1; i <= 100; i++) await log('key_points', 'anthropic/claude-haiku-5.5', 10, i * 10, null);
    await log('key_points', 'anthropic/claude-haiku-5.5', 10, 99_999, null, 'error');
    await log('make_note', 'anthropic/claude-sonnet-5.5', 10, 4000, null);
    expect(await outputTokensByAction(database.db, since())).toEqual([
      { action: 'key_points', model: 'anthropic/claude-haiku-5.5', requests: 100, p50: 505, p99: 991, max: 1000, cutOff: 0 },
      { action: 'make_note', model: 'anthropic/claude-sonnet-5.5', requests: 1, p50: 4000, p99: 4000, max: 4000, cutOff: 0 },
    ]);
  });

  it('counts answers cut off at their length limit apart from the percentiles, older rows without tokens too', async () => {
    const cut = (action: string, model: string, outputTokens: number) =>
      logRequest(database.db, {
        userId: 'caps-user',
        action,
        model,
        status: 'error',
        usage: { inputTokens: 10, outputTokens, cost: null },
        durationMs: 1,
        error: CUT_OFF_MESSAGE,
      });
    for (let i = 1; i <= 98; i++) await log('key_points', 'haiku', 10, i * 10, null);
    await cut('key_points', 'haiku', 4000);
    await cut('key_points', 'haiku', 0); // logged before migration 0019: no tokens
    // Other failures aren't cut-offs.
    await logRequest(database.db, { userId: 'caps-user', action: 'key_points', model: 'haiku', status: 'error', durationMs: 1, error: 'The AI is busy right now. Try again in a minute.' });
    // Cut off every time: still listed, with no percentiles.
    await cut('make_note', 'sonnet', 8000);

    const rows = await outputTokensByAction(database.db, since());
    expect(rows).toEqual([
      { action: 'key_points', model: 'haiku', requests: 98, p50: 495, p99: 971, max: 980, cutOff: 2 },
      { action: 'make_note', model: 'sonnet', requests: 0, p50: null, p99: null, max: null, cutOff: 1 },
    ]);
    expect(rows.map((r) => cutOffShare(r))).toEqual([0.02, 1]);
    expect(cutOffShare({ requests: 99, cutOff: 1 })).toBe(0.01);
    expect(cutOffShare({ requests: 0, cutOff: 0 })).toBe(0);
  });

  it('gives what each action really cost per model, the reported cost else the tokens at the price, and suggests a price in credits', async () => {
    // Key points on Haiku, costs reported: nine at $0.0002, one long one ($0.0011, 25,000 tokens in: 2 blocks), and a failed one.
    for (let i = 0; i < 9; i++) await log('key_points', 'anthropic/claude-haiku-5.5', 1000, 300, 0.0002);
    await log('key_points', 'anthropic/claude-haiku-5.5', 25_000, 300, 0.0011);
    await log('key_points', 'anthropic/claude-haiku-5.5', 1000, 300, 0.0003, 'error');
    await log('key_points', 'anthropic/claude-haiku-5.5', 0, 0, null, 'cached');
    // Notes on Sonnet, no cost reported: at $2 / $10 a million, 22,000 micro-dollars each, and one with 100,000 tokens in (5 blocks).
    for (let i = 0; i < 3; i++) await log('make_note', 'anthropic/claude-sonnet-5.5', 1000, 2000, null);
    await log('make_note', 'anthropic/claude-sonnet-5.5', 100_000, 2000, null);
    // A long chat on Haiku, no cost reported: past 100,000 tokens in, at $0.50 / $2.50 a million.
    await log('chat', 'anthropic/claude-haiku-5.5', 120_000, 1000, null);
    // A model without a price: at the dearest one.
    await log('flashcards', 'my-model', 300, 100, null);
    // Quizzes on Sonnet that all failed (cut off, say): listed last, with nothing answered to measure.
    await log('quiz', 'anthropic/claude-sonnet-5.5', 1000, 8000, 0.002, 'error');
    await log('quiz', 'anthropic/claude-sonnet-5.5', 1000, 8000, 0.002, 'error');
    // Older than asked for: left out.
    await database.db.insert(aiRequests).values({
      userId: 'caps-user',
      action: 'flashcards',
      model: 'my-model',
      status: 'ok',
      cost: 1,
      createdAt: new Date(Date.now() - 3_600_000).toISOString(),
    });

    const costs = await costByAction(database.db, since(), BUILT_IN_PRICES, INPUT_BLOCK_TOKENS);
    expect(costs).toEqual([
      { action: 'make_note', model: 'anthropic/claude-sonnet-5.5', requests: 4, reported: 0, mean: 71_500, p90: 160_600, max: 220_000, inputP99: 97_030, long: 1, blocks: 8, total: 286_000, failed: 0 },
      { action: 'chat', model: 'anthropic/claude-haiku-5.5', requests: 1, reported: 0, mean: 62_500, p90: 62_500, max: 62_500, inputP99: 120_000, long: 1, blocks: 6, total: 62_500, failed: 0 },
      { action: 'key_points', model: 'anthropic/claude-haiku-5.5', requests: 10, reported: 10, mean: 290, p90: 290, max: 1100, inputP99: 22_840, long: 1, blocks: 11, total: 2900, failed: 300 },
      { action: 'flashcards', model: 'my-model', requests: 1, reported: 0, mean: 1600, p90: 1600, max: 1600, inputP99: 300, long: 0, blocks: 1, total: 1600, failed: 0 },
      { action: 'quiz', model: 'anthropic/claude-sonnet-5.5', requests: 0, reported: 0, mean: null, p90: null, max: null, inputP99: null, long: 0, blocks: 0, total: 0, failed: 4000 },
    ]);
    // $0.0003 a credit, over the blocks charged, failed requests included; at least 1.
    expect(CREDIT_MICRO_USD).toBe(300);
    // No price for one with nothing answered (npm run ai:caps lists it apart).
    expect(costs.filter((c) => c.requests > 0).map((c) => [c.action, suggestedCredits(c)])).toEqual([
      ['make_note', 120], // 286,000 / (300 × 8) = 119.2
      ['chat', 35], // 62,500 / (300 × 6) = 34.7
      ['key_points', 1], // (2,900 + 300) / (300 × 11) = 0.97
      ['flashcards', 6], // 1,600 / 300 = 5.3
    ]);
    expect(suggestedCredits({ total: 600, failed: 0, blocks: 2 })).toBe(1);
    expect(suggestedCredits({ total: 600, failed: 300, blocks: 2 })).toBe(2); // failed ones are paid for too
    expect(suggestedCredits({ total: 0, failed: 0, blocks: 0 })).toBe(1);

    // With no prices at all, every unreported cost is at the dearest price.
    const chat = (await costByAction(database.db, since(), {}, INPUT_BLOCK_TOKENS)).find((c) => c.action === 'chat');
    expect(chat?.total).toBe(2 * 120_000 + 10 * 1000);
  });
});

