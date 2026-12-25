import { emptyHistory, HISTORY_LIMIT, recordChange, redoStep, TYPING_PAUSE_MS, undoStep, type Snapshot } from '@/lib/editor-history';

const snap = (text: string, at = text.length): Snapshot => ({ text, selection: { start: at, end: at } });

describe('editor history', () => {
  it('keeps letters typed close together as one step', () => {
    let h = emptyHistory();
    h = recordChange(h, snap(''), 'a', 'type', 0);
    h = recordChange(h, snap('a'), 'ab', 'type', 300);
    h = recordChange(h, snap('ab'), 'abc', 'type', 600);
    expect(h.past).toEqual([snap('')]);
    const back = undoStep(h, snap('abc'))!;
    expect(back.show).toEqual(snap(''));
    expect(back.history.future).toEqual([snap('abc')]);
  });

  it('starts a new step after a pause or a new line', () => {
    let h = emptyHistory();
    h = recordChange(h, snap(''), 'a', 'type', 0);
    h = recordChange(h, snap('a'), 'ab', 'type', TYPING_PAUSE_MS + 10);
    h = recordChange(h, snap('ab'), 'ab\n', 'type', TYPING_PAUSE_MS + 20);
    expect(h.past.map((s) => s.text)).toEqual(['', 'a', 'ab']);
  });

  it('keeps each command a step of its own', () => {
    let h = emptyHistory();
    h = recordChange(h, snap(''), 'word', 'type', 0);
    h = recordChange(h, snap('word'), '**word**', 'command', 10);
    h = recordChange(h, snap('**word**'), '**word** more', 'type', 20);
    expect(h.past.map((s) => s.text)).toEqual(['', 'word', '**word**']);
  });

  it('redoes what was undone, and forgets it once something new is typed', () => {
    let h = emptyHistory();
    h = recordChange(h, snap(''), 'one', 'command', 0);
    const undone = undoStep(h, snap('one'))!;
    const redone = redoStep(undone.history, undone.show)!;
    expect(redone.show).toEqual(snap('one'));
    expect(redone.history.past).toEqual([snap('')]);
    const typed = recordChange(undone.history, undone.show, 'other', 'type', 5000);
    expect(typed.future).toEqual([]);
    expect(redoStep(typed, snap('other'))).toBeNull();
  });

  it('has nothing to undo or redo at first, and ignores changes that change nothing', () => {
    const h = emptyHistory();
    expect(undoStep(h, snap('x'))).toBeNull();
    expect(redoStep(h, snap('x'))).toBeNull();
    expect(recordChange(h, snap('x'), 'x', 'command', 0)).toBe(h);
  });

  it(`keeps only the last ${HISTORY_LIMIT} steps`, () => {
    let h = emptyHistory();
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) h = recordChange(h, snap(String(i)), String(i + 1), 'command', i);
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    expect(h.past[0].text).toBe('5');
  });
});
