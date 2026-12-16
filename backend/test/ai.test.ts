import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { tidyDiagrams } from '../src/ai/actions.ts';
import { INPUT_BLOCK_TOKENS, type CreditPricing } from '../src/ai/credit-prices.ts';
import { AiError, chatCompletionsModel, CUT_OFF_MESSAGE, type ModelAnswer, type ModelRequest } from '../src/ai/model.ts';
import { aiUsage, creditLedger } from '../src/db/schema.ts';
import { addSubscription } from '../src/plans/service.ts';
import { createTestServer, FREE_AI, refuseWrites } from './helpers.ts';

/** The smart model at Sonnet 5.5's prices and the fast one at Haiku 5.5's, in US dollars per million tokens. */
const PRICES = 'smart-model=2/10,fast-model=0.1/0.5';

/** What the fake model answers next, and what it was asked. */
let answer: string | ModelAnswer | Error = '';
const asked: ModelRequest[] = [];

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer(
    // AI requests cost no AI credits here (FREE_AI); "AI credits" below has prices.
    { OPENROUTER_API_KEY: 'test-key', AI_MODEL: 'smart-model', AI_FAST_MODEL: 'fast-model', AI_MODEL_PRICES: PRICES },
    {
      aiModel: async (request) => {
        asked.push(request);
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
  );
});
afterAll(() => server.close());

const post = (cookie: string, action: string, body: unknown) =>
  server.request(`/api/ai/${action}`, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });

const NOTE = { title: 'Photosynthesis', body: 'Plants make glucose from carbon dioxide and water using light.' };

describe('AI assistant', () => {
  it('needs a signed-in user', async () => {
    expect((await server.request('/api/ai')).status).toBe(401);
    expect((await server.request('/api/ai/flashcards', { method: 'POST', body: '{}' })).status).toBe(401);
  });

  it('says it is set up, with the actions, their prices and today’s usage', async () => {
    const { cookie } = await server.signUp('ai-status@example.com');
    const res = await server.request('/api/ai', { headers: { Cookie: cookie } });
    expect(await res.json()).toEqual({
      enabled: true,
      actions: ['make_note', 'enhance_note', 'ask_selection', 'chat', 'summarize', 'quiz', 'learning_insights', 'flashcards', 'explain_card', 'related_cards', 'topic_cards', 'key_points', 'questions', 'path_plan', 'path_lesson', 'path_exercises', 'path_code_review', 'path_review_answer', 'path_insights', 'plan_reminders', 'voice_text', 'read_handwriting'],
      prices: expect.objectContaining({ make_note: { smart: 0, fast: 0 }, flashcards: { fast: 0 }, read_handwriting: { smart: 0 } }),
      usage: { used: 0, limit: 3, left: 3, bonus: 0, rollover: null, resetsAt: expect.any(String) },
    });
  });

  it('makes a note, reading its title and cleaning its diagrams', async () => {
    const { cookie } = await server.signUp('ai-note@example.com');
    answer =
      'TITLE: The Water Cycle\n\n## Evaporation\nWater turns to vapour.\n\n:::diagram The cycle\n' +
      '<svg viewBox="0 0 10 10"><script>alert(1)</script><circle r="2" onclick="x()"/></svg>\n:::';
    const res = await post(cookie, 'make_note', { topic: 'water cycle', level: 'Class 7', length: 'short' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { title: string; body: string; usage: { cost: number } };
    expect(body.title).toBe('The Water Cycle');
    expect(body.body).toMatch(/^## Evaporation/);
    expect(body.body).not.toMatch(/script|onclick/);
    expect(body.usage).toMatchObject({ limit: 3, cost: 0 });
    const request = asked.at(-1)!;
    expect(request.model).toBe('smart-model');
    expect(request.maxTokens).toBe(8000);
    expect(request.messages[1].content).toContain('Level: Class 7');
  });

  it('asks for a topic or some text to make a note from', async () => {
    const { cookie } = await server.signUp('ai-empty@example.com');
    const res = await post(cookie, 'make_note', { topic: '' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/topic/);
  });

  it('enhances a note, and needs instructions for a custom change', async () => {
    const { cookie } = await server.signUp('ai-enhance@example.com');
    answer = '```markdown\n## Photosynthesis\nPlants **make glucose**.\n:::image abc-123\n```';
    const res = await post(cookie, 'enhance_note', { ...NOTE, mode: 'simplify' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { body: string }).body).toBe('## Photosynthesis\nPlants **make glucose**.\n:::image abc-123');
    expect(asked.at(-1)!.messages[1].content).toContain('simpler words');
    // Words still to check on a handwritten page stay marked, never guessed.
    expect(asked.at(-1)!.messages[0].content).toContain('Keep every "[?]" where it is');

    expect((await post(cookie, 'enhance_note', { ...NOTE, mode: 'custom' })).status).toBe(400);
    expect((await post(cookie, 'enhance_note', { ...NOTE, mode: 'nonsense' })).status).toBe(400);
  });

  it('does what the student asks with selected text: rewrite, flashcards or an answer', async () => {
    const { cookie } = await server.signUp('ai-passage@example.com');
    const passage = 'Plants make food with light energy.';
    const ask = (request: string) => post(cookie, 'ask_selection', { ...NOTE, passage, request });

    answer = '{"kind": "rewrite", "text": "Plants use **light** to make food."}';
    const rewrite = await ask('make it simpler');
    expect(rewrite.status).toBe(200);
    expect(await rewrite.json()).toMatchObject({ kind: 'rewrite', text: 'Plants use **light** to make food.' });
    expect(asked.at(-1)!.json).toBe(true);
    const content = asked.at(-1)!.messages[1].content;
    expect(content).toContain(`The selected text:\n"""\n${passage}\n"""\n\nThe student asks: make it simpler`);
    expect(content).toContain(NOTE.body);

    answer = 'Sure!\n{"kind": "flashcards", "cards": [{"front": "What do plants use to make food?", "back": "Light"}, {"front": "", "back": "x"}]}';
    expect(await (await ask('make a flashcard')).json()).toMatchObject({
      kind: 'flashcards',
      cards: [{ front: 'What do plants use to make food?', back: 'Light' }],
    });

    answer = '{"kind": "answer", "text": "It means plants turn light into chemical energy."}';
    expect(await (await ask('explain this')).json()).toMatchObject({ kind: 'answer', text: 'It means plants turn light into chemical energy.' });

    expect((await post(cookie, 'ask_selection', { ...NOTE, passage, request: '' })).status).toBe(400);
  });

  it('makes flashcards with the fast model, from JSON wrapped in words', async () => {
    const { cookie } = await server.signUp('ai-cards@example.com');
    answer = 'Here you go:\n{"cards": [{"front": "What do plants make?", "back": "Glucose"}, {"front": " ", "back": "x"}, {"front": "Q2", "back": "A2"}]}';
    const res = await post(cookie, 'flashcards', { ...NOTE, count: 5 });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { cards: unknown[] }).cards).toEqual([
      { front: 'What do plants make?', back: 'Glucose' },
      { front: 'Q2', back: 'A2' },
    ]);
    expect(asked.at(-1)!.model).toBe('fast-model');
    expect(asked.at(-1)!.json).toBe(true);
  });

  it('mends the LaTeX of cards the model wrote with single backslashes', async () => {
    const { cookie } = await server.signUp('ai-cards-latex@example.com');
    const cards = async () => ((await (await post(cookie, 'flashcards', { ...NOTE, count: 5 })).json()) as { cards: unknown[] }).cards;
    // Valid JSON, but "\b" is a backspace: the card read "□ar{X}=(Σfm)/N" in the app.
    answer = String.raw`{"cards": [{"front": "Mean of grouped data?", "back": "$\bar{X}=(\\Sigma fm)/N$, where $f$ = frequency"}]}`;
    expect(await cards()).toEqual([{ front: 'Mean of grouped data?', back: String.raw`$\bar{X}=(\Sigma fm)/N$, where $f$ = frequency` }]);
    // Not JSON at all ("\s" is no escape) until the lone backslashes are doubled; "\f" and "\t" are mended after.
    answer = String.raw`{"cards": [{"front": "Mean?", "back": "$\bar{x}=\frac{\sum x}{n}$ and $a \times b$"}]}`;
    expect(await cards()).toEqual([{ front: 'Mean?', back: String.raw`$\bar{x}=\frac{\sum x}{n}$ and $a \times b$` }]);
    // Real line breaks and tabs stay.
    answer = String.raw`{"cards": [{"front": "Steps?", "back": "1. Add\n2. Divide\tby $n$"}]}`;
    expect(await cards()).toEqual([{ front: 'Steps?', back: '1. Add\n2. Divide\tby $n$' }]);
  });

  it('writes key points and questions in the app’s tab format', async () => {
    const { cookie } = await server.signUp('ai-tabs@example.com');
    answer = '- **Light** is needed\n- Makes **glucose**';
    expect(((await (await post(cookie, 'key_points', NOTE)).json()) as { body: string }).body).toBe(
      '- **Light** is needed\n- Makes **glucose**',
    );
    answer = '{"questions": [{"question": "What is made?", "answer": "Glucose"}, {"question": "What is needed?", "answer": "Light\\nand water"}]}';
    const res = await post(cookie, 'questions', { ...NOTE, count: 5 });
    expect(await res.json()).toMatchObject({
      body: 'Q: What is made?\nA: Glucose\n\nQ: What is needed?\nA: Light\nand water',
      count: 2,
    });
  });

  it('chats about the notes sent, citing only refs it was given', async () => {
    const { cookie } = await server.signUp('ai-chat@example.com');
    answer = JSON.stringify({ answer: 'Plants use **light**.', sources: ['N1', 'N7', 'N1'], basis: 'notes' });
    const res = await post(cookie, 'chat', {
      messages: [
        { role: 'user', content: 'What is photosynthesis?' },
        { role: 'assistant', content: 'It is how plants make food.' },
        { role: 'user', content: 'What do they need?' },
      ],
      sources: [{ ref: 'N1', title: 'Photosynthesis', body: NOTE.body }],
      scope: 'the folder "Biology"',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ answer: 'Plants use **light**.', sources: ['N1'], basis: 'notes' });
    const request = asked.at(-1)!;
    expect(request.model).toBe('smart-model');
    expect(request.messages[0].content).toMatch(/isn't in your/);
    expect(request.messages[0].content).toContain('the folder "Biology"');
    expect(request.messages[1].content).toContain(`<note ref="N1" title="Photosynthesis">
${NOTE.body}
</note>`);
    expect(request.messages.slice(-3).map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(request.messages.at(-1)!.content).toBe('What do they need?');
  });

  it("says an answer is general knowledge when no notes were sent or none is cited", async () => {
    const { cookie } = await server.signUp('ai-chat-general@example.com');
    answer = JSON.stringify({ answer: 'Gravity pulls things down.', sources: [], basis: 'notes' });
    const general = await post(cookie, 'chat', { messages: [{ role: 'user', content: 'What is gravity?' }] });
    expect(await general.json()).toMatchObject({ basis: 'general', sources: [] });
    expect(asked.at(-1)!.messages[0].content).toMatch(/did not pick any notes/);

    const uncited = await post(cookie, 'chat', {
      messages: [{ role: 'user', content: 'What is gravity?' }],
      sources: [{ ref: 'N1', title: 'Cells', body: 'Cells have a nucleus.' }],
    });
    expect(await uncited.json()).toMatchObject({ basis: 'general', sources: [] });

    answer = JSON.stringify({ answer: "This isn't in your notes.", sources: [], basis: 'not_found' });
    const missing = await post(cookie, 'chat', {
      messages: [{ role: 'user', content: 'What is gravity?' }],
      sources: [{ ref: 'N1', title: 'Cells', body: 'Cells have a nucleus.' }],
    });
    expect(await missing.json()).toMatchObject({ basis: 'not_found' });
  });

  it('refuses a chat that does not end with a question, or with too much material', async () => {
    const { cookie } = await server.signUp('ai-chat-bad@example.com');
    const noQuestion = await post(cookie, 'chat', { messages: [{ role: 'assistant', content: 'Hi' }] });
    expect(noQuestion.status).toBe(400);
    const huge = 'x'.repeat(90_000);
    const tooMuch = await post(cookie, 'chat', {
      messages: [{ role: 'user', content: 'Q' }],
      sources: [
        { ref: 'N1', title: 'A', body: huge },
        { ref: 'N2', title: 'B', body: huge },
      ],
    });
    expect(tooMuch.status).toBe(400);
    expect(((await tooMuch.json()) as { error: string }).error).toMatch(/Too much study material/);
  });

  it('summarizes in the asked format, with the model that suits it', async () => {
    const { cookie } = await server.signUp('ai-summary@example.com');
    answer = '```markdown\n## Key concepts\n- **Photosynthesis** makes glucose.\n```';
    const exam = await post(cookie, 'summarize', { ...NOTE, format: 'exam', length: 'short' });
    expect(exam.status).toBe(200);
    expect(await exam.json()).toMatchObject({ body: '## Key concepts\n- **Photosynthesis** makes glucose.' });
    let request = asked.at(-1)!;
    expect(request.model).toBe('smart-model');
    expect(request.maxTokens).toBe(6000);
    expect(request.messages[0].content).toContain('Likely exam questions');
    expect(request.messages[0].content).toContain('Keep the technical terms');
    expect(request.messages[1].content).toContain('Summarise this note.');

    answer = '- **Glucose**: a sugar';
    await post(cookie, 'summarize', { ...NOTE, format: 'definitions', source: 'folder', instructions: 'Only biology terms' });
    request = asked.at(-1)!;
    expect(request.model).toBe('fast-model');
    expect(request.maxTokens).toBe(10000);
    expect(request.messages[1].content).toContain('one chapter or topic');
    expect(request.messages[1].content).toContain('Only biology terms');
  });

  it('gives the same summary again from the cache, and a new one with ?fresh=1', async () => {
    const { cookie } = await server.signUp('ai-summary-cache@example.com');
    answer = { text: '- first', usage: { inputTokens: 100, outputTokens: 50, cost: 0.0003 } };
    expect((await post(cookie, 'summarize', { ...NOTE, format: 'key_points' })).status).toBe(200);
    const count = asked.length;
    answer = { text: '- second', usage: { inputTokens: 100, outputTokens: 50, cost: 0.0003 } };
    const again = await post(cookie, 'summarize', { ...NOTE, format: 'key_points' });
    expect(await again.json()).toMatchObject({ body: '- first', cached: true, usage: { cost: 0 } });
    expect(asked.length).toBe(count);
    const fresh = await server.request('/api/ai/summarize?fresh=1', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: JSON.stringify({ ...NOTE, format: 'key_points' }),
    });
    expect(await fresh.json()).toMatchObject({ body: '- second' });
    expect(asked.length).toBe(count + 1);
  });

  it('refuses an unknown summary format', async () => {
    const { cookie } = await server.signUp('ai-summary-bad@example.com');
    expect((await post(cookie, 'summarize', { ...NOTE, format: 'poem' })).status).toBe(400);
  });

  it('answers unknown actions with 404', async () => {
    const { cookie } = await server.signUp('ai-unknown@example.com');
    expect((await post(cookie, 'constructor', NOTE)).status).toBe(404);
    expect((await post(cookie, 'write_essay', NOTE)).status).toBe(404);
  });
});

describe('AI assistant without an API key', () => {
  it('says it is not set up', async () => {
    const off = await createTestServer();
    try {
      const { cookie } = await off.signUp('ai-off@example.com');
      const status = await off.request('/api/ai', { headers: { Cookie: cookie } });
      expect(await status.json()).toMatchObject({ enabled: false });
      const res = await off.request('/api/ai/key_points', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(NOTE) });
      expect(res.status).toBe(503);
    } finally {
      await off.close();
    }
  });
});

describe('tidyDiagrams', () => {
  it('leaves out a diagram that has no whole SVG, keeping the rest', () => {
    const text = 'Intro\n\n:::diagram Broken\n<svg viewBox="0 0 1 1"><circle/>\n:::\n\nAfter';
    expect(tidyDiagrams(text)).toBe('Intro\n\nAfter');
  });
});

describe('chatCompletionsModel', () => {
  const config = {
    provider: 'openrouter' as const,
    apiKey: 'k',
    baseURL: 'https://or.test/api/v1',
    model: 'm',
    fastModel: 'f',
    visionModel: 'v',
    credits: FREE_AI,
    prices: {},
    perMinute: 10,
    cacheHours: 24,
    monthlyBudgetMicroUsd: null,
  };
  const openRouterModel = chatCompletionsModel;
  const reply = (body: unknown, status = 200) =>
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
  afterEach(() => vi.restoreAllMocks());

  it('returns the answer text, with the tokens and cost OpenRouter reports', async () => {
    const spy = reply({
      model: 'anthropic/claude-haiku-5.5',
      choices: [{ message: { content: ' Hello ' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 3, cost: 0.00042 },
    });
    expect(await openRouterModel(config, 'http://app')({ model: 'm', messages: [], maxTokens: 10 })).toEqual({
      text: 'Hello',
      model: 'anthropic/claude-haiku-5.5',
      usage: { inputTokens: 12, outputTokens: 3, cost: 0.00042 },
    });
    const sent = JSON.parse(String(spy.mock.calls[0][1]?.body));
    expect(sent.usage).toEqual({ include: true });
  });

  it('talks to another OpenAI-compatible provider without OpenRouter extras', async () => {
    const spy = reply({ choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1 } });
    const other = chatCompletionsModel({ ...config, provider: 'openai', baseURL: 'https://api.openai.test/v1' }, 'http://app');
    expect(await other({ model: 'gpt-x', messages: [], maxTokens: 10 })).toEqual({
      text: 'Hi',
      model: undefined,
      usage: { inputTokens: 5, outputTokens: 1, cost: null },
    });
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe('https://api.openai.test/v1/chat/completions');
    expect(JSON.parse(String(init?.body)).usage).toBeUndefined();
    expect((init?.headers as Record<string, string>)['X-Title']).toBeUndefined();
  });

  it('sends pictures in a message as they are, beside its words', async () => {
    const spy = reply({ choices: [{ message: { content: 'Typed' }, finish_reason: 'stop' }] });
    const content = [
      { type: 'text' as const, text: 'Page 1:' },
      { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,iVBORw0KGgo=', detail: 'high' as const } },
    ];
    await openRouterModel(config, 'http://app')({ model: 'v', messages: [{ role: 'user', content }], maxTokens: 10 });
    expect(JSON.parse(String(spy.mock.calls[0][1]?.body)).messages).toEqual([{ role: 'user', content }]);
  });

  it('refuses an answer cut off at the token limit, saying what it cost', async () => {
    reply({
      model: 'anthropic/claude-haiku-5.5',
      choices: [{ message: { content: '## Key terms\n- **Force' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 30, completion_tokens: 10, cost: 0.0005 },
    });
    await expect(openRouterModel(config, 'http://app')({ model: 'm', messages: [], maxTokens: 10 })).rejects.toMatchObject({
      // The words npm run ai:caps counts cut-off answers by.
      message: CUT_OFF_MESSAGE,
      retryable: false,
      paid: { usage: { inputTokens: 30, outputTokens: 10, cost: 0.0005 }, model: 'anthropic/claude-haiku-5.5' },
    });
  });

  it('refuses an empty answer as worth asking again, saying what it cost', async () => {
    reply({ choices: [{ message: { content: '  ' }, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 0 } });
    await expect(openRouterModel(config, 'http://app')({ model: 'm', messages: [], maxTokens: 10 })).rejects.toMatchObject({
      message: expect.stringMatching(/empty answer/),
      retryable: true,
      paid: { usage: { inputTokens: 30, outputTokens: 0, cost: null } },
    });
  });

  it('says the AI is busy when OpenRouter rate-limits', async () => {
    reply({ error: { message: 'Provider returned error' } }, 429);
    await expect(openRouterModel(config, 'http://app')({ model: 'm', messages: [], maxTokens: 10 })).rejects.toMatchObject({
      status: 429,
    });
  });
});

describe('AI credits', () => {
  /** Set prices, as npm run ai:caps would suggest; the rest cost 1 on the fast model and 10 on the smart one. */
  const PRICING: CreditPricing = {
    prices: { related_cards: { 'smart-model': 20, 'fast-model': 2 }, key_points: { 'fast-model': 1 }, make_note: { 'smart-model': 30, 'fast-model': 5 } },
    unpriced: { fast: 1, other: 10 },
    blockTokens: INPUT_BLOCK_TOKENS,
  };
  let credits: Awaited<ReturnType<typeof createTestServer>>;
  /** What the fake model answers, in turn ('- point' when empty), and what it was asked. */
  let next: (string | ModelAnswer | Error)[] = [];
  const seen: ModelRequest[] = [];
  /** While set, the fake model waits for it before answering. */
  let gate: Promise<void> | null = null;

  beforeAll(async () => {
    credits = await createTestServer(
      { OPENROUTER_API_KEY: 'test-key', AI_MODEL: 'smart-model', AI_FAST_MODEL: 'fast-model', AI_MODEL_PRICES: PRICES },
      {
        credits: PRICING,
        aiModel: async (request) => {
          seen.push(request);
          if (gate) await gate;
          const reply = next.shift() ?? '- point';
          if (reply instanceof Error) throw reply;
          return reply;
        },
      },
    );
  });
  afterAll(() => credits.close());
  afterEach(() => {
    next = [];
    gate = null;
  });

  type Usage = { used: number; limit: number; left: number; rollover: number | null; cost?: number; resetsAt: string };
  const ask = (cookie: string, action: string, body: unknown, { query = '', key }: { query?: string; key?: string } = {}) =>
    credits.request(`/api/ai/${action}${query}`, {
      method: 'POST',
      headers: { Cookie: cookie, ...(key !== undefined ? { 'Idempotency-Key': key } : {}) },
      body: JSON.stringify(body),
    });
  const usageOf = async (cookie: string) =>
    ((await (await credits.request('/api/ai', { headers: { Cookie: cookie } })).json()) as { usage: Usage }).usage;
  const CARDS = { deck: 'Biology', weak: [{ front: 'What do leaves make?', back: 'Glucose' }], count: 1 };
  /** Holds the fake model's answers until the returned function is called. */
  const hold = () => {
    let open = () => {};
    gate = new Promise((resolve) => (open = resolve));
    return () => {
      gate = null;
      open();
    };
  };
  /** Waits until the fake model has been asked `count` times in all. */
  async function askedTimes(count: number) {
    for (let i = 0; i < 200 && seen.length < count; i++) await new Promise((r) => setTimeout(r, 5));
    expect(seen.length).toBe(count);
  }

  it("says what each action costs on each model, and what is left of today's credits", async () => {
    const { cookie } = await credits.signUp('credits-list@example.com');
    const body = (await (await credits.request('/api/ai', { headers: { Cookie: cookie } })).json()) as { prices: Record<string, unknown>; usage: Usage };
    expect(body.prices).toMatchObject({
      related_cards: { smart: 20, fast: 2 },
      key_points: { fast: 1 },
      make_note: { smart: 30, fast: 5 },
      quiz: { smart: 10, fast: 1 },
      read_handwriting: { smart: 10 },
    });
    expect(body.usage).toEqual({ used: 0, limit: 3, left: 3, bonus: 0, rollover: null, resetsAt: expect.any(String) });
  });

  it('refuses before asking the AI when the price does not fit, and offers the lighter version', async () => {
    const { cookie } = await credits.signUp('credits-refuse@example.com');
    const before = seen.length;
    const res = await ask(cookie, 'related_cards', CARDS);
    expect(res.status).toBe(429);
    expect(seen.length).toBe(before);
    const body = (await res.json()) as { error: string; resetsAt: string };
    expect(body).toMatchObject({ code: 'out_of_credits', needed: 20, left: 3, lighter: { model: 'fast', needed: 2 }, usage: { used: 0, left: 3 } });
    // The message leaves the lighter version out: every app build shows it, and older ones can't ask for it.
    expect(body.error).toMatch(
      /^This needs 20 AI credits and you have 3 left today\. The Free plan gives 3 AI credits a day; yours reset at midnight India time \(in (\d+ h )?\d+ min\)\.$/,
    );
    expect(Date.parse(body.resetsAt)).toBeGreaterThan(Date.now());

    // Taking the offer: the same request on the fast model, with the same output limit, at its price.
    next = [JSON.stringify({ cards: [{ front: 'Where is glucose made?', back: 'In the leaves' }] })];
    const lighter = await ask(cookie, 'related_cards', CARDS, { query: '?model=fast' });
    expect(lighter.status).toBe(200);
    expect(seen.at(-1)).toMatchObject({ model: 'fast-model', maxTokens: 3400 });
    expect(((await lighter.json()) as { usage: Usage }).usage).toMatchObject({ used: 2, left: 1, cost: 2 });
  });

  it('offers no lighter version when it would not fit either', async () => {
    const { cookie } = await credits.signUp('credits-no-lighter@example.com');
    const res = await ask(cookie, 'make_note', { topic: 'water cycle', length: 'short' });
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: string; needed: number; lighter?: unknown };
    expect(body.needed).toBe(30);
    expect(body.lighter).toBeUndefined();
    expect(body.error).not.toMatch(/lighter/);
  });

  it('charges the set price whatever the request really cost us, and keeps that cost for margins', async () => {
    const { cookie, user } = await credits.signUp('credits-price@example.com');
    next = [{ text: '- point', usage: { inputTokens: 900, outputTokens: 300, cost: 0.0035 } }];
    const res = await ask(cookie, 'key_points', NOTE);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ usage: { used: 1, limit: 3, left: 2, rollover: null, cost: 1 } });
    // No cost reported: the tokens at the model's price, 2,000 × $0.10 + 1,000 × $0.50 a million.
    next = [{ text: '- point', usage: { inputTokens: 2000, outputTokens: 1000, cost: null } }];
    expect(await (await ask(cookie, 'key_points', NOTE)).json()).toMatchObject({ usage: { used: 2, left: 1, cost: 1 } });

    const ledger = await credits.db
      .select({ credits: creditLedger.credits, status: creditLedger.status, cost: creditLedger.costMicroUsd, action: creditLedger.action, model: creditLedger.model })
      .from(creditLedger)
      .where(eq(creditLedger.userId, user.id))
      .orderBy(creditLedger.id);
    expect(ledger).toEqual([
      { credits: 1, status: 'charged', cost: 3500, action: 'key_points', model: 'fast-model' },
      { credits: 1, status: 'charged', cost: 700, action: 'key_points', model: 'fast-model' },
    ]);
    const [day] = await credits.db.select().from(aiUsage).where(eq(aiUsage.userId, user.id));
    expect(day).toMatchObject({ count: 2, credits: 2, microUsd: 4200 });
  });

  it("refuses once the day's credits are used, without asking the AI, and others still have theirs", async () => {
    const { cookie } = await credits.signUp('credits-used-up@example.com');
    for (let i = 0; i < 3; i++) expect((await ask(cookie, 'key_points', NOTE)).status).toBe(200);
    const before = seen.length;
    const res = await ask(cookie, 'key_points', NOTE);
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: 'out_of_credits', needed: 1, left: 0, usage: { used: 3, left: 0 } });
    expect(seen.length).toBe(before);

    const other = await credits.signUp('credits-used-up-2@example.com');
    expect((await ask(other.cookie, 'key_points', NOTE)).status).toBe(200);
  });

  it('costs the price again for every 20,000 tokens of input', async () => {
    const { cookie } = await credits.signUp('credits-long@example.com');
    // About 23,400 tokens in: two blocks.
    const res = await ask(cookie, 'key_points', { ...NOTE, body: 'x'.repeat(70_000) });
    expect(await res.json()).toMatchObject({ usage: { used: 2, cost: 2 } });
  });

  it('charges nothing for a request that failed, even when its answer was paid for', async () => {
    const { cookie, user } = await credits.signUp('credits-failed@example.com');
    next = [new AiError('The AI is busy right now. Try again in a minute.', 429)];
    const busy = await ask(cookie, 'key_points', NOTE);
    expect(busy.status).toBe(429);
    expect(((await busy.json()) as { error: string }).error).toMatch(/busy/);

    next = [{ text: 'not json at all', usage: { inputTokens: 50, outputTokens: 10, cost: 0.0001 } }];
    expect((await ask(cookie, 'flashcards', { ...NOTE, count: 1 })).status).toBe(502);

    expect(await usageOf(cookie)).toMatchObject({ used: 0, left: 3 });
    const ledger = await credits.db.select({ status: creditLedger.status }).from(creditLedger).where(eq(creditLedger.userId, user.id));
    expect(ledger).toEqual([{ status: 'refunded' }, { status: 'refunded' }]);
  });

  it("gives an answer once it is paid for, even when it can't be logged or kept, and charges it once", async () => {
    const { cookie, user } = await credits.signUp('credits-log-fails@example.com');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const putBack = [await refuseWrites(credits.db, 'ai_requests', 'insert'), await refuseWrites(credits.db, 'ai_cache', 'insert')];
    try {
      next = ['- kept anyway'];
      const res = await ask(cookie, 'summarize', { ...NOTE, format: 'key_points' });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { body: string; usage: Usage };
      expect(body.body).toBe('- kept anyway');
      expect(body.usage.cost).toBeGreaterThan(0);
      expect(await usageOf(cookie)).toMatchObject({ used: body.usage.cost });
      expect(errors).toHaveBeenCalledWith('Could not log an AI request:', expect.anything());
      expect(errors).toHaveBeenCalledWith('Could not keep an AI answer:', expect.anything());
    } finally {
      for (const undo of putBack) await undo();
      errors.mockRestore();
    }
    const ledger = await credits.db.select({ status: creditLedger.status }).from(creditLedger).where(eq(creditLedger.userId, user.id));
    expect(ledger).toEqual([{ status: 'charged' }]);
  });

  it("takes a request's price while it runs, so two at once can't both spend the last credit", async () => {
    const { cookie } = await credits.signUp('credits-race@example.com');
    for (let i = 0; i < 2; i++) await ask(cookie, 'key_points', NOTE);
    const open = hold();
    const before = seen.length;
    const first = ask(cookie, 'key_points', NOTE);
    await askedTimes(before + 1);

    const second = await ask(cookie, 'key_points', NOTE);
    expect(second.status).toBe(429);
    expect(seen.length).toBe(before + 1);

    open();
    expect(await (await first).json()).toMatchObject({ usage: { used: 3, left: 0, cost: 1 } });
  });

  it('gives a kept answer for nothing', async () => {
    const { cookie } = await credits.signUp('credits-kept@example.com');
    const summary = { ...NOTE, format: 'key_points' };
    expect(await (await ask(cookie, 'summarize', summary)).json()).toMatchObject({ usage: { used: 1, cost: 1 } });
    expect(await (await ask(cookie, 'summarize', summary)).json()).toMatchObject({ cached: true, usage: { used: 1, cost: 0 } });
    expect(await (await ask(cookie, 'summarize', summary, { query: '?fresh=1' })).json()).toMatchObject({ usage: { used: 2, cost: 1 } });
  });

  it("shows a Pro Max subscriber's credits carried over", async () => {
    const { cookie, user } = await credits.signUp('credits-pro-max@example.com');
    // Three finished days on Pro Max, none of their 500 a day used.
    await addSubscription(credits.db, { userId: user.id, plan: 'pro_max', source: 'grant', startsAt: new Date(Date.now() - 3 * 86_400_000), endsAt: null });
    expect(await usageOf(cookie)).toMatchObject({ used: 0, limit: 500, left: 500, rollover: 1500 });
    next = [JSON.stringify({ cards: [{ front: 'Where is glucose made?', back: 'In the leaves' }] })];
    expect(await (await ask(cookie, 'related_cards', CARDS)).json()).toMatchObject({ usage: { used: 20, left: 480, rollover: 1500, cost: 20 } });
  });

  describe('sent again with an Idempotency-Key', () => {
    it('answers again without asking the AI or charging twice', async () => {
      const { cookie } = await credits.signUp('credits-key@example.com');
      next = ['- first'];
      const first = await ask(cookie, 'key_points', NOTE, { key: 'note-1-key-points' });
      expect(await first.json()).toMatchObject({ body: '- first', usage: { used: 1, cost: 1 } });
      const count = seen.length;
      const again = await ask(cookie, 'key_points', NOTE, { key: 'note-1-key-points' });
      expect(again.status).toBe(200);
      expect(await again.json()).toMatchObject({ body: '- first', replayed: true, usage: { used: 1, cost: 0 } });
      expect(seen.length).toBe(count);
    });

    it('says the first is still being answered', async () => {
      const { cookie } = await credits.signUp('credits-key-running@example.com');
      const open = hold();
      const before = seen.length;
      const first = ask(cookie, 'key_points', NOTE, { key: 'k-running' });
      await askedTimes(before + 1);
      const again = await ask(cookie, 'key_points', NOTE, { key: 'k-running' });
      expect(again.status).toBe(409);
      expect(await again.json()).toEqual({ error: 'This request is still being answered. Wait a moment, then try again.', code: 'still_running' });
      open();
      expect((await first).status).toBe(200);
      expect(await usageOf(cookie)).toMatchObject({ used: 1 });
    });

    it('refuses the same key for a different request, and a key that is too long', async () => {
      const { cookie } = await credits.signUp('credits-key-other@example.com');
      expect((await ask(cookie, 'key_points', NOTE, { key: 'k-same' })).status).toBe(200);
      const other = await ask(cookie, 'key_points', { ...NOTE, title: 'Respiration' }, { key: 'k-same' });
      expect(other.status).toBe(422);
      expect(await other.json()).toEqual({ error: 'This Idempotency-Key was already used for a different request.', code: 'key_reused' });
      const long = await ask(cookie, 'key_points', NOTE, { key: 'k'.repeat(101) });
      expect(long.status).toBe(400);
      expect(await long.json()).toEqual({ error: 'The Idempotency-Key header must be 1 to 100 characters.' });
      expect(await usageOf(cookie)).toMatchObject({ used: 1 });
    });

    it('asks and charges again when the first failed', async () => {
      const { cookie } = await credits.signUp('credits-key-failed@example.com');
      next = [new AiError('The AI is busy right now. Try again in a minute.', 429)];
      expect((await ask(cookie, 'key_points', NOTE, { key: 'k-retry' })).status).toBe(429);
      next = ['- point'];
      expect(await (await ask(cookie, 'key_points', NOTE, { key: 'k-retry' })).json()).toMatchObject({ body: '- point', usage: { used: 1, cost: 1 } });
    });

    it('may be sent by the app from a browser', async () => {
      const res = await credits.request('/api/ai/key_points', {
        method: 'OPTIONS',
        headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'idempotency-key' },
      });
      expect(res.headers.get('Access-Control-Allow-Headers')).toMatch(/Idempotency-Key/);
    });
  });
});
