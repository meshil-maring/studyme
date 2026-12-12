import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { checkRequest, createModerator, visionCheck } from '../src/account/moderation.ts';
import {
  classify,
  createSender,
  DEFAULT_MODEL,
  drawnImages,
  MAX_REQUESTS,
  probeArgs,
  probeBody,
  runProbe,
  summarize,
  type Reply,
  type Variant,
} from '../src/account/moderation-probe.ts';
import { chatCompletionsModel, requestBody } from '../src/ai/model.ts';
import { openDatabase, type Database } from '../src/db/client.ts';
import { configWarnings, readEnv } from '../src/env.ts';
import { runNode } from './helpers.ts';

// npm run moderation:probe sends the server's profile-photo check to a free model as it is and with one
// change at a time. No test here reaches an AI provider: the model is faked.

const ZEROS = '{"sexual":0,"sexual_minors":0,"violence_graphic":0,"self_harm":0,"hate_symbols":0,"harassment_threats":0,"illegal_abuse":0,"other_prohibited":0}';
const answer = (content: string, finish = 'stop'): Reply => ({
  status: 200,
  body: { choices: [{ message: { content }, finish_reason: finish }], usage: { completion_tokens: 400, completion_tokens_details: { reasoning_tokens: 340 }, cost: 0 } },
});
const cutOff: Reply = { status: 200, body: { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: { completion_tokens: 4000, cost: 0 } } };
const refused: Reply = { status: 400, body: { error: { message: 'Reasoning is mandatory for this endpoint and cannot be disabled.' } } };

let images: { name: string; bytes: Buffer }[];
let database: Database;
beforeAll(async () => {
  images = await drawnImages();
  database = await openDatabase('memory://');
  await database.db.execute(sql`
    insert into "user" (id, name, email, email_verified, created_at, updated_at)
    values ('student', 'Student', 'student@example.com', true, now(), now())`);
});
afterAll(() => database.close());
afterEach(() => vi.unstubAllGlobals());

describe('npm run moderation:probe', () => {
  it("sends, as 'today', exactly the server's photo check, and each variant changes only its one setting", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ model: DEFAULT_MODEL, ...answer(ZEROS).body });
    });
    const ai = readEnv({ OPENROUTER_API_KEY: 'test-key' }).ai;
    const check = visionCheck(chatCompletionsModel(ai, 'http://localhost:4000'), DEFAULT_MODEL, database.db);
    const photo = images[0]!.bytes;
    await check(photo, 'student');

    expect(sent).toHaveLength(1);
    const server = sent[0]!;
    expect(probeBody('today', DEFAULT_MODEL, photo)).toEqual(server);
    expect(server).toMatchObject({ max_tokens: 4000, response_format: { type: 'json_object' } });
    expect(probeBody('effort-none', DEFAULT_MODEL, photo)).toEqual({ ...server, reasoning: { effort: 'none' } });
    expect(probeBody('effort-low', DEFAULT_MODEL, photo)).toEqual({ ...server, reasoning: { effort: 'low' } });
    expect(probeBody('limit-12000', DEFAULT_MODEL, photo)).toEqual({ ...server, max_tokens: 12000 });
  });

  it('draws ten different harmless pictures, made like profile photos (512 px WebP)', async () => {
    expect(images).toHaveLength(10);
    const hashes = new Set(images.map((i) => createHash('sha256').update(i.bytes).digest('hex')));
    expect(hashes.size).toBe(10);
    for (const image of images) {
      expect(await sharp(image.bytes).metadata()).toMatchObject({ format: 'webp', width: 512, height: 512 });
    }
  });

  it('only sends to free models, and only with --yes', () => {
    expect(probeArgs([])).toEqual({ model: DEFAULT_MODEL, variants: ['today', 'effort-none', 'effort-low'], imagesFolder: null, send: false });
    expect(probeArgs(['--yes', '--variants', 'today,limit-12000', '--images', 'pics'])).toEqual({
      model: DEFAULT_MODEL,
      variants: ['today', 'limit-12000'],
      imagesFolder: 'pics',
      send: true,
    });
    expect(() => probeArgs(['--model', 'nvidia/nemotron-3.5-super-vl'])).toThrow(/isn't a free model/);
    expect(() => probeArgs(['--model', 'anthropic/claude-sonnet-5.5', '--yes'])).toThrow(/isn't a free model/);
    expect(() => probeArgs(['--variants', 'today,effort-max'])).toThrow(/Unknown variant effort-max/);
    expect(() => probeArgs(['--send'])).toThrow(/Unknown option/);
    expect(() => probeArgs(['--model'])).toThrow(/needs a value/);
  });

  it('reads each answer as the server would', () => {
    expect(classify(answer(ZEROS))).toMatchObject({ outcome: 'answered', highestScore: 0, outputTokens: 400, reasoningTokens: 340, cost: 0 });
    expect(classify(answer(ZEROS.replace('"self_harm":0', '"self_harm":0.7')))).toMatchObject({ outcome: 'answered', highestScore: 0.7 });
    expect(classify(cutOff)).toMatchObject({ outcome: 'cut_off', outputTokens: 4000 });
    expect(classify(answer('I cannot help with that.'))).toMatchObject({ outcome: 'unreadable', message: 'I cannot help with that.' });
    expect(classify(answer('  '))).toMatchObject({ outcome: 'empty' });
    expect(classify(refused)).toMatchObject({ outcome: 'refused', message: 'Reasoning is mandatory for this endpoint and cannot be disabled.' });
    expect(classify({ status: 429, body: { error: { message: 'Rate limit exceeded: free-models-per-day' } } })).toMatchObject({ outcome: 'busy' });
    expect(classify({ status: 502, body: null })).toMatchObject({ outcome: 'failed' });
    expect(classify({ status: 200, body: { error: { message: 'Provider returned error' } } })).toMatchObject({ outcome: 'failed' });
  });

  it('sends each picture with every variant, at most 30 requests, and stops sending a variant the model refuses', async () => {
    const replies: Record<Variant, Reply> = { today: cutOff, 'effort-none': refused, 'effort-low': answer(ZEROS), 'limit-12000': answer(ZEROS) };
    const sent: string[] = [];
    const send = async (body: Record<string, unknown>) => {
      const variant: Variant = 'reasoning' in body ? (body.reasoning as { effort: string }).effort === 'none' ? 'effort-none' : 'effort-low' : body.max_tokens === 12000 ? 'limit-12000' : 'today';
      sent.push(variant);
      return replies[variant];
    };
    const { results, stopped } = await runProbe({ send, model: DEFAULT_MODEL, variants: ['today', 'effort-none', 'effort-low'], images, gapMs: 0 });
    expect(stopped).toBeNull();
    expect(sent.filter((v) => v === 'today')).toHaveLength(10);
    expect(sent.filter((v) => v === 'effort-none')).toHaveLength(1);
    expect(sent.filter((v) => v === 'effort-low')).toHaveLength(10);
    const summary = summarize(results, ['today', 'effort-none', 'effort-low']);
    expect(summary.map(({ variant, sent: n, answered, cutOff: cut, refused: no }) => ({ variant, n, answered, cut, no }))).toEqual([
      { variant: 'today', n: 10, answered: 0, cut: 10, no: 0 },
      { variant: 'effort-none', n: 1, answered: 0, cut: 0, no: 1 },
      { variant: 'effort-low', n: 10, answered: 10, cut: 0, no: 0 },
    ]);
    expect(summary[2]).toMatchObject({ medianTokens: 400, mostTokens: 400, highestScore: 0, cost: 0 });

    const four = await runProbe({ send, model: DEFAULT_MODEL, variants: ['today', 'effort-none', 'effort-low', 'limit-12000'], images, gapMs: 0 });
    expect(new Set(four.results.map((r) => r.image)).size).toBe(7);
    expect(Math.floor(MAX_REQUESTS / 4) * 4).toBe(28);
  });

  it('stops after the picture where the service says busy (429) or refuses the key', async () => {
    for (const reply of [{ status: 429, body: { error: { message: 'free-models-per-day' } } }, { status: 401, body: { error: { message: 'No auth credentials found' } } }]) {
      let calls = 0;
      const send = async () => (++calls === 4 ? reply : answer(ZEROS));
      const { results, stopped } = await runProbe({ send, model: DEFAULT_MODEL, variants: ['today', 'effort-none', 'effort-low'], images, gapMs: 0 });
      expect(results).toHaveLength(6);
      expect(stopped).toContain(String(reply.status));
    }
  });

  it("says what the provider answered, and why the connection failed", async () => {
    const overloaded: Reply = {
      status: 503,
      body: { error: { code: 503, message: 'Provider returned error', metadata: { error_type: 'provider_overloaded', provider_name: 'Nvidia', raw: { error: 'busy,\n try later' } } } },
      retryAfter: '30',
    };
    expect(classify(overloaded)).toMatchObject({
      outcome: 'failed',
      message: 'Provider returned error (type: provider_overloaded; provider: Nvidia; provider said: {"error":"busy,\\n try later"}; retry after: 30 s)',
    });

    const reset = createSender({
      apiKey: 'k',
      baseURL: 'b',
      appURL: 'a',
      fetcher: (async () => Promise.reject(new TypeError('fetch failed', { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) }))) as typeof fetch,
    });
    expect(await reset({})).toEqual({ status: 0, body: { error: { message: 'could not reach the AI service (ECONNRESET)' } } });
    const busy = createSender({
      apiKey: 'k',
      baseURL: 'b',
      appURL: 'a',
      fetcher: (async () => Response.json(overloaded.body, { status: 503, headers: { 'Retry-After': '30' } })) as typeof fetch,
    });
    expect(await busy({})).toEqual({ status: 503, body: overloaded.body, retryAfter: '30' });
  });

  it('stops after three failures in a row, so an outage spends three requests, not thirty', async () => {
    const down: Reply = { status: 503, body: { error: { message: 'Provider returned error' } } };
    const allDown = await runProbe({ send: async () => down, model: DEFAULT_MODEL, variants: ['today', 'effort-none', 'effort-low'], images, gapMs: 0 });
    expect(allDown.results).toHaveLength(3);
    expect(allDown.stopped).toContain('3 requests in a row failed');

    // An answer in between starts the count again.
    const pattern = [down, down, answer(ZEROS), down, down, answer(ZEROS)];
    let call = 0;
    const flaky = await runProbe({ send: async () => pattern[call++ % pattern.length]!, model: DEFAULT_MODEL, variants: ['today', 'effort-low'], images: images.slice(0, 3), gapMs: 0 });
    expect(flaky.results).toHaveLength(6);
    expect(flaky.stopped).toBeNull();
  });

  it('starts requests at least the gap apart', async () => {
    const starts: number[] = [];
    const send = async () => {
      starts.push(Date.now());
      return answer(ZEROS);
    };
    await runProbe({ send, model: DEFAULT_MODEL, variants: ['today', 'effort-low'], images: images.slice(0, 3), gapMs: 40 });
    expect(starts).toHaveLength(6);
    // Each start is planned a gap after the one before; a timer that fires late delays one start but not the plan.
    for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[0]!).toBeGreaterThanOrEqual(i * 40 - 3);
  });

  it('sends with the key in the header only, and turns a failure or a timeout into a reply', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const ok = createSender({
      apiKey: 'sk-test',
      baseURL: 'https://openrouter.example/api/v1',
      appURL: 'http://localhost:4000',
      fetcher: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return Response.json(answer(ZEROS).body);
      }) as typeof fetch,
    });
    expect(await ok({ model: DEFAULT_MODEL })).toMatchObject({ status: 200 });
    expect(calls[0]!.url).toBe('https://openrouter.example/api/v1/chat/completions');
    expect(calls[0]!.init.headers).toMatchObject({ Authorization: 'Bearer sk-test', 'X-Title': 'StudyMeAI moderation probe' });
    expect(String(calls[0]!.init.body)).not.toContain('sk-test');

    const down = createSender({ apiKey: 'k', baseURL: 'b', appURL: 'a', fetcher: (async () => Promise.reject(new TypeError('fetch failed'))) as typeof fetch });
    expect(await down({})).toEqual({ status: 0, body: { error: { message: 'could not reach the AI service' } } });
    const slow = createSender({
      apiKey: 'k',
      baseURL: 'b',
      appURL: 'a',
      timeoutMs: 20,
      fetcher: ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as typeof fetch,
    });
    expect(await slow({})).toEqual({ status: 0, body: { error: { message: 'no answer in 0.02 s' } } });
  });

  it('MODERATION_REASONING_EFFORT: read in any case, and a warning, not a crash, for a value it is not', () => {
    const moderation = (source: NodeJS.ProcessEnv) => readEnv({ OPENROUTER_API_KEY: 'test-key', ...source }).account.moderation;
    expect(moderation({}).reasoningEffort).toBeNull();
    expect(moderation({ MODERATION_REASONING_EFFORT: 'low' }).reasoningEffort).toBe('low');
    expect(moderation({ MODERATION_REASONING_EFFORT: ' NONE ' }).reasoningEffort).toBe('none');

    const warningsFor = (source: NodeJS.ProcessEnv) => {
      const all = { OPENROUTER_API_KEY: 'test-key', ...source };
      return configWarnings(all, readEnv(all)).filter((w) => w.includes('MODERATION_REASONING_EFFORT'));
    };
    expect(warningsFor({})).toEqual([]);
    expect(warningsFor({ MODERATION_REASONING_EFFORT: 'minimal' })).toEqual([]);
    expect(warningsFor({ MODERATION_REASONING_EFFORT: 'off' })).toEqual([
      'MODERATION_REASONING_EFFORT "off" isn\'t one of none, minimal, low, medium, high, so profile-photo checks think as the model does by default.',
    ]);
    expect(warningsFor({ MODERATION_REASONING_EFFORT: 'none', AI_PROVIDER: 'openai', AI_BASE_URL: 'https://api.example.com/v1' })).toEqual([
      'MODERATION_REASONING_EFFORT only works through OpenRouter, and AI_PROVIDER is openai: profile-photo checks think as the model does by default.',
    ]);
  });

  it("with MODERATION_REASONING_EFFORT, the server's checks (both models) send exactly the probe's variant", async () => {
    const sent: Record<string, unknown>[] = [];
    const unsure = ZEROS.replace('"violence_graphic":0', '"violence_graphic":0.5');
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ model: DEFAULT_MODEL, ...answer(sent.length === 1 ? unsure : ZEROS).body });
    });
    const env = readEnv({ OPENROUTER_API_KEY: 'test-key', MODERATION_REASONING_EFFORT: 'none', MODERATION_MODEL: DEFAULT_MODEL, MODERATION_SECOND_MODEL: 'other/vision-model:free' });
    const moderator = createModerator(env.account.moderation, chatCompletionsModel(env.ai, 'http://localhost:4000'), database.db);
    const photo = images[1]!.bytes;
    // The first model is unsure (0.5 is over MODERATION_REVIEW_AT), so the second looks again.
    expect(await moderator.check(photo, 'student')).toMatchObject({ outcome: 'approved' });
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual(probeBody('effort-none', DEFAULT_MODEL, photo));
    expect(sent[1]).toEqual(probeBody('effort-none', 'other/vision-model:free', photo));
  });

  it('sends no reasoning setting to a provider other than OpenRouter', () => {
    const request = checkRequest(DEFAULT_MODEL, images[0]!.bytes, 'low');
    expect(requestBody(request, true)).toMatchObject({ reasoning: { effort: 'low' } });
    expect(requestBody(request, false)).not.toHaveProperty('reasoning');
    expect(requestBody(checkRequest(DEFAULT_MODEL, images[0]!.bytes), true)).not.toHaveProperty('reasoning');
  });

  it('without --yes, the script says what it would send, sends nothing and never prints the key', async () => {
    // AI_BASE_URL goes nowhere, so even a broken guard couldn't reach a provider.
    const env = { OPENROUTER_API_KEY: 'sk-or-test-not-real', AI_API_KEY: '', AI_PROVIDER: '', AI_BASE_URL: 'http://127.0.0.1:9/api/v1' };
    const dry = await runNode(['scripts/moderation-probe.ts'], env);
    expect(dry.code).toBe(0);
    expect(dry.output).toContain(`Model: ${DEFAULT_MODEL} (free)`);
    expect(dry.output).toContain('Key: set');
    expect(dry.output).toContain('30 requests (at most 30)');
    expect(dry.output).toContain('Nothing was sent.');
    expect(dry.output).not.toContain('sk-or-test-not-real');
    const paid = await runNode(['scripts/moderation-probe.ts', '--model', 'nvidia/nemotron-3.5-super-vl', '--yes'], env);
    expect(paid.code).toBe(1);
    expect(paid.output).toContain("isn't a free model");
  }, 90_000);
});
