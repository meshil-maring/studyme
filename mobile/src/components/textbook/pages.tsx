// Handwriting pages in the textbook reader. Each heading, question ("Q1. …") and exercise has its
// own page, and so do words picked in the text (lib/ink-anchors.ts): select them and pick "Write by
// hand". A place with writing gets a small raised number (tap it to open the page), and the writing
// shows under its paragraph or after its sentence (a reading setting), labelled with that number.
import { createContext, useContext } from 'react';

import type { Handwriting } from '@/lib/ink';
import type { PlacedAnchor } from '@/lib/ink-anchors';
import type { Span } from '@/lib/rich-text';

export type PagesContextValue = {
  /** Keys of the pages that have writing on them. */
  written: ReadonlySet<string>;
  /** Writing to show with the text, by page key. */
  ink: ReadonlyMap<string, Handwriting>;
  /** Pages with writing, numbered 1, 2, 3… in reading order, for their markers. */
  numbers: ReadonlyMap<string, number>;
  /** Notes tied to words, by the block (its spans) they are in. */
  placed: ReadonlyMap<Span[], PlacedAnchor[]>;
  /** Each block's place in reading order (data-block, for finding picked words again). */
  blockIndex: ReadonlyMap<Span[], number>;
  /** Writing tied to words goes under their paragraph, or straight after their sentence. */
  inkPlace: 'paragraph' | 'sentence';
  /** Opens a page; null when the reader isn't given a way to (nothing is shown then). */
  open: ((page: string, title: string) => void) | null;
};

export const PagesContext = createContext<PagesContextValue>({
  written: new Set(),
  ink: new Map(),
  numbers: new Map(),
  placed: new Map(),
  blockIndex: new Map(),
  inkPlace: 'paragraph',
  open: null,
});

/**
 * The small raised number after a heading, question, exercise or words with handwritten notes, so
 * they can be found while reading (it is the same number as on the writing). Tap it to open them.
 */
export function PageMarker({ page, title }: { page: string | null | undefined; title: string }) {
  const { numbers, open } = useContext(PagesContext);
  const n = page ? numbers.get(page) : undefined;
  if (!page || n === undefined || !open) return null;
  return (
    <sup className="tb-note-mark">
      <button
        type="button"
        aria-label={`Your handwritten notes ${n}, for ${title}`}
        title="Your handwritten notes"
        onClick={(e) => {
          e.stopPropagation();
          open(page, title);
        }}
      >
        {n}
      </button>
    </sup>
  );
}

/** The handwriting for a heading, question or words, shown in the text with its number. Tap it to keep writing. */
export function PageInk({ page, title }: { page: string | null | undefined; title: string }) {
  const { ink, numbers, open } = useContext(PagesContext);
  const writing = page ? ink.get(page) : undefined;
  if (!page || !writing || writing.sheets.length === 0) return null;
  const n = numbers.get(page);
  const label = (
    <span className="tb-ink-label">
      {n !== undefined ? <span className="tb-ink-num">{n}</span> : null}
      <span className="tb-ink-for">Notes · {title}</span>
    </span>
  );
  const pictures = writing.sheets.map((sheet, i) => (
    <img key={i} src={sheet.uri} alt="" style={{ aspectRatio: String(sheet.ratio) }} />
  ));
  return open ? (
    <button
      type="button"
      className="tb-ink"
      aria-label={`Your handwritten notes${n !== undefined ? ` ${n}` : ''} for ${title}. Edit`}
      onClick={(e) => {
        e.stopPropagation();
        open(page, title);
      }}
    >
      {label}
      {pictures}
    </button>
  ) : (
    <div className="tb-ink" role="img" aria-label={`Your handwritten notes for ${title}`}>
      {label}
      {pictures}
    </div>
  );
}
