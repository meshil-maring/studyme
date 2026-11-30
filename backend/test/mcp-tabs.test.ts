import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatQuestions, parseQuestions } from '../src/mcp/tabs.ts';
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
  const { cookie } = await server.signUp(`tabs-${++n}@example.com`);
  return { cookie, token: await connect(cookie, clientId) };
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
    const { token } = await signIn();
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
