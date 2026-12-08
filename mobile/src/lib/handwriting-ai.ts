// Typing out a handwritten note with the AI assistant (app/handwriting-ai.tsx). The server draws the
// pages as pictures for a model that reads them (backend/src/ai/handwriting-actions.ts), so the app
// sends the lines themselves: lighter first (no pen pressure, and only the points that shape a
// line), and a few pages at a time, within what the server takes in one request.

import { hasInk, lowestPoint, PAGE_HEIGHT, serializeInk, serializeSheets, type Ink } from '@/lib/ink';
import { bodyWithoutTitle } from '@/lib/notes';

/** exact = word for word, as written; tidy = a tidy study note of what was written, nothing added. */
export type HandwritingStyle = 'exact' | 'tidy';

/** How far a lighter line may stray from the line drawn, in page units (the page is 1000 wide): too little to see. */
const TOLERANCE = 0.75;

// One request's worth: the server takes up to 1,500,000 characters and 16 pictures (a picture is
// about 1100 page units of writing), so a part has at most
/** …this many pages, */
export const PART_PAGES = 4;
/** …this much writing, top to bottom, on its pages together (a longer page goes on its own), */
export const PART_HEIGHT = 3 * PAGE_HEIGHT;
/** …and this many characters. */
export const PART_CHARS = 900_000;

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * A line (x, y, x, y, …) with the points that hardly change its shape left out: none of the line
 * moves more than `tolerance` (Ramer–Douglas–Peucker). The first and last points always stay.
 */
export function simplifyPoints(p: number[], tolerance = TOLERANCE): number[] {
  const count = p.length / 2;
  if (count <= 2) return p;
  const keep = new Uint8Array(count);
  keep[0] = 1;
  keep[count - 1] = 1;
  const todo: [number, number][] = [[0, count - 1]];
  while (todo.length > 0) {
    const [a, b] = todo.pop()!;
    let farthest = tolerance;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = distanceToSegment(p[2 * i], p[2 * i + 1], p[2 * a], p[2 * a + 1], p[2 * b], p[2 * b + 1]);
      if (d > farthest) {
        farthest = d;
        at = i;
      }
    }
    if (at >= 0) {
      keep[at] = 1;
      todo.push([a, at], [at, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < count; i++) if (keep[i]) out.push(p[2 * i], p[2 * i + 1]);
  return out;
}

/** A page as the AI needs it: whole page units, no pen pressure, and fewer points on each line. */
export function lighterPage(ink: Ink): Ink {
  return {
    ...ink,
    strokes: ink.strokes.map(({ c, w, h, p }) => ({ c, w, ...(h ? { h } : {}), p: simplifyPoints(p.map((n) => Math.round(n))) })),
  };
}

/** One request's worth of a note: some of its pages, as a handwritten note saves them, and the number of the first. */
export type HandwritingPart = { ink: string; firstPage: number; pages: number };

/**
 * The note's pages in parts the server takes in one request (PART_PAGES, PART_HEIGHT, PART_CHARS):
 * a page bigger than that goes on its own. Blank pages go along with the others, so every page
 * keeps its number (the server skips them), but a part with only blank pages isn't sent. None for
 * a note with nothing written.
 */
export function handwritingParts(sheets: Ink[]): HandwritingPart[] {
  const parts: HandwritingPart[] = [];
  let part: { pages: Ink[]; first: number; height: number; chars: number } | null = null;
  const finish = () => {
    if (part?.pages.some(hasInk)) parts.push({ ink: serializeSheets(part.pages), firstPage: part.first, pages: part.pages.length });
    part = null;
  };
  sheets.forEach((sheet, i) => {
    const page = lighterPage(sheet);
    const height = hasInk(page) ? Math.min(page.height, lowestPoint(page)) : 0;
    const chars = serializeInk(page).length;
    if (part && (part.pages.length >= PART_PAGES || part.height + height > PART_HEIGHT || part.chars + chars > PART_CHARS)) finish();
    part ??= { pages: [], first: i + 1, height: 0, chars: 0 };
    part.pages.push(page);
    part.height += height;
    part.chars += chars;
  });
  finish();
  return parts;
}

/** The pages a part has, for "Reading pages 3–4 of 7…". */
export const partPages = (part: HandwritingPart) =>
  part.pages === 1 ? `page ${part.firstPage}` : `pages ${part.firstPage}–${part.firstPage + part.pages - 1}`;

/** The typed note from what each part gave, without the note's title at the top (it is shown above the note). */
export function joinParts(typed: string[], title: string): string {
  return bodyWithoutTitle(
    typed
      .map((text) => text.trim())
      .filter(Boolean)
      .join('\n\n'),
    title,
  ).trim();
}

/** How many words the AI couldn't read: it writes [?] in their place. */
export const unreadWords = (text: string) => text.match(/\[\?\]/g)?.length ?? 0;
