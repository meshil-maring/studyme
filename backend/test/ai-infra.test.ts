import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Action } from '../src/ai/actions.ts';
import { ACTIONS } from '../src/ai/registry.ts';
import { visionCheck } from '../src/account/moderation.ts';
import { cachedAnswer, keepAnswer, removeOldAnswers, spendByUser, spentSince } from '../src/ai/log.ts';
import { AiError, paidFailures, withRetry, type ModelAnswer, type ModelRequest } from '../src/ai/model.ts';
import { createThrottle } from '../src/ai/throttle.ts';
import { aiCache, aiRequests, creditLedger } from '../src/db/schema.ts';
import { readEnv } from '../src/env.ts';
import { createTestServer } from './helpers.ts';

// The shared AI plumbing: provider retries, the request log (tokens, cost), the answer cache,
// the per-minute throttle and provider settings.

/** What the fake model answers next (or throws), and what it was asked. */
let next: Array<ModelAnswer | Error> = [];
const asked: ModelRequest[] = [];

// A cacheable action only these tests use.
const echo: Action<{ text: string }> = {
  tier: 'fast',
  cache: true,
  input: z.object({ text: z.string().min(1) }),
  maxTokens: () => 100,
  messages: ({ text }) => [{ role: 'user', content: text }],
  parse: (answer) => ({ echoed: answer }),
};
(ACTIONS as Record<string, Action<unknown>>).test_echo = echo as Action<unknown>;

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer(
    { OPENROUTER_API_KEY: 'test-key', AI_PER_MINUTE: '6', AI_FAST_MODEL: 'fast-model' },
    {
      aiModel: async (request) => {
        asked.push(request);
        const answer = next.shift() ?? { text: 'default answer' };
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
  );
});
afterAll(async () => {
  delete (ACTIONS as Record<string, unknown>).test_echo;
  await server.close();
});

const post = (cookie: string, action: string, body: unknown, query = '') =>
  server.request(`/api/ai/${action}${query}`, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });

const logOf = (userId: string) => server.db.select().from(aiRequests).where(eq(aiRequests.userId, userId)).orderBy(aiRequests.id);
/** The status of each of a user's AI credit charges, oldest first. */
const ledgerOf = async (userId: string) =>
  (await server.db.select({ status: creditLedger.status }).from(creditLedger).where(eq(creditLedger.userId, userId)).orderBy(creditLedger.id)).map(
    (r) => r.status,
  );

describe('request log', () => {
  it('records the model, tokens and cost of each request, but not the text', async () => {
    const { cookie, user } = await server.signUp('log-ok@example.com');
    next = [{ text: '- point', model: 'anthropic/claude-haiku-5.5', usage: { inputTokens: 120, outputTokens: 30, cost: 0.0012 } }];
    expect((await post(cookie, 'key_points', { title: 'T', body: 'Some secret study text.' })).status).toBe(200);
    const [row] = await logOf(user.id);
    expect(row).toMatchObject({
      action: 'key_points',
      model: 'anthropic/claude-haiku-5.5',
      status: 'ok',
      inputTokens: 120,
      outputTokens: 30,
      cost: 0.0012,
      error: null,
      // Every plan is priced in rupees; where the student is isn't known until billing exists.
      currency: 'INR',
      country: null,
    });
    expect(JSON.stringify(row)).not.toContain('secret');
  });

  it('records a failure with the message shown, and gives its AI credits back', async () => {
    const { cookie, user } = await server.signUp('log-fail@example.com');
    next = [new AiError('The AI is busy right now. Try again in a minute.', 429, true)];
    const res = await post(cookie, 'key_points', { title: 'T', body: 'Text.' });
    expect(res.status).toBe(429);
    expect(await logOf(user.id)).toMatchObject([{ status: 'error', error: expect.stringMatching(/busy/) }]);
    expect(await ledgerOf(user.id)).toEqual(['refunded']);
  });

  it('logs the tokens of an answer that came back but could not be used', async () => {
    const { cookie, user } = await server.signUp('log-unusable@example.com');
    next = [{ text: 'not json at all', usage: { inputTokens: 50, outputTokens: 10, cost: 0.0001 } }];
    const res = await post(cookie, 'flashcards', { title: 'T', body: 'Text.', count: 3 });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await logOf(user.id)).toMatchObject([{ status: 'error', inputTokens: 50, outputTokens: 10, cost: 0.0001 }]);
  });

  /** What a cut-off answer cost us: the provider charges for it, though it can't be shown. */
  const CUT_OFF = { usage: { inputTokens: 80, outputTokens: 100, cost: 0.002 }, model: 'anthropic/claude-haiku-5.5' };
  const cutOff = () => new AiError("The AI's answer was cut off before the end. Try again, or ask for something shorter.", 502, false, CUT_OFF);

  it('logs what a cut-off answer cost, so the AI ceiling counts it, and gives its AI credits back', async () => {
    const { cookie, user } = await server.signUp('log-cut-off@example.com');
    const before = await spentSince(server.db, new Date(0), {});
    next = [cutOff()];
    const res = await post(cookie, 'key_points', { title: 'T', body: 'Text.' });
    expect(res.status).toBe(502);
    expect(await logOf(user.id)).toMatchObject([
      { status: 'error', model: 'anthropic/claude-haiku-5.5', inputTokens: 80, outputTokens: 100, cost: 0.002, error: expect.stringMatching(/cut off/), currency: 'INR' },
    ]);
    // $0.002 = 2,000 micro-dollars more of this month's AI spend.
    expect((await spentSince(server.db, new Date(0), {})) - before).toBe(2000);
    expect(await ledgerOf(user.id)).toEqual(['refunded']);
  });

  it('logs a try that was paid for but empty, before the retry that answered, and charges once', async () => {
    const { cookie, user } = await server.signUp('log-retried@example.com');
    const empty = { usage: { inputTokens: 40, outputTokens: 0, cost: 0.0004 }, error: 'The AI gave an empty answer. Try again.' };
    next = [{ text: '- point', usage: { inputTokens: 40, outputTokens: 12, cost: 0.0005 }, earlier: [empty] }];
    expect((await post(cookie, 'key_points', { title: 'T', body: 'Text.' })).status).toBe(200);
    expect(await logOf(user.id)).toMatchObject([
      { status: 'error', model: 'fast-model', inputTokens: 40, outputTokens: 0, cost: 0.0004, durationMs: 0, error: empty.error, currency: 'INR' },
      { status: 'ok', model: 'fast-model', inputTokens: 40, outputTokens: 12, cost: 0.0005, error: null, currency: 'INR' },
    ]);
    expect(await ledgerOf(user.id)).toEqual(['charged']);
  });

  it('logs every paid try of a request that failed in the end', async () => {
    const { cookie, user } = await server.signUp('log-all-failed@example.com');
    const failed = cutOff();
    failed.earlier = [{ usage: { inputTokens: 40, outputTokens: 0, cost: 0.0004 }, error: 'The AI gave an empty answer. Try again.' }];
    next = [failed];
    expect((await post(cookie, 'key_points', { title: 'T', body: 'Text.' })).status).toBe(502);
    expect(await logOf(user.id)).toMatchObject([
      // A try whose model the provider didn't name is logged under the request's.
      { status: 'error', model: 'anthropic/claude-haiku-5.5', inputTokens: 40, cost: 0.0004, error: expect.stringMatching(/empty/) },
      { status: 'error', model: 'anthropic/claude-haiku-5.5', inputTokens: 80, cost: 0.002, error: expect.stringMatching(/cut off/) },
    ]);
    expect(await ledgerOf(user.id)).toEqual(['refunded']);
  });

  it('logs what a profile-photo check that came back cut off cost', async () => {
    const { user } = await server.signUp('log-avatar@example.com');
    const check = visionCheck(
      async () => {
        throw cutOff();
      },
      'vision-model',
      server.db,
    );
    await expect(check(new Uint8Array([1, 2, 3]), user.id)).rejects.toThrow(/cut off/);
    expect(await logOf(user.id)).toMatchObject([
      { action: 'avatar-moderation', status: 'error', model: 'anthropic/claude-haiku-5.5', inputTokens: 80, outputTokens: 100, cost: 0.002 },
    ]);
  });

  it('adds up spend per user, most expensive first', async () => {
    const a = await server.signUp('spend-a@example.com');
    const b = await server.signUp('spend-b@example.com');
    next = [
      { text: '- a', usage: { inputTokens: 10, outputTokens: 5, cost: 0.01 } },
      { text: '- a', usage: { inputTokens: 10, outputTokens: 5, cost: 0.02 } },
      { text: '- b', usage: { inputTokens: 1, outputTokens: 1, cost: null } },
    ];
    await post(a.cookie, 'key_points', { title: 'A', body: 'One.' });
    await post(a.cookie, 'key_points', { title: 'A', body: 'Two.' });
    await post(b.cookie, 'key_points', { title: 'B', body: 'Three.' });
    const spend = (await spendByUser(server.db, new Date(Date.now() - 60_000))).filter((r) => r.email?.startsWith('spend-'));
    expect(spend).toEqual([
      { userId: a.user.id, email: 'spend-a@example.com', requests: 2, cached: 0, failed: 0, inputTokens: 20, outputTokens: 10, cost: 0.03 },
      { userId: b.user.id, email: 'spend-b@example.com', requests: 1, cached: 0, failed: 0, inputTokens: 1, outputTokens: 1, cost: 0 },
    ]);
  });
});

describe('answer cache', () => {
  it('answers the same request again from the cache, without using AI credits', async () => {
    const { cookie, user } = await server.signUp('cache-hit@example.com');
    next = [{ text: 'first', usage: { inputTokens: 10, outputTokens: 5, cost: 0.0003 } }];
    const first = await post(cookie, 'test_echo', { text: 'hello' });
    expect(await first.json()).toMatchObject({ echoed: 'first' });

    const before = asked.length;
    const again = await post(cookie, 'test_echo', { text: 'hello' });
    expect(await again.json()).toMatchObject({ echoed: 'first', cached: true, usage: { cost: 0 } });
    expect(asked.length).toBe(before);
    expect((await logOf(user.id)).map((r) => r.status)).toEqual(['ok', 'cached']);
    // Only the first was charged.
    expect(await ledgerOf(user.id)).toEqual(['charged']);
  });

  it('asks the AI again for ?fresh=1 or a different request, and keeps the newest', async () => {
    const { cookie } = await server.signUp('cache-fresh@example.com');
    next = [{ text: 'one' }, { text: 'two' }, { text: 'other' }];
    await post(cookie, 'test_echo', { text: 'hello' });
    expect(await (await post(cookie, 'test_echo', { text: 'hello' }, '?fresh=1')).json()).toMatchObject({ echoed: 'two' });
    expect(await (await post(cookie, 'test_echo', { text: 'different' })).json()).toMatchObject({ echoed: 'other' });
    expect(await (await post(cookie, 'test_echo', { text: 'hello' })).json()).toMatchObject({ echoed: 'two', cached: true });
  });

  it("never gives one user another user's kept answer", async () => {
    const a = await server.signUp('cache-a@example.com');
    const b = await server.signUp('cache-b@example.com');
    next = [{ text: "a's answer" }, { text: "b's answer" }];
    await post(a.cookie, 'test_echo', { text: 'same words' });
    expect(await (await post(b.cookie, 'test_echo', { text: 'same words' })).json()).toMatchObject({ echoed: "b's answer" });
  });

  it("doesn't keep failed answers, nor answers of actions that don't allow it", async () => {
    const { cookie, user } = await server.signUp('cache-none@example.com');
    next = [new AiError('Oops', 502), { text: '- kept?' }];
    await post(cookie, 'test_echo', { text: 'x' });
    await post(cookie, 'key_points', { title: 'T', body: 'Body.' });
    expect(await server.db.select().from(aiCache).where(eq(aiCache.userId, user.id))).toEqual([]);
  });

  it('forgets answers older than the cache time', async () => {
    const { user } = await server.signUp('cache-old@example.com');
    await keepAnswer(server.db, user.id, 'k', 'old');
    const later = new Date(Date.now() + 25 * 3_600_000);
    expect(await cachedAnswer(server.db, user.id, 'k', 24, later)).toBeNull();
    expect(await cachedAnswer(server.db, user.id, 'k', 24)).toBe('old');
    expect(await removeOldAnswers(server.db, 24, later)).toBeGreaterThanOrEqual(1);
    expect(await cachedAnswer(server.db, user.id, 'k', 24)).toBeNull();
  });
});

describe('per-minute throttle', () => {
  it('stops a burst of requests with a wait time, then lets them through again', () => {
    const throttle = createThrottle(2);
    expect(throttle.take('u', 0)).toBe(true);
    expect(throttle.take('u', 1000)).toBe(true);
    expect(throttle.take('u', 2000)).toBe(false);
    expect(throttle.waitSeconds('u', 2000)).toBe(58);
    expect(throttle.take('other', 2000)).toBe(true);
    expect(throttle.take('u', 60_001)).toBe(true);
  });

  it('answers 429 with Retry-After once a user is over AI_PER_MINUTE', async () => {
    const { cookie } = await server.signUp('throttle@example.com');
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await post(cookie, 'key_points', { title: 'T', body: `Body ${i}.` })).status);
    expect(codes.slice(0, 6).every((code) => code === 200)).toBe(true);
    const res = await post(cookie, 'key_points', { title: 'T', body: 'Body.' });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(((await res.json()) as { error: string }).error).toMatch(/Try again in \d+ seconds/);
  });
});

describe('withRetry', () => {
  const busy = () => new AiError('busy', 429, true);

  it('asks once more after a retryable failure', async () => {
    let calls = 0;
    const model = withRetry(
      async () => {
        calls++;
        if (calls === 1) throw busy();
        return 'ok';
      },
      { delayMs: 1 },
    );
    expect(await model({ model: 'm', messages: [], maxTokens: 1 })).toBe('ok');
    expect(calls).toBe(2);
  });

  it('gives up after the retries, and never retries other failures', async () => {
    let calls = 0;
    const alwaysBusy = withRetry(async () => {
      calls++;
      throw busy();
    }, { delayMs: 1 });
    await expect(alwaysBusy({ model: 'm', messages: [], maxTokens: 1 })).rejects.toThrow('busy');
    expect(calls).toBe(2);

    calls = 0;
    const cutOff = withRetry(async () => {
      calls++;
      throw new AiError('cut off', 502);
    }, { delayMs: 1 });
    await expect(cutOff({ model: 'm', messages: [], maxTokens: 1 })).rejects.toThrow('cut off');
    expect(calls).toBe(1);
  });

  const request = { model: 'm', messages: [], maxTokens: 1 };
  const EMPTY = { usage: { inputTokens: 40, outputTokens: 2, cost: 0.0004 }, model: 'm-1' };

  it('passes a try the provider charged for on to the answer, to be logged', async () => {
    let calls = 0;
    const model = withRetry(
      async () => {
        calls++;
        if (calls === 1) throw new AiError('empty', 502, true, EMPTY);
        return 'ok';
      },
      { delayMs: 1 },
    );
    expect(await model(request)).toEqual({ text: 'ok', earlier: [{ ...EMPTY, error: 'empty' }] });
  });

  it('keeps the paid tries on the error it gives up with', async () => {
    let calls = 0;
    const cut = { usage: { inputTokens: 40, outputTokens: 100, cost: 0.002 } };
    const model = withRetry(
      async () => {
        calls++;
        if (calls === 1) throw new AiError('empty', 502, true, EMPTY);
        throw new AiError('cut off', 502, false, cut);
      },
      { delayMs: 1 },
    );
    const error = (await model(request).catch((e: unknown) => e)) as AiError;
    expect(error.message).toBe('cut off');
    expect(error.earlier).toEqual([{ ...EMPTY, error: 'empty' }]);
    expect(paidFailures(error)).toEqual([
      { ...EMPTY, error: 'empty' },
      { ...cut, error: 'cut off' },
    ]);
  });
});

describe('provider settings', () => {
  it('defaults to OpenRouter and keeps the old OPENROUTER_ names working', () => {
    expect(readEnv({ NODE_ENV: 'test', OPENROUTER_API_KEY: 'or-key' }).ai).toMatchObject({
      provider: 'openrouter',
      apiKey: 'or-key',
      baseURL: 'https://openrouter.ai/api/v1',
      perMinute: 10,
      cacheHours: 24,
    });
  });

  it('can use another OpenAI-compatible provider', () => {
    expect(
      readEnv({ NODE_ENV: 'test', AI_PROVIDER: 'openai', AI_API_KEY: 'sk', AI_BASE_URL: 'http://localhost:11434/v1/', AI_MODEL: 'llama3' }).ai,
    ).toMatchObject({ provider: 'openai', apiKey: 'sk', baseURL: 'http://localhost:11434/v1', model: 'llama3' });
  });

  it('refuses an unknown provider', () => {
    expect(() => readEnv({ NODE_ENV: 'test', AI_PROVIDER: 'skynet' })).toThrow(/AI_PROVIDER/);
  });
});
