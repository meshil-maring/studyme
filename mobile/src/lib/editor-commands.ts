// Every command of the note editor's keyboard toolbar, in one list: which of the toolbar's menus it
// is in, what it is called, how its tile looks, and what it does. The toolbar and its menus only
// show these; changing the text is done by the functions in rich-text.ts, which know nothing of
// the screen.
//
//   /  Text formatting     \  Lists     <  Indent     >  Alignment     @  Insert     +  Attach

import type MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps } from 'react';

import { markAtCursor } from '@/lib/marks';
import type { InTable } from '@/lib/note-tables';
import {
  CHECK_PREFIX,
  indentLines,
  insertBox,
  insertDivider,
  insertTable,
  setAlignment,
  toggleLinePrefix,
  wrapSelection,
  type Edit,
  type Selection,
} from '@/lib/rich-text';

export type CommandIcon = ComponentProps<typeof MaterialCommunityIcons>['name'];

/** The toolbar's six menus. */
export type MenuKey = 'format' | 'list' | 'layout' | 'blocks' | 'insert' | 'attach';

/** The colour of a command's tile, by what kind of thing it does. */
export type TileTone = 'amber' | 'neutral' | 'yellow' | 'green' | 'blue' | 'purple' | 'red';

/**
 * Commands the screen carries out itself (they open a picker, the camera, the handwriting page…),
 * rather than changing the text.
 */
export type CommandAction = 'link' | 'photos' | 'camera' | 'video' | 'doodle' | 'file' | 'scan' | 'record' | 'voice' | 'plugins';

export type EditorCommand = {
  id: string;
  menu: MenuKey;
  /** The heading it is listed under in its menu. */
  section: string;
  label: string;
  tone: TileTone;
  /** What its tile shows: a few letters ("H1", "B"), styled like what they do… */
  glyph?: { text: string; look?: 'bold' | 'italic' | 'underline' | 'strike' };
  /** …or an icon. */
  icon?: CommandIcon;
  /** How it changes the text and the selection in it. */
  edit?: (text: string, selection: Selection) => Edit;
  /** What it does with the cursor in a table's cell; without one, it can't be used there. */
  inTable?: InTable;
  action?: CommandAction;
  /** Shown, but not available yet. */
  soon?: boolean;
};

/** Keys of a computer's keyboard that work in the web's text box: undo and redo, styles, and Escape. */
export type EditorShortcut = 'undo' | 'redo' | 'bold' | 'italic' | 'underline' | 'escape';

export type EditorMenu = { key: MenuKey; glyph: string; label: string };

/** The menus in the toolbar's order, with the key each one's button shows. */
export const MENUS: EditorMenu[] = [
  { key: 'format', glyph: '/', label: 'Text formatting' },
  { key: 'list', glyph: '\\', label: 'Lists' },
  { key: 'layout', glyph: '<', label: 'Indent and alignment' },
  { key: 'blocks', glyph: '>', label: 'Blocks' },
  { key: 'insert', glyph: '@', label: 'Insert' },
  { key: 'attach', glyph: '+', label: 'Attach' },
];

/**
 * The menu a character opens when it is typed at the start of a word: its key's own sign. Not "+",
 * which notes use as it is ("a + b", "+ 5").
 */
export const menuForTyped = (typed: string): MenuKey | null =>
  MENUS.find((menu) => menu.glyph === typed && menu.key !== 'attach')?.key ?? null;

const heading = (level: 1 | 2 | 3 | 4): EditorCommand => ({
  id: `h${level}`,
  menu: 'format',
  section: 'Headings',
  label: `Heading ${level}`,
  tone: 'amber',
  glyph: { text: `H${level}` },
  edit: (t, s) => toggleLinePrefix(t, s, `${'#'.repeat(level)} ` as '# '),
});

export const COMMANDS: EditorCommand[] = [
  // /  Text formatting
  heading(1),
  heading(2),
  heading(3),
  heading(4),
  { id: 'bold', menu: 'format', section: 'Text styling', label: 'Bold', tone: 'neutral', glyph: { text: 'B', look: 'bold' }, inTable: 'style', edit: (t, s) => wrapSelection(t, s, '**') },
  { id: 'italic', menu: 'format', section: 'Text styling', label: 'Italic', tone: 'neutral', glyph: { text: 'I', look: 'italic' }, inTable: 'style', edit: (t, s) => wrapSelection(t, s, '*') },
  { id: 'underline', menu: 'format', section: 'Text styling', label: 'Underline', tone: 'neutral', glyph: { text: 'U', look: 'underline' }, inTable: 'style', edit: (t, s) => wrapSelection(t, s, '__') },
  { id: 'strike', menu: 'format', section: 'Text styling', label: 'Strikethrough', tone: 'neutral', glyph: { text: 'S', look: 'strike' }, inTable: 'style', edit: (t, s) => wrapSelection(t, s, '~~') },
  { id: 'highlight', menu: 'format', section: 'Text styling', label: 'Mark (Highlight)', tone: 'yellow', icon: 'marker', inTable: 'style', edit: (t, s) => wrapSelection(t, s, '==') },
  { id: 'note-block', menu: 'format', section: 'Text styling', label: 'Note block', tone: 'purple', icon: 'card-text-outline', inTable: 'below', edit: (t, s) => insertBox(t, s, 'note') },

  // \  Lists
  { id: 'bullets', menu: 'list', section: 'Lists', label: 'Bulleted list', tone: 'green', icon: 'format-list-bulleted', edit: (t, s) => toggleLinePrefix(t, s, '- ') },
  { id: 'numbers', menu: 'list', section: 'Lists', label: 'Numbered list', tone: 'green', icon: 'format-list-numbered', edit: (t, s) => toggleLinePrefix(t, s, '1. ') },
  { id: 'letters', menu: 'list', section: 'Lists', label: 'Lettered list (A, B, C)', tone: 'green', icon: 'alphabetical-variant', edit: (t, s) => toggleLinePrefix(t, s, 'A. ') },
  { id: 'todo', menu: 'list', section: 'Lists', label: 'To-do list', tone: 'green', icon: 'checkbox-marked-outline', edit: (t, s) => toggleLinePrefix(t, s, CHECK_PREFIX) },

  // <  Indent and alignment
  { id: 'indent-more', menu: 'layout', section: 'Indent', label: 'Increase indent', tone: 'neutral', icon: 'format-indent-increase', edit: (t, s) => indentLines(t, s, 1) },
  { id: 'indent-less', menu: 'layout', section: 'Indent', label: 'Decrease indent', tone: 'neutral', icon: 'format-indent-decrease', edit: (t, s) => indentLines(t, s, -1) },
  { id: 'align-left', menu: 'layout', section: 'Alignment', label: 'Align left', tone: 'neutral', icon: 'format-align-left', inTable: 'left', edit: (t, s) => setAlignment(t, s, 'left') },
  { id: 'align-center', menu: 'layout', section: 'Alignment', label: 'Align center', tone: 'neutral', icon: 'format-align-center', inTable: 'center', edit: (t, s) => setAlignment(t, s, 'center') },
  { id: 'align-right', menu: 'layout', section: 'Alignment', label: 'Align right', tone: 'neutral', icon: 'format-align-right', inTable: 'right', edit: (t, s) => setAlignment(t, s, 'right') },

  // >  Blocks
  { id: 'divider', menu: 'blocks', section: 'Lines and tables', label: 'Divider', tone: 'neutral', icon: 'minus', inTable: 'below', edit: insertDivider },
  { id: 'table', menu: 'blocks', section: 'Lines and tables', label: 'Table', tone: 'blue', icon: 'table', inTable: 'below', edit: insertTable },
  { id: 'good-box', menu: 'blocks', section: 'Boxes', label: 'Advantages box', tone: 'green', icon: 'check-circle-outline', inTable: 'below', edit: (t, s) => insertBox(t, s, 'good') },
  { id: 'bad-box', menu: 'blocks', section: 'Boxes', label: 'Limitations box', tone: 'red', icon: 'close-circle-outline', inTable: 'below', edit: (t, s) => insertBox(t, s, 'bad') },

  // @  Insert
  { id: 'link', menu: 'insert', section: 'Links', label: 'Link to a note', tone: 'blue', icon: 'link-variant', action: 'link' },
  { id: 'mark', menu: 'insert', section: 'Links', label: 'Mark this place', tone: 'amber', icon: 'bookmark-outline', inTable: 'words', edit: markAtCursor },
  { id: 'plugins', menu: 'insert', section: 'More', label: 'Plugins', tone: 'neutral', icon: 'puzzle-outline', action: 'plugins', soon: true },

  // +  Attach
  { id: 'photos', menu: 'attach', section: 'Photos and video', label: 'Photos', tone: 'blue', icon: 'image-outline', action: 'photos' },
  { id: 'camera', menu: 'attach', section: 'Photos and video', label: 'Take photo', tone: 'blue', icon: 'camera-outline', action: 'camera' },
  { id: 'video', menu: 'attach', section: 'Photos and video', label: 'Take video', tone: 'red', icon: 'video-outline', action: 'video', soon: true },
  { id: 'doodle', menu: 'attach', section: 'Draw and files', label: 'Doodle', tone: 'green', icon: 'draw', action: 'doodle' },
  { id: 'file', menu: 'attach', section: 'Draw and files', label: 'File', tone: 'neutral', icon: 'paperclip', action: 'file' },
  { id: 'scan', menu: 'attach', section: 'Draw and files', label: 'Scan documents', tone: 'purple', icon: 'line-scan', action: 'scan', soon: true },
  { id: 'record', menu: 'attach', section: 'Sound', label: 'Record audio', tone: 'red', icon: 'microphone-outline', action: 'record' },
  { id: 'voice', menu: 'attach', section: 'Sound', label: 'Voice typing', tone: 'amber', icon: 'account-voice', action: 'voice' },
];

const BY_ID = new Map(COMMANDS.map((command) => [command.id, command]));

export const commandById = (id: string): EditorCommand | undefined => BY_ID.get(id);

/** A menu's commands, in their sections, in order. */
export function menuSections(menu: MenuKey): { title: string; commands: EditorCommand[] }[] {
  const sections: { title: string; commands: EditorCommand[] }[] = [];
  for (const command of COMMANDS) {
    if (command.menu !== menu) continue;
    const last = sections.at(-1);
    if (last && last.title === command.section) last.commands.push(command);
    else sections.push({ title: command.section, commands: [command] });
  }
  return sections;
}

/** How many recently used commands each menu shows. */
export const RECENT_MAX = 5;

/** The recently used commands after `id` was used: it first, each once, at most RECENT_MAX. */
export function withRecent(recent: readonly string[], id: string): string[] {
  const command = commandById(id);
  if (!command || command.soon) return [...recent];
  return [id, ...recent.filter((other) => other !== id)].slice(0, RECENT_MAX);
}

/** Recently used commands as saved (JSON), keeping only ones that still exist; [] when unreadable. */
export function readRecent(saved: string | null): string[] {
  if (!saved) return [];
  try {
    const list: unknown = JSON.parse(saved);
    if (!Array.isArray(list)) return [];
    return list.filter((id): id is string => typeof id === 'string' && Boolean(commandById(id)) && !commandById(id)!.soon).slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}
