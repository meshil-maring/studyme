import { notePathLine, notePathText, notePathUrl, parseNotePath, pathRequestText, pickName, type NotePath } from '@/lib/note-path';

// "Copy path for AI": where a note, tab, section or mark is, for an AI app (and the server's tools,
// which read it with this same file).

const names = { folders: ['Year 12', 'History'], note: 'India history', tab: 'Key points' };
const path = (overrides: Partial<NotePath>): NotePath => ({ noteId: 'n-1', tabId: null, section: null, mark: null, ...overrides });

describe('a note path', () => {
  it('is a link to the note, its tab and its section or mark', () => {
    expect(notePathUrl(path({}))).toBe('https://studymeai.com/note/n-1');
    expect(notePathUrl(path({ tabId: 't-1', section: '1990 history & more' }))).toBe(
      'https://studymeai.com/note/n-1?tab=t-1&section=1990%20history%20%26%20more',
    );
    expect(notePathUrl(path({ mark: 'Reforms' }), 'http://localhost:8081')).toBe('http://localhost:8081/note/n-1?mark=Reforms');
    // A section is the more exact place.
    expect(notePathUrl(path({ section: 'A', mark: 'B' }))).toBe('https://studymeai.com/note/n-1?section=A');
  });

  it('says the same in words, with the note’s folders', () => {
    expect(notePathLine(path({ tabId: 't-1', section: '1990 history' }), names)).toBe(
      'StudyMeAI note: Year 12 › History › India history › Key points › Section "1990 history"',
    );
    expect(notePathLine(path({ mark: 'Reforms' }), { ...names, folders: [], tab: null })).toBe('StudyMeAI note: India history › Mark "Reforms"');
    expect(notePathLine(path({}), { folders: [], note: '', tab: null })).toBe('StudyMeAI note: Untitled');
    expect(notePathText(path({ tabId: 't-1' }), names)).toBe(
      'StudyMeAI note: Year 12 › History › India history › Key points\nhttps://studymeai.com/note/n-1?tab=t-1',
    );
  });

  it('comes alone or in a request for the AI app', () => {
    const text = notePathText(path({ section: 'Causes' }), names);
    expect(pathRequestText('path', text)).toBe(text);
    expect(pathRequestText('edit', text)).toBe(
      `Using StudyMe AI, improve this part of my notes: make it clearer and fix any mistakes. Change only this part, and keep my marks, links and images.\n\n${text}`,
    );
    expect(pathRequestText('links', text)).toContain('add links to them');
  });

  it('is read back from its link, its words and link, or a whole message', () => {
    const copied = pathRequestText('add', notePathText(path({ tabId: 't-1', section: '1990 history & more' }), names));
    expect(parseNotePath(copied)).toEqual(path({ tabId: 't-1', section: '1990 history & more' }));
    expect(parseNotePath('see studyme://note/n-2?mark=Big+idea')).toEqual(path({ noteId: 'n-2', mark: 'Big idea' }));
    expect(parseNotePath('/note/n-3')).toEqual(path({ noteId: 'n-3' }));
    // A broken escape leaves that part out; anything else is no path.
    expect(parseNotePath('https://studymeai.com/note/n-4?section=%E0%A4&mark=Ok')).toEqual(path({ noteId: 'n-4', mark: 'Ok' }));
    expect(parseNotePath('my history notes')).toBeNull();
  });
});

describe('finding the part a path names', () => {
  const headings = ['Intro', '2.1 Causes', '1990 history', '1991 history', 'What is a binary search tree?'];

  it('matches the words, without a section number, or cut short', () => {
    expect(pickName(headings, ' intro ')).toBe(0);
    expect(pickName(headings, 'Causes')).toBe(1);
    expect(pickName(headings, '**1991 history**')).toBe(3);
    expect(pickName(headings, 'What is a binary…')).toBe(4);
    expect(pickName(headings, 'search tree')).toBe(4);
  });

  it('never takes a year for a section number, or picks one of several', () => {
    expect(pickName(['1990 history', '1991 history'], '1992 history')).toBe('none');
    expect(pickName(headings, 'history')).toBe('several');
    expect(pickName(headings, '')).toBe('none');
  });
});
