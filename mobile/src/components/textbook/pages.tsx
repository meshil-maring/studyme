// Handwriting pages in the textbook reader: each heading, question ("Q1. …") and exercise has
// its own page to write on. Select text and pick "Write by hand" to open the page it belongs to
// (the elements carry data-page and data-page-title for that); writing already done shows in the
// text, and tapping it opens the page again.
import { createContext, useContext } from 'react';

import type { Handwriting } from '@/lib/ink';

export type PagesContextValue = {
  /** Keys of the pages that have writing on them. */
  written: ReadonlySet<string>;
  /** Writing to show with the text, by page key. */
  ink: ReadonlyMap<string, Handwriting>;
  /** Opens a page; null when the reader isn't given a way to (nothing is shown then). */
  open: ((page: string, title: string) => void) | null;
};

export const PagesContext = createContext<PagesContextValue>({ written: new Set(), ink: new Map(), open: null });

/** The handwriting for a heading or question, shown in the text. Tap it to keep writing. */
export function PageInk({ page, title }: { page: string | null | undefined; title: string }) {
  const { ink, open } = useContext(PagesContext);
  const writing = page ? ink.get(page) : undefined;
  if (!page || !writing || writing.sheets.length === 0) return null;
  const pictures = writing.sheets.map((sheet, i) => (
    <img key={i} src={sheet.uri} alt="" style={{ aspectRatio: String(sheet.ratio) }} />
  ));
  return open ? (
    <button
      type="button"
      className="tb-ink"
      aria-label={`Your handwriting for ${title}. Edit`}
      onClick={(e) => {
        e.stopPropagation();
        open(page, title);
      }}
    >
      {pictures}
    </button>
  ) : (
    <div className="tb-ink" role="img" aria-label={`Your handwriting for ${title}`}>
      {pictures}
    </div>
  );
}
