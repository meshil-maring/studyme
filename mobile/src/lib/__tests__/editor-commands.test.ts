import { commandById, COMMANDS, MENUS, menuSections, readRecent, RECENT_MAX, withRecent } from '@/lib/editor-commands';

describe('editor commands', () => {
  it('has the toolbar menus in order, each with commands', () => {
    expect(MENUS.map((m) => m.glyph)).toEqual(['/', '\\', '<', '>', '@', '+']);
    for (const menu of MENUS) expect(menuSections(menu.key).length).toBeGreaterThan(0);
  });

  it('lists the formatting menu under its headings', () => {
    expect(menuSections('format').map((s) => [s.title, s.commands.map((c) => c.label)])).toEqual([
      ['Headings', ['Heading 1', 'Heading 2', 'Heading 3', 'Heading 4']],
      ['Text styling', ['Bold', 'Italic', 'Underline', 'Strikethrough', 'Mark (Highlight)', 'Note block']],
    ]);
  });

  it('keeps attachments apart from what goes into the text', () => {
    expect(menuSections('attach').flatMap((s) => s.commands).every((c) => c.action && !c.edit)).toBe(true);
    expect(menuSections('insert').flatMap((s) => s.commands.map((c) => c.label))).toEqual(['Link to a note', 'Mark this place', 'Plugins']);
  });

  it('has indent and alignment together under <, and the blocks under >', () => {
    expect(MENUS.find((m) => m.glyph === '<')).toMatchObject({ key: 'layout', label: 'Indent and alignment' });
    expect(menuSections('layout').map((s) => [s.title, s.commands.map((c) => c.label)])).toEqual([
      ['Indent', ['Increase indent', 'Decrease indent']],
      ['Alignment', ['Align left', 'Align center', 'Align right']],
    ]);
    expect(MENUS.find((m) => m.glyph === '>')).toMatchObject({ key: 'blocks', label: 'Blocks' });
    expect(menuSections('blocks').map((s) => [s.title, s.commands.map((c) => c.label)])).toEqual([
      ['Lines and tables', ['Divider', 'Table']],
      ['Boxes', ['Advantages box', 'Limitations box']],
    ]);
  });

  it('gives every command an id of its own, a tile, and something to do', () => {
    expect(new Set(COMMANDS.map((c) => c.id)).size).toBe(COMMANDS.length);
    for (const c of COMMANDS) {
      expect(Boolean(c.glyph) || Boolean(c.icon)).toBe(true);
      expect(Boolean(c.edit) || Boolean(c.action)).toBe(true);
    }
  });

  it('formats the text it is given', () => {
    expect(commandById('h2')!.edit!('Title', { start: 2, end: 2 }).text).toBe('## Title');
    expect(commandById('bold')!.edit!('a word', { start: 2, end: 6 }).text).toBe('a **word**');
    expect(commandById('todo')!.edit!('milk', { start: 0, end: 0 }).text).toBe('- [ ] milk');
    expect(commandById('align-center')!.edit!('Title', { start: 0, end: 0 }).text).toBe(':::center\nTitle\n:::');
  });

  it(`keeps the last ${RECENT_MAX} commands used, newest first, each once`, () => {
    let recent: string[] = [];
    for (const id of ['bold', 'h1', 'italic', 'bold', 'todo', 'table', 'photos']) recent = withRecent(recent, id);
    expect(recent).toEqual(['photos', 'table', 'todo', 'bold', 'italic']);
  });

  it('leaves out commands that are not available yet, or unknown', () => {
    expect(withRecent(['bold'], 'video')).toEqual(['bold']);
    expect(withRecent(['bold'], 'nope')).toEqual(['bold']);
  });

  it('reads saved recent commands, dropping ones that no longer exist', () => {
    expect(readRecent(JSON.stringify(['h1', 'gone', 'scan', 'bold']))).toEqual(['h1', 'bold']);
    expect(readRecent('not json')).toEqual([]);
    expect(readRecent(null)).toEqual([]);
  });
});
