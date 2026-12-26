import { useEffect, useRef, useState } from 'react';
import { Keyboard } from 'react-native';

import { useRecentCommands } from '@/components/notes/editor/use-recent-commands';
import type { RichTextEditor } from '@/components/ui/rich-text-input';
import { toast } from '@/lib/dialogs';
import type { EditorCommand, MenuKey } from '@/lib/editor-commands';

/**
 * The keyboard toolbar's menus ( /  \  <  >  @  + ) over a text being written: the note's page, and
 * a text box on the native handwriting page. Which menu is open, where its key is, a "/" typed to
 * open the formatting menu, and carrying out the command picked.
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
  // A "/" just typed at the start of a word opened the formatting menu; a command picked from it
  // takes the "/" away. Its place in the text, or null.
  const slashAt = useRef<number | null>(null);
  const recent = useRecentCommands();

  function close() {
    setOpen(null);
    slashAt.current = null;
  }

  // The menus close with the keyboard (the back key, or tapping away from the text).
  useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidHide', () => {
      setOpen(null);
      slashAt.current = null;
    });
    return () => sub.remove();
  }, []);

  /**
   * Typing in the text. A "/" typed at the start of a line or after a space opens the formatting
   * menu, as in other notes apps; typing on closes it again.
   */
  function type(text: string) {
    const before = editor.inputProps.value;
    editor.inputProps.onChangeText(text);
    // Where one character was put in, if that is all that changed.
    let at = 0;
    while (at < before.length && before[at] === text[at]) at++;
    const oneTyped = text.length === before.length + 1 && text.slice(at + 1) === before.slice(at);
    if (oneTyped && text[at] === '/' && (at === 0 || /\s/.test(text[at - 1]))) {
      slashAt.current = at;
      setOpen('format');
    } else if (slashAt.current !== null) {
      close();
    }
  }

  /** A command from a menu: it changes the text, or `onAction` opens what it adds. */
  function run(command: EditorCommand) {
    if (command.soon || unavailable?.has(command.id)) {
      toast(`${command.label} is coming soon`);
      return;
    }
    const slash = slashAt.current;
    close();
    recent.used(command.id);
    const edit = command.edit;
    if (!edit) {
      onAction(command);
      return;
    }
    editor.run((text, selection) => {
      // The "/" that opened the menu goes; the command then works where it was.
      if (slash === null || text[slash] !== '/') return edit(text, selection);
      const shift = (n: number) => (n > slash ? n - 1 : n);
      return edit(text.slice(0, slash) + text.slice(slash + 1), { start: shift(selection.start), end: shift(selection.end) });
    });
  }

  return {
    /** The menu showing, if any. */
    open,
    close,
    /** A menu's key was pressed: its menu opens, or closes if it was open. */
    toggle: (key: MenuKey) => {
      slashAt.current = null;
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
