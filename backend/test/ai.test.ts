import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { tidyDiagrams } from '../src/ai/actions.ts';
import { AiError, chatCompletionsModel, type ModelAnswer, type ModelRequest } from '../src/ai/model.ts';
import { tokenCost } from '../src/ai/usage.ts';
import { createTestServer } from './helpers.ts';

/** What the fake model answers next, and what it was asked. */
let answer: string | ModelAnswer | Error = '';
const asked: ModelRequest[] = [];

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer(
    { OPENROUTER_API_KEY: 'test-key', AI_DAILY_LIMIT: '3', AI_MODEL: 'smart-model', AI_FAST_MODEL: 'fast-model' },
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

  it('says it is set up, with the actions and today’s usage', async () => {
    const { cookie } = await server.signUp('ai-status@example.com');
    const res = await server.request('/api/ai', { headers: { Cookie: cookie } });
    expect(await res.json()).toEqual({
      enabled: true,
      actions: ['make_note', 'enhance_note', 'ask_selection', 'chat', 'summarize', 'quiz', 'learning_insights', 'flashcards', 'explain_card', 'related_cards', 'topic_cards', 'key_points', 'questions', 'path_plan', 'path_lesson', 'path_exercises', 'path_code_review', 'path_review_answer', 'path_insights', 'plan_reminders', 'voice_text', 'read_handwriting'],
      usage: { used: 0, limit: 3, left: 3 },
    });
  });

  it('makes a note, reading its title and cleaning its diagrams', async () => {
    const { cookie } = await server.signUp('ai-note@example.com');
    answer =
      'TITLE: The Water Cycle\n\n## Evaporation\nWater turns to vapour.\n\n:::diagram The cycle\n' +
      '<svg viewBox="0 0 10 10"><script>alert(1)</script><circle r="2" onclick="x()"/></svg>\n:::';
    const res = await post(cookie, 'make_note', { topic: 'water cycle', level: 'Class 7', length: 'short' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { title: string; body: string; usage: { used: number } };
    expect(body.title).toBe('The Water Cycle');
    expect(body.body).toMatch(/^## Evaporation/);
    expect(body.body).not.toMatch(/script|onclick/);
    expect(body.usage.used).toBe(1);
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

  it('stops at the daily limit, and doesn’t count requests that failed', async () => {
    const { cookie } = await server.signUp('ai-limit@example.com');
    answer = new AiError('The AI is busy right now. Try again in a minute.', 429);
    const failed = await post(cookie, 'key_points', NOTE);
    expect(failed.status).toBe(429);
    expect(((await failed.json()) as { error: string }).error).toMatch(/busy/);

    answer = 'not json at all';
    expect((await post(cookie, 'flashcards', NOTE)).status).toBe(502);

    answer = '- point';
    for (let i = 0; i < 3; i++) expect((await post(cookie, 'key_points', NOTE)).status).toBe(200);
    const blocked = await post(cookie, 'key_points', NOTE);
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: expect.stringMatching(/all 3 AI tokens/), usage: { left: 0 } });

    // Another user still has theirs.
    const other = await server.signUp('ai-limit-2@example.com');
    expect((await post(other.cookie, 'key_points', NOTE)).status).toBe(200);
  });

  it('charges what a request used, in AI tokens, never past the daily limit', async () => {
    const { cookie } = await server.signUp('ai-cost@example.com');
    // Fast model: 2000 in + 4 × 1000 out = 6000 → 1 token.
    answer = { text: '- point', usage: { inputTokens: 2000, outputTokens: 1000, cost: null } };
    const small = await post(cookie, 'key_points', NOTE);
    expect(await small.json()).toMatchObject({ usage: { used: 1, left: 2, cost: 1 } });

    // Smart model: (2000 + 4 × 4000) × 3 = 54000 → 3 tokens, but only 2 are left.
    answer = { text: 'TITLE: Big\n\n## Body', usage: { inputTokens: 2000, outputTokens: 4000, cost: null } };
    const big = await post(cookie, 'make_note', { topic: 'water cycle', level: 'Class 7', length: 'short' });
    expect(big.status).toBe(200);
    expect(await big.json()).toMatchObject({ usage: { used: 3, left: 0, cost: 3 } });
    expect((await post(cookie, 'key_points', NOTE)).status).toBe(429);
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
    answer = '- first';
    await post(cookie, 'summarize', { ...NOTE, format: 'key_points' });
    const count = asked.length;
    answer = '- second';
    const again = await post(cookie, 'summarize', { ...NOTE, format: 'key_points' });
    expect(await again.json()).toMatchObject({ body: '- first', cached: true, usage: { used: 1 } });
    expect(asked.length).toBe(count);
    const fresh = await server.request('/api/ai/summarize?fresh=1', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: JSON.stringify({ ...NOTE, format: 'key_points' }),
    });
    expect(await fresh.json()).toMatchObject({ body: '- second', usage: { used: 2 } });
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
    dailyLimit: 1,
    creditTokens: 20000,
    smartWeight: 3,
    perMinute: 10,
    cacheHours: 24,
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

  it('refuses an answer cut off at the token limit', async () => {
    reply({ choices: [{ message: { content: '## Key terms\n- **Force' }, finish_reason: 'length' }] });
    await expect(openRouterModel(config, 'http://app')({ model: 'm', messages: [], maxTokens: 10 })).rejects.toThrow(/cut off/);
  });

  it('says the AI is busy when OpenRouter rate-limits', async () => {
    reply({ error: { message: 'Provider returned error' } }, 429);
    await expect(openRouterModel(config, 'http://app')({ model: 'm', messages: [], maxTokens: 10 })).rejects.toMatchObject({
      status: 429,
    });
  });
});

describe('tokenCost', () => {
  const config = { creditTokens: 20000, smartWeight: 3 };
  it('is at least 1, and 1 when the provider reports no usage', () => {
    expect(tokenCost(undefined, true, config)).toBe(1);
    expect(tokenCost({ inputTokens: 10, outputTokens: 5, cost: null }, false, config)).toBe(1);
  });
  it('counts output 4× and the smart model 3×', () => {
    expect(tokenCost({ inputTokens: 4000, outputTokens: 4000, cost: null }, false, config)).toBe(1); // 20000
    expect(tokenCost({ inputTokens: 4000, outputTokens: 4001, cost: null }, false, config)).toBe(2);
    expect(tokenCost({ inputTokens: 3000, outputTokens: 12000, cost: null }, true, config)).toBe(8); // a roadmap
  });
});
