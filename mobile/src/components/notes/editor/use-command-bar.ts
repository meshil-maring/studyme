import { useEffect, useRef, useState } from 'react';
import { Keyboard } from 'react-native';

import { useRecentCommands } from '@/components/notes/editor/use-recent-commands';
import type { RichTextEditor } from '@/components/ui/rich-text-input';
import { toast } from '@/lib/dialogs';
import { menuForTyped, type EditorCommand, type MenuKey } from '@/lib/editor-commands';
import { editNote } from '@/lib/note-tables';

/**
 * The keyboard toolbar's menus ( /  \  <  >  @  + ) over a text being written: the note's page, and
 * a text box on the native handwriting page. Which menu is open, where its key is, a key's sign typed
 * in the text to open its menu ("/", "\\", "<", ">", "@"), and carrying out the command picked.
 */
export function useCommandBar({
  editor,
  onAction,
  unavailable,
}: {
  editor: RichTextEditor;
  /** A command that opens something (a picker, the camera, the pens…) rather than changing the text. */
  onAction: (command: EditorCommand) => void;
  /** Ids of commands that can't be used here: their menus show them as coming soon. */
  unavailable?: ReadonlySet<string>;
}) {
  const [open, setOpen] = useState<MenuKey | null>(null);
  const [keyCenters, setKeyCenters] = useState<Partial<Record<MenuKey, number>>>({});
  // A sign ("/", "@"…) just typed at the start of a word opened its menu; a command picked from it
  // takes the sign away. The sign and its place in the text, or null.
  const typedSign = useRef<{ at: number; sign: string } | null>(null);
  const recent = useRecentCommands();

  function close() {
    setOpen(null);
    typedSign.current = null;
  }

  // The menus close with the keyboard (the back key, or tapping away from the text).
  useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidHide', () => {
      setOpen(null);
      typedSign.current = null;
    });
    return () => sub.remove();
  }, []);

  /**
   * Typing in the text. A menu's sign typed at the start of a line or after a space opens it, as "/"
   * does in other notes apps; typing on closes it again and keeps the sign ("a < b").
   */
  function type(text: string) {
    const before = editor.inputProps.value;
    editor.inputProps.onChangeText(text);
    // Where one character was put in, if that is all that changed. In a table's cell a space can
    // come with it: a cell doesn't keep one at its end until the next word is typed.
    let from = 0;
    while (from < before.length && before[from] === text[from]) from++;
    const added = text.length - before.length;
    const typed = (added === 1 || added === 2) && text.slice(from + added) === before.slice(from) ? text.slice(from, from + added) : '';
    const at = from + typed.search(/\S/);
    const menu = typed.trim().length === 1 && (at === 0 || /\s/.test(text[at - 1])) ? menuForTyped(text[at]) : null;
    if (menu) {
      typedSign.current = { at, sign: text[at] };
      setOpen(menu);
    } else if (typedSign.current !== null) {
      close();
    }
  }

  /** A command from a menu: it changes the text, or `onAction` opens what it adds. */
  function run(command: EditorCommand) {
    if (command.soon || unavailable?.has(command.id)) {
      toast(`${command.label} is coming soon`);
      return;
    }
    const typed = typedSign.current;
    close();
    recent.used(command.id);
    const { edit } = command;
    // The sign that opened the menu goes; the command then works where it was.
    if (edit || typed) {
      editor.run((text, selection) => {
        let now = { text, selection };
        if (typed && text[typed.at] === typed.sign) {
          const shift = (n: number) => (n > typed.at ? n - 1 : n);
          now = { text: text.slice(0, typed.at) + text.slice(typed.at + 1), selection: { start: shift(selection.start), end: shift(selection.end) } };
        }
        return edit ? editNote(now.text, now.selection, edit, command.inTable) : now;
      });
    }
    if (!edit) onAction(command);
  }

  return {
    /** The menu showing, if any. */
    open,
    close,
    /** A menu's key was pressed: its menu opens, or closes if it was open. */
    toggle: (key: MenuKey) => {
      typedSign.current = null;
      setOpen((now) => (now === key ? null : key));
    },
    /** Where each menu's key is across the screen, for pointing its menu at it. */
    keyCenters,
    keyCenter: (key: MenuKey, x: number) => setKeyCenters((prev) => (prev[key] === x ? prev : { ...prev, [key]: x })),
    type,
    run,
    /** The commands used last, newest first. */
    recent: recent.recent,
  };
}

export type CommandBar = ReturnType<typeof useCommandBar>;
