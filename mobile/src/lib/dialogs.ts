// The app's own pop-ups, in place of the browser's and the phone's: a question (lib/confirm.ts), a
// message to close, and a short notice that goes away by itself. Anything can open one, also code
// outside a screen (services/ai-api.ts); components/ui/dialog-host.tsx, once in the root layout, draws
// them over whatever is showing.
import { useSyncExternalStore } from 'react';

/** Sets the icon and colours: danger loses something, question doesn't; problem and done only tell. */
export type DialogKind = 'danger' | 'question' | 'problem' | 'done';

export type Dialog = {
  id: number;
  kind: DialogKind;
  title: string;
  message: string;
  /** The button that says yes, or closes a message. */
  okLabel: string;
  /** Null for a message: there is nothing to say no to. */
  cancelLabel: string | null;
};

export type Toast = { id: number; message: string };

type Open = Dialog & { resolve: (yes: boolean) => void };

/** One shows at a time; the others wait their turn. */
let open: Open[] = [];
let toastNow: Toast | null = null;
let lastId = 0;
const listeners = new Set<() => void>();

function changed() {
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Shows a pop-up; true when the student says yes, false for Cancel, Back or a tap outside it. */
export function openDialog(dialog: Omit<Dialog, 'id'>): Promise<boolean> {
  return new Promise((resolve) => {
    open = [...open, { ...dialog, id: ++lastId, resolve }];
    changed();
  });
}

export function answerDialog(id: number, yes: boolean) {
  const dialog = open.find((d) => d.id === id);
  if (!dialog) return; // answered already, e.g. a double tap
  open = open.filter((d) => d !== dialog);
  changed();
  dialog.resolve(yes);
}

/** A message the student closes: what went wrong, or (`done`) how something turned out. */
export function tell(title: string, message: string, kind: 'problem' | 'done' = 'problem') {
  void openDialog({ kind, title, message, okLabel: 'OK', cancelLabel: null });
}

/** A few words that go away by themselves, e.g. "Copied". A new one takes the place of the last. */
export function toast(message: string) {
  toastNow = { id: ++lastId, message };
  changed();
}

export function closeToast(id: number) {
  if (toastNow?.id !== id) return;
  toastNow = null;
  changed();
}

const getDialog = (): Dialog | null => open[0] ?? null;
const getToast = () => toastNow;

export const useDialog = () => useSyncExternalStore(subscribe, getDialog, getDialog);
export const useToast = () => useSyncExternalStore(subscribe, getToast, getToast);
