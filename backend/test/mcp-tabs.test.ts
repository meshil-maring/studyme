import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatQuestions, parseQuestions } from '../src/mcp/tabs.ts';
import { addSubscription } from '../src/plans/service.ts';
import { createTestServer } from './helpers.ts';
import { callTool, connect, registerClient, useServer } from './mcp-client.ts';

// AI apps adding "Key points" and "Questions & answers" tabs to notes.

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer();
  useServer(server);
});
afterAll(() => server.close());

let n = 0;
async function signIn() {
  const clientId = await registerClient('Claude');
  const { cookie, user } = await server.signUp(`tabs-${++n}@example.com`);
  return { cookie, userId: user.id, token: await connect(cookie, clientId) };
}

describe('note tabs', () => {
  it('adds key points, questions and a custom tab, lists them with the note, edits and deletes them', async () => {
    const { token } = await signIn();
    const noteId = (await callTool(token, 'create_note', { title: 'SIMD', body: 'One instruction, many data.' })).data.noteId;

    const keyPoints = await callTool(token, 'add_note_tab', {
      note_id: noteId,
      kind: 'key_points',
      content: '- One instruction\n- Many data elements',
    });
    expect(keyPoints.data).toMatchObject({ note: 'SIMD', title: 'Key points' });
    const qa = await callTool(token, 'add_note_tab', {
      note_id: noteId,
      kind: 'qa',
      questions: [
        { question: 'What is SIMD?', answer: 'Single instruction, multiple data.' },
        { question: 'Why is it fast?', answer: 'It works on many elements:\n- at once' },
      ],
    });
    expect(qa.data.title).toBe('Questions & answers');
    expect((await callTool(token, 'add_note_tab', { note_id: noteId, kind: 'custom', content: 'x' })).text).toContain(
      'needs a `title`',
    );
    expect((await callTool(token, 'add_note_tab', { note_id: noteId, kind: 'qa' })).text).toContain('needs `questions`');
    await callTool(token, 'add_note_tab', { note_id: noteId, kind: 'custom', title: 'Formulas', content: '$a+b$' });

    let note = (await callTool(token, 'get_note', { note_id: noteId })).data;
    expect(note.tabs).toEqual([
      { id: keyPoints.data.tabId, kind: 'key_points', title: 'Key points', content: '- One instruction\n- Many data elements', createdBy: 'Claude' },
      {
        id: qa.data.tabId,
        kind: 'qa',
        title: 'Questions & answers',
        questions: [
          { question: 'What is SIMD?', answer: 'Single instruction, multiple data.' },
          { question: 'Why is it fast?', answer: 'It works on many elements:\n- at once' },
        ],
        createdBy: 'Claude',
      },
      expect.objectContaining({ kind: 'custom', title: 'Formulas', content: '$a+b$' }),
    ]);

    await callTool(token, 'update_note_tab', {
      tab_id: qa.data.tabId,
      title: 'Quiz',
      questions: [{ question: 'Q?', answer: 'A.' }],
    });
    expect((await callTool(token, 'delete_note_tabs', { tab_ids: [keyPoints.data.tabId] })).data).toEqual({
      tabsDeleted: ['Key points'],
    });
    note = (await callTool(token, 'get_note', { note_id: noteId })).data;
    expect(note.tabs.map((t: { title: string }) => t.title)).toEqual(['Quiz', 'Formulas']);
    expect(note.tabs[0].questions).toEqual([{ question: 'Q?', answer: 'A.' }]);
  });

  it('only adds tabs to notes that exist, up to ten', async () => {
    const { token, userId } = await signIn();
    // More changes than Free's 10 a day: this test is about the tab limit, so a plan without a daily one.
    await addSubscription(server.db, { userId, plan: 'plus', source: 'grant', startsAt: new Date(Date.now() - 60_000), endsAt: null });
    expect((await callTool(token, 'add_note_tab', { note_id: 'nope', kind: 'key_points', content: 'x' })).text).toContain(
      'No note with id nope',
    );
    const noteId = (await callTool(token, 'create_note', { title: 'T', body: 'b' })).data.noteId;
    for (let i = 0; i < 10; i++) await callTool(token, 'add_note_tab', { note_id: noteId, kind: 'custom', title: `T${i}`, content: 'x' });
    expect((await callTool(token, 'add_note_tab', { note_id: noteId, kind: 'key_points', content: 'x' })).text).toContain(
      'up to 10 tabs',
    );
  });
});

describe('quiz tabs', () => {
  type Question = { id: string; type: string; question: string };
  async function quizNote(token: string) {
    return (await callTool(token, 'create_note', { title: 'The heart', body: 'The heart pumps blood around the body.' })).data.noteId as string;
  }
  async function quizTab(token: string, noteId: string) {
    const tab = (await callTool(token, 'get_note', { note_id: noteId })).data.tabs.find((t: { kind: string }) => t.kind === 'quiz');
    return tab as { id: string; title: string; questions: Question[]; inQuizzes: boolean; inMemories: boolean };
  }

  it('adds a quiz of every kind of question, stored the way the app reads it', async () => {
    const { token, cookie } = await signIn();
    const noteId = await quizNote(token);
    const added = await callTool(token, 'add_note_tab', {
      note_id: noteId,
      kind: 'quiz',
      in_memories: false,
      quiz_questions: [
        // The sentence in full: the answer's words become the blank.
        { type: 'fill_blank', question: 'The heart pumps blood around the body.', answer: 'blood', accept: ['Blood', 'blood cells'] },
        { type: 'mcq', question: 'How many chambers has the heart?', options: ['Two', 'Four', '', 'Six'], correct: 1, explanation: 'Two atria, two ventricles.' },
        { type: 'true_false', question: 'Veins carry blood to the heart.', is_true: true },
        { type: 'short_answer', question: 'Why does the heart have valves?', answer: 'To stop blood flowing **backwards**.' },
        // The right option by its words, and true or false as a word.
        { type: 'mcq', question: 'Which side pumps blood to the lungs?', options: ['Left', 'Right'], answer: 'right' },
        { type: 'true_false', question: 'The heart is a bone.', answer: 'false' },
      ],
    });
    expect(added.data).toMatchObject({ note: 'The heart', title: 'Quiz' });

    const tab = await quizTab(token, noteId);
    expect(tab).toMatchObject({ kind: 'quiz', title: 'Quiz', inQuizzes: true, inMemories: false, createdBy: 'Claude' });
    expect(tab.questions).toEqual([
      { id: expect.any(String), type: 'fill_blank', question: 'The heart pumps ____ around the body.', answer: 'blood', accept: ['blood cells'] },
      {
        id: expect.any(String),
        type: 'mcq',
        question: 'How many chambers has the heart?',
        options: ['Two', 'Four', 'Six'],
        correct: 1,
        explanation: 'Two atria, two ventricles.',
      },
      { id: expect.any(String), type: 'true_false', question: 'Veins carry blood to the heart.', is_true: true },
      { id: expect.any(String), type: 'short_answer', question: 'Why does the heart have valves?', answer: 'To stop blood flowing **backwards**.' },
      { id: expect.any(String), type: 'mcq', question: 'Which side pumps blood to the lungs?', options: ['Left', 'Right'], correct: 1 },
      { id: expect.any(String), type: 'true_false', question: 'The heart is a bone.', is_true: false },
    ]);
    expect(new Set(tab.questions.map((q) => q.id)).size).toBe(6);

    // What the student's device receives (lib/tab-quiz.ts in the app reads it).
    const res = await server.request('/api/sync', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify({ cursor: 0, changes: [] }) });
    const { changes } = (await res.json()) as { changes: { table: string; data: { kind: string; body: string } }[] };
    const row = changes.find((c) => c.table === 'note_tabs')!.data;
    expect(row.kind).toBe('quiz');
    const stored = JSON.parse(row.body);
    expect(stored).toMatchObject({ quizzes: true, memories: false });
    expect(stored.questions.slice(0, 4)).toEqual([
      { id: tab.questions[0].id, type: 'fill_blank', question: 'The heart pumps ____ around the body.', answer: 'blood', accept: ['blood cells'], explanation: '' },
      { id: tab.questions[1].id, type: 'mcq', question: 'How many chambers has the heart?', options: ['Two', 'Four', 'Six'], answer: 1, explanation: 'Two atria, two ventricles.' },
      { id: tab.questions[2].id, type: 'true_false', question: 'Veins carry blood to the heart.', answer: true, explanation: '' },
      { id: tab.questions[3].id, type: 'short_answer', question: 'Why does the heart have valves?', answer: 'To stop blood flowing **backwards**.', keyPoints: [], explanation: '' },
    ]);
  });

  it('says what a question still needs, and adds nothing until it has it', async () => {
    const { token } = await signIn();
    const noteId = await quizNote(token);
    const add = async (question: object) =>
      (
        await callTool(token, 'add_note_tab', {
          note_id: noteId,
          kind: 'quiz',
          quiz_questions: [{ type: 'true_false', question: 'Fine.', is_true: false }, question],
        })
      ).text;
    expect(await add({ type: 'fill_blank', question: 'No gap here.', answer: 'blood' })).toBe(
      'Question 2 of `quiz_questions`: put ____ in `question` where the missing words go.',
    );
    expect(await add({ type: 'fill_blank', question: 'A ____ and a ____.', answer: 'x' })).toContain('use one blank (____)');
    expect(await add({ type: 'fill_blank', question: 'The ____ beats.' })).toContain('needs the missing words as `answer`');
    expect(await add({ type: 'mcq', question: 'Q?', options: ['One', ' '], correct: 0 })).toContain('needs 2 to 6 `options`');
    expect(await add({ type: 'mcq', question: 'Q?', options: ['One', 'one!'], correct: 0 })).toContain('say the same');
    expect(await add({ type: 'mcq', question: 'Q?', options: ['One', 'Two'] })).toContain('`correct` must be the index');
    expect(await add({ type: 'mcq', question: 'Q?', options: ['One', '', 'Two'], correct: 1 })).toContain('`correct` must be the index');
    expect(await add({ type: 'true_false', question: 'S.' })).toContain('needs `is_true`');
    expect(await add({ type: 'short_answer', question: 'Why?' })).toContain('needs its model `answer`');

    expect((await callTool(token, 'add_note_tab', { note_id: noteId, kind: 'quiz' })).text).toContain('needs `quiz_questions`');
    expect(
      (await callTool(token, 'add_note_tab', { note_id: noteId, kind: 'quiz', questions: [{ question: 'Q?', answer: 'A.' }] })).text,
    ).toContain('takes its questions as `quiz_questions`');
    expect(
      (await callTool(token, 'add_note_tab', { note_id: noteId, kind: 'key_points', content: '- x', in_quizzes: false })).text,
    ).toContain('are for a "quiz" tab');
    expect((await callTool(token, 'get_note', { note_id: noteId })).data.tabs).toEqual([]);
  });

  it("keeps each question's id when the questions change, so its scores and review schedule stay with it", async () => {
    const { token, userId } = await signIn();
    // On a plan with Memories, where a new quiz goes in by default (below it: test/features.test.ts).
    await addSubscription(server.db, { userId, plan: 'plus', source: 'grant', startsAt: new Date(Date.now() - 60_000), endsAt: null });
    const noteId = await quizNote(token);
    const { tabId } = (
      await callTool(token, 'add_note_tab', {
        note_id: noteId,
        kind: 'quiz',
        title: 'Heart check',
        quiz_questions: [
          { type: 'true_false', question: 'Veins carry blood to the heart.', is_true: true },
          { type: 'mcq', question: 'How many chambers has the heart?', options: ['Two', 'Four'], correct: 1 },
          { type: 'fill_blank', question: 'The heart pumps ____.', answer: 'blood' },
        ],
      })
    ).data;
    const before = (await quizTab(token, noteId)).questions;
    const [a, b, c] = before.map((q) => q.id);

    await callTool(token, 'update_note_tab', {
      tab_id: tabId,
      in_quizzes: false,
      quiz_questions: [
        // Passed back as get_note gave it.
        before[2],
        // Reworded, its id passed back.
        { id: b, type: 'mcq', question: 'How many chambers does the heart have?', options: ['Two', 'Four', 'Three'], correct: 1 },
        // No id, but the same question as one already there.
        { type: 'true_false', question: 'veins carry blood to the heart', is_true: true },
        // New: an id it never had is not kept.
        { id: 'made-up', type: 'true_false', question: 'Arteries carry blood away from the heart.', is_true: true },
      ],
    });
    let tab = await quizTab(token, noteId);
    expect(tab).toMatchObject({ title: 'Heart check', inQuizzes: false, inMemories: true });
    expect(tab.questions.map((q) => q.id).slice(0, 3)).toEqual([c, b, a]);
    expect(tab.questions[1].question).toBe('How many chambers does the heart have?');
    expect([a, b, c, 'made-up']).not.toContain(tab.questions[3].id);

    // Only where they show: the questions stay as they are.
    await callTool(token, 'update_note_tab', { tab_id: tabId, in_memories: false });
    const after = await quizTab(token, noteId);
    expect(after).toMatchObject({ inQuizzes: false, inMemories: false });
    expect(after.questions).toEqual(tab.questions);

    expect((await callTool(token, 'update_note_tab', { tab_id: tabId, content: 'x' })).text).toContain('`quiz_questions`');
    tab = await quizTab(token, noteId);
    expect(tab.questions).toHaveLength(4);
  });
});

describe('questions and answers as text', () => {
  it('reads back what it writes, with answers over several lines', () => {
    const items = [
      { question: 'One?', answer: 'First line\nsecond line' },
      { question: 'Two?', answer: 'Yes.' },
    ];
    expect(formatQuestions(items)).toBe('Q: One?\nA: First line\nsecond line\n\nQ: Two?\nA: Yes.');
    expect(parseQuestions(formatQuestions(items))).toEqual(items);
  });
});
