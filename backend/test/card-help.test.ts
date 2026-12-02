import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { cleanCards } from '../src/ai/actions.ts';
import type { ModelRequest } from '../src/ai/model.ts';
import { createTestServer } from './helpers.ts';

let answer = '';
const asked: ModelRequest[] = [];

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer(
    { OPENROUTER_API_KEY: 'test-key', AI_MODEL: 'smart-model', AI_FAST_MODEL: 'fast-model' },
    {
      aiModel: async (request) => {
        asked.push(request);
        return answer;
      },
    },
  );
});
afterAll(() => server.close());

const post = (cookie: string, action: string, body: unknown) =>
  server.request(`/api/ai/${action}`, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });

const WEAK = { front: 'What is efficiency?', back: 'Speedup divided by the number of processors.' };

describe('cleanCards', () => {
  it('drops empty cards, repeats and cards the deck already has', () => {
    expect(
      cleanCards(
        [
          { front: ' What is speedup? ', back: ' T1 / Tp ' },
          { front: 'what is SPEEDUP', back: 'again' },
          { front: 'What is efficiency?', back: 'old' },
          { front: 'Empty back', back: '  ' },
          { front: 'Amdahl?', back: 'Serial limit' },
          { front: 'One too many', back: 'x' },
        ],
        2,
        ['What is efficiency?'],
      ),
    ).toEqual([
      { front: 'What is speedup?', back: 'T1 / Tp' },
      { front: 'Amdahl?', back: 'Serial limit' },
    ]);
  });
});

describe('explain_card', () => {
  it('explains a card in the chosen style, keeping to its answer', async () => {
    const { cookie } = await server.signUp('explain@example.com');
    answer = 'Think of **efficiency** as how busy each worker is.';
    const res = await post(cookie, 'explain_card', { ...WEAK, deck: 'Parallel computing', style: 'analogy' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ text: 'Think of **efficiency** as how busy each worker is.' });
    const request = asked.at(-1)!;
    expect(request.model).toBe('fast-model');
    expect(request.messages[0].content).toContain('analogy');
    expect(request.messages[0].content).toContain('must agree with its answer');
    expect(request.messages[1].content).toBe(`Subject: Parallel computing\nFront: ${WEAK.front}\nBack: ${WEAK.back}`);
  });

  it('refuses an unknown style', async () => {
    const { cookie } = await server.signUp('explain-bad@example.com');
    expect((await post(cookie, 'explain_card', { ...WEAK, style: 'poem' })).status).toBe(400);
  });
});

describe('related_cards', () => {
  it('makes new cards for weak ones, leaving out what the deck has', async () => {
    const { cookie } = await server.signUp('related@example.com');
    answer = JSON.stringify({
      cards: [
        { front: 'What is efficiency?', back: 'dup of the weak card' },
        { front: 'What is speedup?', back: 'dup of an existing card' },
        { front: 'What does E = 1 mean?', back: 'Every processor is fully used.' },
      ],
    });
    const res = await post(cookie, 'related_cards', { deck: 'Parallel', weak: [WEAK], existing: ['What is speedup?'], count: 5 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ cards: [{ front: 'What does E = 1 mean?', back: 'Every processor is fully used.' }] });
    const request = asked.at(-1)!;
    expect(request.model).toBe('smart-model');
    expect(request.messages[1].content).toContain('1. Front: What is efficiency?');
    expect(request.messages[1].content).toContain('- What is speedup?');
    expect(request.messages[1].content).toContain('Write 5 new cards.');
  });

  it('needs at least one weak card', async () => {
    const { cookie } = await server.signUp('related-none@example.com');
    expect((await post(cookie, 'related_cards', { deck: 'x', weak: [] })).status).toBe(400);
  });

  it('fails clearly when every card was a repeat', async () => {
    const { cookie } = await server.signUp('related-dups@example.com');
    answer = JSON.stringify({ cards: [{ front: 'What is efficiency?', back: 'same' }] });
    const res = await post(cookie, 'related_cards', { weak: [WEAK] });
    expect(res.status).toBe(502);
  });
});

describe('topic_cards', () => {
  it('makes cards on a topic at a level', async () => {
    const { cookie } = await server.signUp('topic@example.com');
    answer = JSON.stringify({ cards: [{ front: 'What is a cell?', back: 'The basic unit of life.' }] });
    const res = await post(cookie, 'topic_cards', { topic: 'Cells', level: 'Class 8', count: 5 });
    expect(await res.json()).toMatchObject({ cards: [{ front: 'What is a cell?', back: 'The basic unit of life.' }] });
    expect(asked.at(-1)!.messages[1].content).toContain('Topic: Cells\nLevel: Class 8');
  });

  it('needs a topic', async () => {
    const { cookie } = await server.signUp('topic-none@example.com');
    expect((await post(cookie, 'topic_cards', { topic: ' ' })).status).toBe(400);
  });
});
