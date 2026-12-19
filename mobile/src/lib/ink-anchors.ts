// Handwritten notes tied to words in the text: select "Processing:" in the textbook reader, pick
// "Write by hand", and the page you write on belongs to those words. The page's key is
// "s:<slug>" (with "~2", "~3"… when the same words come again later), and its title is the words
// as picked; the reader finds them again in the note's text to put a small number after them and
// the writing under the paragraph, or after the sentence. Words that are no longer in the note
// leave their writing at the end of the chapter.
import { normalizeWord, selectionWords } from '@/lib/selection';
import { pageSlug, type Textbook, type TextbookNode } from '@/lib/textbook';
import type { Span } from '@/lib/rich-text';

export const ANCHOR_PREFIX = 's:';

export const isAnchorPage = (page: string) => page.startsWith(ANCHOR_PREFIX);

/** A run of text that notes can be tied to: a paragraph or a list item, in reading order. */
export type TextBlock = { spans: Span[]; text: string };

/** Where a note's words are in a block (from the start of their first word to just after them), and the end of their sentence. */
export type PlacedAnchor = { page: string; title: string; start: number; end: number; sentenceEnd: number };

/** The text of a block as the reader joins it (offsets into this place the number). */
export const blockText = (spans: Span[]) => spans.map((s) => s.text).join('');

/** The blocks of the chapter in reading order. */
export function textBlocks(book: Textbook): TextBlock[] {
  const out: TextBlock[] = [];
  const visit = (nodes: TextbookNode[]) => {
    for (const node of nodes) {
      if (node.kind === 'paragraph') out.push({ spans: node.spans, text: blockText(node.spans) });
      else if (node.kind === 'list') for (const item of node.items) out.push({ spans: item, text: blockText(item) });
      else if (node.kind === 'env' || node.kind === 'box') visit(node.children);
    }
  };
  visit(book.nodes);
  return out;
}

type Token = { norm: string; start: number; end: number };

function tokens(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(/\S+/g)) {
    const norm = normalizeWord(m[0]);
    if (norm) out.push({ norm, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

type Match = { block: number; first: number; start: number; end: number };

/** Every place the words are found, in reading order. A match can start or end part way through a word. */
function findAll(blocks: TextBlock[], words: string[]): Match[] {
  const out: Match[] = [];
  if (words.length === 0) return out;
  blocks.forEach((block, b) => {
    const toks = tokens(block.text);
    for (let at = 0; at + words.length <= toks.length; at++) {
      const last = toks[at + words.length - 1];
      const ok =
        words.length === 1
          ? toks[at].norm.includes(words[0])
          : toks[at].norm.endsWith(words[0]) &&
            last.norm.startsWith(words[words.length - 1]) &&
            words.slice(1, -1).every((w, k) => toks[at + 1 + k].norm === w);
      if (ok) out.push({ block: b, first: at, start: toks[at].start, end: last.end });
    }
  });
  return out;
}

/** The words as a title: on one line, without a list number picked up at the start. */
export function anchorTitle(quote: string): string {
  return quote
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\(?\d{1,3}[.)]\s+/, '');
}

const occurrenceOf = (page: string) => Number(/~(\d+)$/.exec(page)?.[1] ?? 1);

/**
 * The page key for words picked in block `block`, starting about `wordOffset` words into it
 * (the nearest match there is taken); null if the words aren't found in that block.
 */
export function anchorPage(blocks: TextBlock[], block: number, quote: string, wordOffset: number): string | null {
  const title = anchorTitle(quote);
  const words = selectionWords(title);
  const slug = pageSlug(title);
  if (!slug) return null;
  const all = findAll(blocks, words);
  let best = -1;
  all.forEach((m, i) => {
    if (m.block !== block) return;
    if (best === -1 || Math.abs(m.first - wordOffset) < Math.abs(all[best].first - wordOffset)) best = i;
  });
  if (best === -1) return null;
  return `${ANCHOR_PREFIX}${slug}${best > 0 ? `~${best + 1}` : ''}`;
}

/** Where each note tied to words goes, by block (its spans), and the ones whose words are gone. */
export function placeAnchors(
  blocks: TextBlock[],
  anchors: { page: string; title: string }[],
): { placed: Map<Span[], PlacedAnchor[]>; missing: string[] } {
  const placed = new Map<Span[], PlacedAnchor[]>();
  const missing: string[] = [];
  for (const { page, title } of anchors) {
    const match = findAll(blocks, selectionWords(anchorTitle(title)))[occurrenceOf(page) - 1];
    if (!match) {
      missing.push(page);
      continue;
    }
    const block = blocks[match.block];
    // The sentence ends at the first ".", "!" or "?" before a space (or the block's end) from here on.
    const stop = /[.!?](?=\s|$)/g;
    stop.lastIndex = Math.max(0, match.end - 1);
    const found = stop.exec(block.text);
    const list = placed.get(block.spans) ?? [];
    list.push({ page, title, start: match.start, end: match.end, sentenceEnd: found ? found.index + 1 : block.text.length });
    placed.set(block.spans, list.sort((a, b) => a.end - b.end));
  }
  return { placed, missing };
}

/**
 * The pages with writing in reading order: each heading, then the notes in the text under it
 * (a question's own page before the words tied in it), so they can be numbered 1, 2, 3.
 */
export function readingOrder(book: Textbook, placed: Map<Span[], PlacedAnchor[]>): string[] {
  const out: string[] = [];
  const add = (spans: Span[]) => {
    for (const a of placed.get(spans) ?? []) out.push(a.page);
  };
  const visit = (nodes: TextbookNode[]) => {
    for (const node of nodes) {
      if (node.kind === 'heading' && node.page) out.push(node.page);
      else if (node.kind === 'paragraph') {
        if (node.page) out.push(node.page);
        add(node.spans);
      } else if (node.kind === 'list') {
        node.items.forEach((item, i) => {
          const page = node.pages?.[i];
          if (page) out.push(page);
          add(item);
        });
      } else if (node.kind === 'env') {
        if (node.page) out.push(node.page);
        visit(node.children);
      } else if (node.kind === 'box') visit(node.children);
    }
  };
  visit(book.nodes);
  return out;
}

/** The spans from offset `from` to `to` of the block's text; a formula goes with the side it starts on. */
export function sliceSpans(spans: Span[], from: number, to: number): Span[] {
  const out: Span[] = [];
  const total = blockText(spans).length;
  let at = 0;
  for (const span of spans) {
    const start = at;
    const end = at + span.text.length;
    at = end;
    if (span.math !== undefined) {
      if (start >= from && start < to) out.push(span);
      continue;
    }
    // A mark ("{#…}") has no text: it goes with the words after it, or at the very end with the last piece.
    if (span.mark) {
      if (start >= from && (start < to || to === total)) out.push(span);
      continue;
    }
    const a = Math.max(start, from);
    const b = Math.min(end, to);
    if (b > a) out.push({ ...span, text: span.text.slice(a - start, b - start) });
  }
  return out;
}
