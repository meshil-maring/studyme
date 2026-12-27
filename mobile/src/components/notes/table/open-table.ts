// The table being worked in, whichever text box of the page it is in: only one is at a time, and the
// page can finish it without knowing which.

export type OpenTable = {
  /** Another table is worked in now. */
  leave: () => void;
  /** Done with it: the phone's keyboard goes too. */
  finish: () => void;
};

let open: OpenTable | null = null;

export function tableOpened(table: OpenTable) {
  if (open !== table) open?.leave();
  open = table;
}

export function tableClosed(table: OpenTable) {
  if (open === table) open = null;
}

/** For a tap on the page's blank space. Without a table being worked in it does nothing. */
export function finishTable() {
  open?.finish();
}
