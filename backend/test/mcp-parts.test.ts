import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { editLines, partPath, pickName, type Range } from '../src/mcp/parts.ts';
import { createTestServer } from './helpers.ts';
import { callTool, connect, registerClient, useServer } from './mcp-client.ts';

// AI apps reading and changing one part of a note: the part a path the student copied in the app
// names ("Copy path for AI"), or a section or mark they name.

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer();
  useServer(server);
});
afterAll(() => server.close());

let n = 0;
async function signIn() {
  const clientId = await registerClient('Claude');
  const { cookie } = await server.signUp(`parts-${++n}@example.com`);
  return connect(cookie, clientId);
}

const link = (noteId: string, query = '') => `https://studymeai.com/note/${noteId}${query ? `?${query}` : ''}`;

const HISTORY = [
  'How India changed.',
  '',
  '## 1990 history',
  'In 1990 things happened.',
  '',
  '### Details',
  'More details.',
  '',
  '## 1991 history {#}',
  '{#Reforms} The reforms began.',
  'They opened the economy.',
  '',
  'A later paragraph.',
].join('\n');

describe('naming a part', () => {
  it('finds a heading by its words, without a section number, or cut short', () => {
    const names = ['Intro', '2.1 Causes', '1990 history', '1991 history', 'What is a binary search tree?'];
    expect(pickName(names, 'intro')).toBe(0);
    expect(pickName(names, 'Causes')).toBe(1);
    expect(pickName(names, '2.1 Causes')).toBe(1);
    // A year is not a section number.
    expect(pickName(names, '1991 History')).toBe(3);
    expect(pickName(names, 'What is a binary…')).toBe(4);
    expect(pickName(names, 'binary search')).toBe(4);
    expect(pickName(names, 'history')).toBe('several');
    expect(pickName(names, 'Results')).toBe('none');
  });

  it('reads the path the app copies, and pieces passed on their own win', () => {
    const copied = `Using StudyMe AI, improve this part.\n\nStudyMeAI note: History › India › Key points › Section "1990 history"\n${link('n-1', 'tab=t-1&section=1990%20history')}`;
    expect(partPath({ path: copied })).toEqual({ noteId: 'n-1', tabId: 't-1', section: '1990 history', mark: null });
    expect(partPath({ path: copied, section: 'Details' })).toMatchObject({ noteId: 'n-1', section: 'Details' });
    expect(partPath({ noteId: 'n-2', mark: 'Reforms' })).toEqual({ noteId: 'n-2', tabId: null, section: null, mark: 'Reforms' });
    expect(() => partPath({ path: 'my history note' })).toThrow(/no note link/);
    expect(() => partPath({})).toThrow(/note_id/);
  });
});

describe('changing the lines of a part', () => {
  const lines = ['# Top', '', '## One {#}', 'First.', '', '## Two', 'Second.'];
  const one: Range = { from: 2, to: 5, keep: '## One {#}', token: null };

  it('keeps a section’s heading, and its mark, when only the words under it are given', () => {
    expect(editLines(lines, one, { action: 'replace', text: 'New first.' }, 'section')).toEqual([
      '# Top',
      '',
      '## One {#}',
      '',
      'New first.',
      '',
      '## Two',
      'Second.',
    ]);
    expect(editLines(lines, one, { action: 'replace', text: '## Uno\nNuevo.' }, 'section').slice(2, 4)).toEqual(['## Uno {#}', 'Nuevo.']);
  });

  it('adds at the end of a section, under its heading, and takes a section away', () => {
    expect(editLines(lines, one, { action: 'append', text: 'More.' }, 'section')).toEqual([
      '# Top',
      '',
      '## One {#}',
      'First.',
      '',
      'More.',
      '',
      '## Two',
      'Second.',
    ]);
    expect(editLines(lines, one, { action: 'prepend', text: 'Before.' }, 'section').slice(2, 6)).toEqual(['## One {#}', '', 'Before.', '']);
    expect(editLines(lines, one, { action: 'delete' }, 'section')).toEqual(['# Top', '', '## Two', 'Second.']);
  });

  it('adds list items to a list without a gap', () => {
    const list = ['- One', '- Two'];
    const whole: Range = { from: 0, to: 2, keep: null, token: null };
    expect(editLines(list, whole, { action: 'append', text: '- Three' }, 'tab')).toEqual(['- One', '- Two', '- Three']);
  });

  it('keeps the mark a part is at, and refuses a change that loses the student’s other marks', () => {
    const text = ['{#Causes} Many causes.', 'See {#Key} this.'];
    const at: Range = { from: 0, to: 2, keep: null, token: '{#Causes}' };
    expect(editLines(text, at, { action: 'replace', text: 'Fewer causes. See {#Key} that.' }, 'mark')).toEqual([
      '{#Causes} Fewer causes. See {#Key} that.',
    ]);
    expect(() => editLines(text, at, { action: 'replace', text: 'Fewer causes.' }, 'mark')).toThrow(/leaves out a mark the student made: \{#Key\}/);
    expect(editLines(text, at, { action: 'replace', text: 'Fewer causes.', removeMarks: true }, 'mark')).toEqual(['{#Causes} Fewer causes.']);
    expect(editLines(['- {#} Item'], { from: 0, to: 1, keep: null, token: '{#}' }, { action: 'replace', text: '- New item' }, 'mark')).toEqual([
      '- {#} New item',
    ]);
  });

  it('changes words found once in the part', () => {
    expect(editLines(lines, one, { action: 'replace_text', find: 'First', text: 'Earliest' }, 'section')[3]).toBe('Earliest.');
    expect(() => editLines(lines, one, { action: 'replace_text', find: 'Second', text: 'x' }, 'section')).toThrow(/not in this part/);
    expect(() => editLines(['a a'], { from: 0, to: 1, keep: null, token: null }, { action: 'replace_text', find: 'a', text: 'b' }, 'section')).toThrow(
      /2 times/,
    );
    expect(() => editLines(lines, one, { action: 'replace', text: ' ' }, 'section')).toThrow(/`text` is needed/);
  });

  it('gives a question a new answer, keeping the question', () => {
    const qa = ['Q: What is SIMD?', 'A: Single instruction.', '', 'Q: Why fast?', 'A: Parallel.'];
    const first: Range = { from: 0, to: 3, keep: 'Q: What is SIMD?', token: null };
    expect(editLines(qa, first, { action: 'replace', text: 'Single instruction, multiple data.' }, 'question', true)).toEqual([
      'Q: What is SIMD?',
      'A: Single instruction, multiple data.',
      '',
      'Q: Why fast?',
      'A: Parallel.',
    ]);
  });
});

describe('get_note_part and edit_note_part', () => {
  it('reads and changes a section from a copied path, leaving the rest of the note as it was', async () => {
    const token = await signIn();
    const noteId = (await callTool(token, 'create_note', { title: 'India history', folder_path: ['History'], body: HISTORY })).data.noteId;
    const path = `StudyMeAI note: History › India history › Section "1990 history"\n${link(noteId, 'section=1990%20history')}`;

    const read = await callTool(token, 'get_note_part', { path });
    expect(read.data).toMatchObject({
      note: { id: noteId, title: 'India history', folder: 'History' },
      tab: null,
      part: 'the section "1990 history"',
      text: '## 1990 history\nIn 1990 things happened.\n\n### Details\nMore details.',
      sections: ['1990 history', 'Details', '1991 history'],
      marks: ['1991 history', 'Reforms'],
    });

    const edited = await callTool(token, 'edit_note_part', { path, action: 'replace', text: 'In 1990 the economy was in crisis.' });
    expect(edited.data).toMatchObject({ noteId, changed: 'the section "1990 history"', action: 'replace' });
    const body = (await callTool(token, 'get_note', { note_id: noteId })).data.body as string;
    expect(body).toBe(HISTORY.replace('In 1990 things happened.\n\n### Details\nMore details.', '\nIn 1990 the economy was in crisis.'));
  });

  it('reads and changes the place a mark is at, and a section a mark is on', async () => {
    const token = await signIn();
    const noteId = (await callTool(token, 'create_note', { title: 'India history', body: HISTORY })).data.noteId;

    const reforms = await callTool(token, 'get_note_part', { path: link(noteId, 'mark=Reforms') });
    expect(reforms.data).toMatchObject({
      part: 'the part at the mark "Reforms"',
      inSection: '1991 history',
      text: '{#Reforms} The reforms began.\nThey opened the economy.',
    });
    await callTool(token, 'edit_note_part', { path: link(noteId, 'mark=Reforms'), action: 'replace', text: 'Reforms began in July 1991.' });
    let body = (await callTool(token, 'get_note', { note_id: noteId })).data.body as string;
    expect(body).toContain('## 1991 history {#}\n{#Reforms} Reforms began in July 1991.\n\nA later paragraph.');

    // "{#}" at the end of a heading marks its whole section.
    const marked = await callTool(token, 'get_note_part', { note_id: noteId, mark: '1991 history' });
    expect(marked.data.text).toBe('## 1991 history {#}\n{#Reforms} Reforms began in July 1991.\n\nA later paragraph.');
    const dropped = await callTool(token, 'edit_note_part', { note_id: noteId, mark: '1991 history', action: 'replace', text: 'Short.' });
    expect(dropped.isError).toBe(true);
    expect(dropped.text).toContain('{#Reforms}');
    await callTool(token, 'edit_note_part', { note_id: noteId, section: '1991 history', action: 'append', text: 'It changed India.' });
    body = (await callTool(token, 'get_note', { note_id: noteId })).data.body as string;
    expect(body.endsWith('A later paragraph.\n\nIt changed India.')).toBe(true);
  });

  it('adds to the whole note, fixes words, deletes a section, and says which sections there are', async () => {
    const token = await signIn();
    const noteId = (await callTool(token, 'create_note', { title: 'India history', body: HISTORY })).data.noteId;

    await callTool(token, 'edit_note_part', { path: link(noteId), action: 'append', text: '## 1992 history\nLater still.' });
    await callTool(token, 'edit_note_part', { note_id: noteId, action: 'replace_text', find: 'How India changed.', text: 'How India changed, year by year.' });
    await callTool(token, 'edit_note_part', { note_id: noteId, section: 'Details', action: 'delete' });
    const body = (await callTool(token, 'get_note', { note_id: noteId })).data.body as string;
    expect(body.startsWith('How India changed, year by year.\n\n## 1990 history\nIn 1990 things happened.\n\n## 1991 history {#}')).toBe(true);
    expect(body.endsWith('A later paragraph.\n\n## 1992 history\nLater still.')).toBe(true);

    const missing = await callTool(token, 'get_note_part', { note_id: noteId, section: '1995 history' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('has no section "1995 history". Its sections: "1990 history", "1991 history", "1992 history"');
    const whole = await callTool(token, 'edit_note_part', { note_id: noteId, action: 'delete' });
    expect(whole.text).toContain('delete_notes');
  });

  it('changes a Cornell row by its cue, and the summary, and only fixes words in the whole note', async () => {
    const token = await signIn();
    const noteId = (
      await callTool(token, 'create_note', {
        title: 'Motion',
        style: 'cornell',
        cornell_rows: [
          { cue: 'What is inertia?', notes: 'Resistance to change.' },
          { cue: 'First law {#}', notes: 'Things keep moving.' },
        ],
        summary: 'Forces change motion.',
      })
    ).data.noteId;

    const row = await callTool(token, 'get_note_part', { note_id: noteId, section: 'What is inertia?' });
    expect(row.data).toMatchObject({ part: 'the Cornell row "What is inertia?"', cue: 'What is inertia?', text: 'Resistance to change.' });
    expect(row.data.sections).toEqual(['What is inertia?', 'First law', 'Summary']);
    await callTool(token, 'edit_note_part', { note_id: noteId, section: 'What is inertia?', action: 'append', text: 'Mass measures it.' });
    await callTool(token, 'edit_note_part', { note_id: noteId, section: 'Summary', action: 'replace', text: 'Forces change how things move.' });
    // A mark in a cue names its row.
    const law = await callTool(token, 'get_note_part', { note_id: noteId, mark: 'First law' });
    expect(law.data).toMatchObject({ part: 'the part at the mark "First law"', text: 'Things keep moving.' });

    expect((await callTool(token, 'edit_note_part', { note_id: noteId, action: 'replace', text: 'x' })).text).toContain('A Cornell note is rows');
    await callTool(token, 'edit_note_part', { note_id: noteId, action: 'replace_text', find: 'keep moving', text: 'keep moving at the same speed' });

    let note = (await callTool(token, 'get_note', { note_id: noteId })).data;
    expect(note.cornellRows).toEqual([
      { cue: 'What is inertia?', notes: 'Resistance to change.\n\nMass measures it.' },
      { cue: 'First law {#}', notes: 'Things keep moving at the same speed.' },
    ]);
    expect(note.summary).toBe('Forces change how things move.');

    await callTool(token, 'edit_note_part', { note_id: noteId, section: 'What is inertia?', action: 'delete' });
    note = (await callTool(token, 'get_note', { note_id: noteId })).data;
    expect(note.cornellRows).toEqual([{ cue: 'First law {#}', notes: 'Things keep moving at the same speed.' }]);
  });

  it('reads and changes a tab: key points, a question and its answer; a quiz tab is left to update_note_tab', async () => {
    const token = await signIn();
    const noteId = (await callTool(token, 'create_note', { title: 'SIMD', body: 'One instruction, many data.' })).data.noteId;
    const keyPoints = (await callTool(token, 'add_note_tab', { note_id: noteId, kind: 'key_points', content: '- One instruction\n- Many data' })).data
      .tabId;
    const qa = (
      await callTool(token, 'add_note_tab', {
        note_id: noteId,
        kind: 'qa',
        questions: [
          { question: 'What is SIMD?', answer: 'Single instruction.' },
          { question: 'Why is it fast?', answer: 'Parallel.' },
        ],
      })
    ).data.tabId;
    const quiz = (
      await callTool(token, 'add_note_tab', {
        note_id: noteId,
        kind: 'quiz',
        quiz_questions: [{ type: 'true_false', question: 'SIMD works on many data at once.', is_true: true }],
      })
    ).data.tabId;

    const tab = await callTool(token, 'get_note_part', { path: link(noteId, `tab=${keyPoints}`) });
    expect(tab.data).toMatchObject({ tab: { id: keyPoints, title: 'Key points', kind: 'key_points' }, part: 'the whole tab "Key points"' });
    await callTool(token, 'edit_note_part', { path: link(noteId, `tab=${keyPoints}`), action: 'append', text: '- Runs in parallel' });

    const question = await callTool(token, 'get_note_part', { path: link(noteId, `tab=${qa}&section=What%20is%20SIMD%3F`) });
    expect(question.data).toMatchObject({ part: 'the question "What is SIMD?"', text: 'Q: What is SIMD?\nA: Single instruction.' });
    await callTool(token, 'edit_note_part', {
      path: link(noteId, `tab=${qa}&section=What%20is%20SIMD%3F`),
      action: 'replace',
      text: 'Single instruction, multiple data.',
    });

    const tabs = (await callTool(token, 'get_note', { note_id: noteId })).data.tabs;
    expect(tabs[0].content).toBe('- One instruction\n- Many data\n- Runs in parallel');
    expect(tabs[1].questions).toEqual([
      { question: 'What is SIMD?', answer: 'Single instruction, multiple data.' },
      { question: 'Why is it fast?', answer: 'Parallel.' },
    ]);

    expect((await callTool(token, 'get_note_part', { note_id: noteId, tab_id: quiz })).data.questions).toHaveLength(1);
    const refused = await callTool(token, 'edit_note_part', { note_id: noteId, tab_id: quiz, action: 'append', text: 'x' });
    expect(refused.text).toContain('update_note_tab');

    const other = (await callTool(token, 'create_note', { title: 'Other', body: 'x' })).data.noteId;
    expect((await callTool(token, 'get_note_part', { note_id: other, tab_id: qa })).text).toContain('has no tab with id');
  });
});
