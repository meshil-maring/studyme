// The textbook reader's page: toolbar with reading progress, the chapter, contents and reading
// controls (side columns on wide screens, a drawer and a panel on phones), and previous / next
// chapter at the end. Plain React DOM: it runs as part of the page on the web and inside the
// reader's web view on Android (textbook-reader.tsx).
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';

import { ChapterHeading, ICONS, MarkList, ReadingControls, TableOfContents } from '@/components/textbook/chrome';
import { ContentContext, FigureBlock, Nodes, type ContentContextValue } from '@/components/textbook/content';
import { PageInk, PagesContext, type PagesContextValue } from '@/components/textbook/pages';
import { TEXT_SCALES, TEXTBOOK_THEMES, type TextbookTheme } from '@/components/textbook/textbook-theme';
import {
  SELECTION_ACTIONS,
  type ReaderSelectionInfo,
  type SelectionAction,
  type TextbookPrefs,
  type TextbookReaderProps,
} from '@/components/textbook/types';
import { anchorPage, anchorTitle, placeAnchors, readingOrder, textBlocks, type TextBlock } from '@/lib/ink-anchors';
import { pickName } from '@/lib/note-path';
import { bookMarks, buildTextbook, notePages, parseChapterTitle, type TocEntry } from '@/lib/textbook';

/** The theme's tokens as CSS variables on the reader's root. */
function themeStyle(theme: TextbookTheme, scale: number): CSSProperties {
  const style: Record<string, string> = { '--tb-scale': String(scale) };
  for (const [name, value] of Object.entries(TEXTBOOK_THEMES[theme])) {
    style[`--tb-${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`] = value;
  }
  // The light / dark scheme for scrollbars and form controls.
  style.colorScheme = theme;
  return style as CSSProperties;
}

/** Room needed above the selection for the bar (the reader's toolbar is 50px). */
const SELBAR_ROOM = 120;

const icon = (path: ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {path}
  </svg>
);

/** How far down the page a section or mark has to be to count as the one being read. */
const READING_LINE = 96;

/** On the bar itself (it has to fit a phone's width); the others are under More. */
const SELBAR_MAIN: SelectionAction[] = ['highlight', 'flashcard', 'question', 'ai'];
const SELBAR_MORE: SelectionAction[] = SELECTION_ACTIONS.map(({ action }) => action).filter(
  (action) => !SELBAR_MAIN.includes(action),
);
const MORE_ICON = icon(
  <>
    <circle cx="5" cy="12" r="1" />
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
  </>,
);

/** The reader's own selection bar (on the web): a short label and an icon for each action. */
const SELBAR: Record<SelectionAction, { short: string; name: string; icon: ReactNode }> = {
  highlight: {
    short: 'Highlight',
    name: 'Highlight',
    icon: icon(
      <>
        <path d="m9 11-6 6v3h9l3-3" />
        <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
      </>,
    ),
  },
  flashcard: {
    short: 'Flashcard',
    name: 'Make flashcard',
    icon: icon(
      <>
        <rect x="3" y="7" width="14" height="12" rx="2" />
        <path d="M7 3h12a2 2 0 0 1 2 2v10" />
      </>,
    ),
  },
  question: {
    short: 'Question',
    name: 'Make question',
    icon: icon(
      <>
        <circle cx="12" cy="12" r="10" />
        <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
        <path d="M12 17h.01" />
      </>,
    ),
  },
  mark: {
    short: 'Mark',
    name: 'Mark this place',
    icon: icon(<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1z" />),
  },
  write: {
    short: 'Write',
    name: 'Write by hand',
    icon: icon(
      <>
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
      </>,
    ),
  },
  edit: {
    short: 'Edit',
    name: 'Edit text',
    icon: icon(
      <>
        <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
        <path d="M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4Z" />
      </>,
    ),
  },
  ai: {
    short: 'AI',
    name: 'Ask AI',
    icon: icon(
      <>
        <path d="M9.94 14.06 8.5 19l-1.44-4.94L2 12.5l5.06-1.44L8.5 6l1.44 5.06L15 12.5Z" />
        <path d="M18 3v4" />
        <path d="M20 5h-4" />
        <path d="M19 15v4" />
        <path d="M21 17h-4" />
      </>,
    ),
  },
  path: {
    short: 'Path',
    name: 'Copy path for AI',
    icon: icon(
      <>
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      </>,
    ),
  },
  copy: {
    short: 'Copy',
    name: 'Copy',
    icon: icon(
      <>
        <rect x="9" y="9" width="12" height="12" rx="2" />
        <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
      </>,
    ),
  },
};

/** A moment's glow on what was gone to, to show where it landed. */
function flash(target: HTMLElement) {
  target.classList.remove('tb-flash');
  void target.offsetWidth;
  target.classList.add('tb-flash');
  setTimeout(() => target.classList.remove('tb-flash'), 1600);
}

const countWords = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/**
 * The selection in the chapter's text, or null if nothing (or nothing in the chapter) is
 * selected: its text, how far through the chapter it starts (by words, leaving out the maths'
 * hidden copy for screen readers) and the section it is in.
 */
/** Text the reader adds around the note's own (maths for screen readers, list numbers, note numbers, writing, marks). */
const NOT_NOTE_TEXT = '.katex-mathml, .tb-li-num, .tb-note-mark, .tb-ink, .tb-mark';

/** The note's own text nodes under `root`. */
function textNodes(root: Node): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest(NOT_NOTE_TEXT) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) out.push(node as Text);
  return out;
}

/** How far through the chapter's words an element starts, 0–1 (as readSelection counts for a selection). */
function positionOf(root: HTMLElement | null, target: Element): number | null {
  const article = root?.querySelector('.tb-article');
  if (!article) return null;
  let before = 0;
  let total = 0;
  for (const node of textNodes(article)) {
    const words = countWords(node.data);
    total += words;
    if (target.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) before += words;
  }
  return total > 0 ? before / total : null;
}

/** Where the list of marks goes for a mark: its heading when it marks one, else the mark itself. */
const markTarget = (anchor: HTMLElement): HTMLElement => anchor.closest<HTMLElement>('.tb-h') ?? anchor;

/**
 * The handwriting page for picked words in a paragraph or list item (see lib/ink-anchors.ts):
 * the words as far as the end of the block they start in, and about where in it they start.
 */
function anchorFor(article: Element, range: Range, start: Element, blocks: TextBlock[]) {
  const blockEl = start.closest<HTMLElement>('[data-block]');
  if (!blockEl?.dataset.block) return null;
  const b = Number(blockEl.dataset.block);
  // A paragraph cut by handwriting is several elements.
  const pieces = [...article.querySelectorAll<HTMLElement>(`[data-block="${b}"]`)];
  const clipped = range.cloneRange();
  if (!pieces.some((p) => p.contains(range.endContainer))) {
    const last = pieces[pieces.length - 1];
    clipped.setEnd(last, last.childNodes.length);
  }
  let quote = '';
  let offset = 0;
  for (const node of pieces.flatMap(textNodes)) {
    const data = node.data;
    if (node === range.startContainer) offset += countWords(data.slice(0, range.startOffset));
    else if (range.comparePoint(node, 0) < 0) offset += countWords(data);
    if (!clipped.intersectsNode(node)) continue;
    const from = node === clipped.startContainer ? clipped.startOffset : 0;
    const to = node === clipped.endContainer ? clipped.endOffset : data.length;
    quote += data.slice(from, to);
  }
  const key = anchorPage(blocks, b, quote, offset);
  return key ? { key, title: anchorTitle(quote) } : null;
}

/** The selection, if it is text in the chapter itself (not in the toolbar, the contents or the rest of the app). */
function chapterSelection(root: HTMLElement | null): { article: Element; range: Range; text: string } | null {
  const selection = window.getSelection();
  const article = root?.querySelector('.tb-article');
  if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !article) return null;
  const range = selection.getRangeAt(0);
  const text = selection.toString().trim();
  return article.contains(range.commonAncestorContainer) && text ? { article, range, text } : null;
}

/**
 * iPhone and iPad, where every browser is Safari underneath. Their Copy / Look Up / Translate menu
 * for selected text can't be turned off. (iPadOS asks for sites as a Mac, but no Mac has a touch screen.)
 */
function onIPhoneOrIPad(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

function readSelection(root: HTMLElement | null, toc: TocEntry[], blocks: TextBlock[]): ReaderSelectionInfo | null {
  const picked = chapterSelection(root);
  if (!picked) return null;
  const { article, range, text } = picked;

  let before = 0;
  let total = 0;
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest(NOT_NOTE_TEXT) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const words = countWords(node.textContent ?? '');
    total += words;
    if (node === range.startContainer) before += countWords((node.textContent ?? '').slice(0, range.startOffset));
    else if (range.comparePoint(node, 0) < 0) before += words;
  }

  let section: string | null = null;
  for (const heading of article.querySelectorAll<HTMLElement>('[data-section]')) {
    if (range.comparePoint(heading, 0) > 0) break;
    section = toc.find((entry) => entry.id === heading.dataset.section)?.title ?? section;
  }

  // Its handwriting page: a heading's own; else the picked words' (in a paragraph or list item);
  // else the question or exercise it is in, or the last heading before it.
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const inHeading = start?.closest<HTMLElement>('.tb-h[data-page]');
  let page = inHeading ? null : start ? anchorFor(article, range, start, blocks) : null;
  if (!page) {
    let owner: HTMLElement | null = inHeading ?? start?.closest<HTMLElement>('[data-page]') ?? null;
    if (!owner || !article.contains(owner)) {
      owner = null;
      for (const heading of article.querySelectorAll<HTMLElement>('.tb-h[data-page]')) {
        if (range.comparePoint(heading, 0) > 0) break;
        owner = heading;
      }
    }
    page = owner?.dataset.page ? { key: owner.dataset.page, title: owner.dataset.pageTitle ?? '' } : null;
  }
  return { text, position: total > 0 ? before / total : null, section, page };
}

const call = (fn: ((...args: never[]) => unknown) | undefined, ...args: unknown[]) => {
  // Calls into the app may return a promise (on Android they cross the bridge); nothing waits for them.
  void (fn as ((...a: unknown[]) => unknown) | undefined)?.(...args);
};

export function TextbookView(props: TextbookReaderProps) {
  const { chapter, images, extraImages, appTheme, previous, next, focus = false } = props;
  const [prefs, setPrefs] = useState<TextbookPrefs>(props.prefs);
  const [active, setActive] = useState<string | null>(null);
  // The mark being read (by its number), and whether the list from the mark rail is open.
  const [activeMark, setActiveMark] = useState<number | null>(null);
  const [markList, setMarkList] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [panel, setPanel] = useState(false);
  const [zoom, setZoom] = useState<{ src: string; alt: string } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const progress = useRef<HTMLDivElement>(null);

  const theme: TextbookTheme = prefs.theme === 'app' ? appTheme : prefs.theme;
  const heading = useMemo(() => parseChapterTitle(chapter.title), [chapter.title]);
  // Parsing and numbering happen once per note text, not on every scroll or setting change.
  const book = useMemo(() => buildTextbook(chapter.body, { chapter: heading.number }), [chapter.body, heading.number]);
  const blocks = useMemo(() => textBlocks(book), [book]);
  // The marks ("{#…}", lib/marks.ts) the rail and the contents list, and the sections marked.
  const marks = useMemo(() => bookMarks(book), [book]);
  const markedSections = useMemo(
    () => new Set(book.nodes.flatMap((n) => (n.kind === 'heading' && n.spans.some((s) => s.mark) ? [n.id] : []))),
    [book],
  );

  const changePrefs = useCallback(
    (nextPrefs: TextbookPrefs) => {
      setPrefs(nextPrefs);
      call(props.onPrefsChange, nextPrefs);
    },
    [props.onPrefsChange],
  );

  const jump = useCallback((id: string) => {
    setDrawer(false);
    const target = scroller.current?.querySelector(`#${CSS.escape(id)}`);
    target?.scrollIntoView({ block: 'start' });
  }, []);

  // A section's mark, from the contents or the toolbar: the app puts it on the heading in the note
  // (or takes it off), as it does for "Mark this place" on selected words.
  const toggleSectionMark = useCallback(
    (id: string) => {
      const entry = book.toc.find((e) => e.id === id);
      const headingEl = scroller.current?.querySelector(`#${CSS.escape(id)}`);
      if (!entry) return;
      const position = headingEl ? positionOf(scroller.current, headingEl) : null;
      call(props.onSelectionAction, 'mark', { text: entry.title, position, section: entry.title, page: null, heading: true });
    },
    [book, props.onSelectionAction],
  );

  // The last mark gone to: at the end of the page it may not reach the reading line, but it's the one being read.
  const jumpedTo = useRef<number | null>(null);
  const jumpToMark = useCallback((index: number) => {
    setDrawer(false);
    setMarkList(false);
    const anchor = scroller.current?.querySelector<HTMLElement>(`#mark-${index}`);
    if (!anchor) return;
    // In a folded hint, solution or answer: unfold it first.
    for (let fold = anchor.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null) fold.open = true;
    const target = markTarget(anchor);
    jumpedTo.current = index;
    setActiveMark(index);
    target.scrollIntoView({ block: 'start' });
    flash(target);
  }, []);

  // Opened at a place (a path's section or mark, lib/note-path.ts), or a link in the note to one of
  // its sections ("[[#Causes]]"): gone to once the page is drawn. Each new key goes again.
  const jumpTo = props.jumpTo ?? null;
  const jumpedFor = useRef<number | null>(null);
  useEffect(() => {
    if (!jumpTo || jumpedFor.current === jumpTo.key) return;
    const frame = requestAnimationFrame(() => {
      jumpedFor.current = jumpTo.key;
      const mark = jumpTo.mark ? pickName(marks.map((m) => m.label), jumpTo.mark) : 'none';
      if (typeof mark === 'number') {
        jumpToMark(marks[mark].index);
        return;
      }
      if (!jumpTo.section) return;
      // The contents' sections (and questions) first, then any other heading.
      const headings = [
        ...book.toc.map((entry) => ({ id: entry.id, title: entry.title })),
        ...book.nodes.flatMap((n) => (n.kind === 'heading' && !book.toc.some((e) => e.id === n.id) ? [{ id: n.id, title: n.text }] : [])),
      ];
      const at = pickName(
        headings.map((h) => h.title),
        jumpTo.section,
      );
      if (at === 'none') {
        // No heading is called that: a mark may be ("[[#Causes]]" for a place marked "Causes").
        const named = pickName(
          marks.map((m) => m.label),
          jumpTo.section,
        );
        if (typeof named === 'number') jumpToMark(marks[named].index);
        return;
      }
      if (typeof at !== 'number') return;
      const target = scroller.current?.querySelector<HTMLElement>(`#${CSS.escape(headings[at].id)}`);
      if (!target) return;
      target.scrollIntoView({ block: 'start' });
      flash(target);
    });
    return () => cancelAnimationFrame(frame);
  }, [jumpTo, marks, book, jumpToMark]);

  // The rail's arrows: the next mark down the page, or back to the start of the one being read
  // (when it is above the reading line) or else the one before.
  const markPos = activeMark === null ? -1 : marks.findIndex((m) => m.index === activeMark);
  const stepMark = useCallback(
    (way: -1 | 1) => {
      if (way === 1) {
        const nextMark = marks[markPos + 1];
        if (nextMark) jumpToMark(nextMark.index);
        return;
      }
      const current = marks[markPos];
      if (!current) return;
      const el = scroller.current;
      const anchor = el?.querySelector<HTMLElement>(`#mark-${current.index}`);
      const top = anchor && el ? markTarget(anchor).getBoundingClientRect().top - el.getBoundingClientRect().top : 0;
      const back = top < READING_LINE - 44 ? current : marks[markPos - 1];
      if (back) jumpToMark(back.index);
    },
    [marks, markPos, jumpToMark],
  );

  const onMarkMenu = useCallback(
    (index: number, label: string) => {
      setMarkList(false);
      setDrawer(false);
      call(props.onMarkMenu, index, label);
    },
    [props.onMarkMenu],
  );

  // In the text, a mark's bookmark opens its menu too, and a link to a note opens that note.
  const onArticleTap = useCallback(
    (e: ReactMouseEvent | ReactKeyboardEvent) => {
      if ('key' in e && e.key !== 'Enter' && e.key !== ' ') return;
      const link = (e.target as Element).closest?.<HTMLElement>('.tb-note-link');
      // Not the end of choosing words that started on the link.
      if (link && !window.getSelection()?.toString()) {
        e.preventDefault();
        e.stopPropagation();
        call(props.onOpenNote, { target: link.dataset.target ?? '', note: link.dataset.note ?? '', section: link.dataset.section || null });
        return;
      }
      const mark = (e.target as Element).closest?.<HTMLElement>('.tb-mark[role=button]');
      if (!mark?.dataset.mark) return;
      e.preventDefault();
      e.stopPropagation();
      onMarkMenu(Number(mark.dataset.mark), mark.dataset.label ?? '');
    },
    [onMarkMenu, props.onOpenNote],
  );

  // Progress bar and the section being read, updated at most once a frame while scrolling.
  // The bar is moved directly, so scrolling never re-renders the chapter.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const max = el.scrollHeight - el.clientHeight;
      const ratio = max > 0 ? Math.min(1, el.scrollTop / max) : 1;
      if (progress.current) progress.current.style.width = `${(ratio * 100).toFixed(2)}%`;
      bar.current?.setAttribute('data-scrolled', String(el.scrollTop > 160));
      let current: string | null = null;
      // Sections are marked in the page; a chapter without them lists its questions instead.
      const sectionEls = book.toc[0]?.question
        ? book.toc.flatMap((entry) => el.querySelector<HTMLElement>(`#${CSS.escape(entry.id)}`) ?? [])
        : [...el.querySelectorAll<HTMLElement>('[data-section]')];
      const top = el.getBoundingClientRect().top;
      for (const h of sectionEls) {
        if (h.getBoundingClientRect().top - top > READING_LINE) break;
        current = h.dataset.section ?? h.id;
      }
      setActive(current);
      // The mark being read: the last one above the reading line (ones in a folded answer don't count).
      let mark: number | null = null;
      for (const m of el.querySelectorAll<HTMLElement>('[data-mark]')) {
        if (m.getClientRects().length === 0) continue;
        if (markTarget(m).getBoundingClientRect().top - top > READING_LINE) break;
        mark = Number(m.dataset.mark);
      }
      // At the end of the page the last marks can't reach the line: the one gone to counts while it's on screen.
      const gone = jumpedTo.current;
      if (gone !== null && max > 0 && el.scrollTop >= max - 2) {
        const anchor = el.querySelector<HTMLElement>(`#mark-${gone}`);
        const y = anchor ? markTarget(anchor).getBoundingClientRect().top - top : -1;
        if (y >= 0 && y < el.clientHeight) mark = gone;
      }
      setActiveMark(mark);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [book]);

  // Selected text: told to the app (debounced, a drag changes it many times), and on the web shown
  // with the reader's own bar of actions: over the text, or docked at the foot of the page.
  const [selBar, setSelBar] = useState<
    (({ docked: false; x: number; y: number; below: boolean } | { docked: true }) & { info: ReaderSelectionInfo }) | null
  >(null);
  const [copied, setCopied] = useState(false);
  const shell = useRef<HTMLDivElement>(null);
  // Whether the last press on the page was a finger or a pen rather than a mouse. The system's own
  // menu for selected text comes with those, and not all of its events say what they came from.
  const touched = useRef(false);
  const toc = book.toc;
  const onSelectionChange = props.onSelectionChange;
  const pageMenu = props.selectionMenu === 'page';
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: string | null = null;
    const report = () => {
      const info = readSelection(scroller.current, toc, blocks);
      const key = info ? `${info.text}\u0000${info.position}` : null;
      if (key !== last) {
        last = key;
        call(onSelectionChange, info);
      }
      if (!pageMenu) return;
      const range = info ? window.getSelection()?.getRangeAt(0) : null;
      const box = shell.current?.getBoundingClientRect();
      const rect = range?.getBoundingClientRect();
      if (!info || !box || !rect) {
        setSelBar(null);
        return;
      }
      setCopied(false);
      // iPhone and iPad put their own menu by the selection, where the bar would go, and it can't be
      // turned off. So when a finger or pen picked the text there, the bar is docked at the foot of the page.
      if (touched.current && onIPhoneOrIPad()) {
        setSelBar({ docked: true, info });
        return;
      }
      // Centred over the selection (kept inside the page once its width is known, below); under it
      // when there's no room above, so it never covers the toolbar or the text just picked.
      const x = rect.left + rect.width / 2 - box.left;
      const room = rect.top - box.top;
      setSelBar(
        room > SELBAR_ROOM
          ? { docked: false, x, y: room - 10, below: false, info }
          : { docked: false, x, y: rect.bottom - box.top + 10, below: true, info },
      );
    };
    const onChange = () => {
      clearTimeout(timer);
      timer = setTimeout(report, 150);
    };
    document.addEventListener('selectionchange', onChange);
    // A bar over the text is placed for where the text was; scrolling moves the text, so that bar
    // goes. A docked bar stays put.
    const el = scroller.current;
    const onScroll = () => pageMenu && setSelBar((shown) => (shown?.docked ? shown : null));
    el?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', onChange);
      el?.removeEventListener('scroll', onScroll);
    };
  }, [toc, blocks, onSelectionChange, pageMenu]);

  // Chrome on Android opens its own Copy / Share / Select all / Web search menu for selected text
  // through contextmenu events, over the reader's bar: one after the long press that picks a word,
  // and another each time a selection handle is let go. That second one can say it came from a
  // mouse, and it goes to whatever has focus, even outside the reader. So the whole page is watched,
  // and the last press decides: after a finger or pen, while the chapter's text is selected, the
  // menu is cancelled and the text stays selected. A mouse's right click keeps its menu.
  useEffect(() => {
    if (!pageMenu) return;
    const onDown = (e: PointerEvent) => {
      touched.current = e.pointerType !== 'mouse';
    };
    const onMenu = (e: MouseEvent) => {
      const type = (e as PointerEvent).pointerType;
      const byTouch = touched.current || type === 'touch' || type === 'pen';
      if (byTouch && chapterSelection(scroller.current)) e.preventDefault();
    };
    document.addEventListener('pointerdown', onDown, { capture: true, passive: true });
    document.addEventListener('contextmenu', onMenu, { capture: true });
    return () => {
      document.removeEventListener('pointerdown', onDown, { capture: true });
      document.removeEventListener('contextmenu', onMenu, { capture: true });
    };
  }, [pageMenu]);

  // A bar over the text is centred over the selection but never runs off either side of the page.
  const selBarRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = selBarRef.current;
    const width = shell.current?.clientWidth;
    if (!el || !selBar || selBar.docked || !width) return;
    const half = el.offsetWidth / 2;
    el.style.left = `${Math.min(Math.max(selBar.x, half + 8), Math.max(half + 8, width - half - 8))}px`;
  }, [selBar]);

  // The bar keeps the main actions; the rest open from More. A new selection closes it. The list
  // opens under the bar, or over it when there's no room left below.
  const [more, setMore] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => setMore(false), [selBar]);
  useLayoutEffect(() => {
    const el = moreRef.current;
    const box = shell.current?.getBoundingClientRect();
    if (!el || !box) return;
    el.dataset.up = String(el.getBoundingClientRect().bottom > box.bottom - 8);
  }, [more]);

  // The app has used the selection: clear it.
  useEffect(() => {
    if (!props.clearSelection) return;
    window.getSelection()?.removeAllRanges();
    setSelBar(null);
  }, [props.clearSelection]);

  // The app's menu asks for the reading settings (text size, theme, handwriting). The request is
  // a counter that only goes up: open the panel only when it moves on from the value this reader
  // started with, so opening another tab (a fresh reader) does not reopen an old request.
  const openSettings = props.openSettings ?? 0;
  const seenSettings = useRef(openSettings);
  useEffect(() => {
    if (openSettings === seenSettings.current) return;
    seenSettings.current = openSettings;
    if (openSettings) setPanel(true);
  }, [openSettings]);

  // A different tab or chapter starts with the settings panel and contents closed.
  useEffect(() => {
    setPanel(false);
    setDrawer(false);
    setMarkList(false);
    jumpedTo.current = null;
  }, [chapter.id]);

  // Escape closes whatever is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setDrawer(false);
      setPanel(false);
      setMarkList(false);
      setZoom(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const content: ContentContextValue = useMemo(
    () => ({
      images,
      onOpenImage: (ref: string) => call(props.onOpenImage, ref),
      onOpenLink: (url: string) => call(props.onOpenLink, url),
      onZoom: (src: string, alt: string) => setZoom({ src, alt }),
      onToggleCheck: props.onToggleCheck ? (index: number) => call(props.onToggleCheck, index) : null,
    }),
    [images, props.onOpenImage, props.onOpenLink, props.onToggleCheck],
  );

  // Handwriting pages: which have writing, and opening one (in the app, outside the reader).
  const writtenKey = (props.writtenPages ?? []).join('\n');
  // Notes tied to words: where they go, by block.
  const anchorsKey = (props.anchors ?? []).map((a) => `${a.page}\u0000${a.title}`).join('\n');
  const anchoring = useMemo(() => {
    const anchors = anchorsKey
      ? anchorsKey.split('\n').map((line) => {
          const [page, title] = line.split('\u0000');
          return { page, title };
        })
      : [];
    return placeAnchors(blocks, anchors);
  }, [blocks, anchorsKey]);

  const pages: PagesContextValue = useMemo(() => {
    const written = new Set(writtenKey ? writtenKey.split('\n') : []);
    // Pages with writing, numbered in reading order for their markers.
    const numbers = new Map<string, number>();
    for (const page of readingOrder(book, anchoring.placed)) {
      if (written.has(page) && !numbers.has(page)) numbers.set(page, numbers.size + 1);
    }
    return {
      written,
      numbers,
      placed: anchoring.placed,
      blockIndex: new Map(blocks.map((b, i) => [b.spans, i])),
      inkPlace: prefs.ink,
      ink: new Map((props.handwriting ?? []).map((entry) => [entry.page, entry])),
      open: props.onOpenPage ? (page: string, title: string) => call(props.onOpenPage, page, title) : null,
    };
  }, [writtenKey, book, blocks, anchoring, prefs.ink, props.handwriting, props.onOpenPage]);

  // Writing whose heading, question or words have since been renamed or removed goes at the end.
  const leftOver = useMemo(() => {
    const placed = new Set(notePages(book).map((p) => p.page));
    for (const list of anchoring.placed.values()) for (const a of list) placed.add(a.page);
    return (props.handwriting ?? []).filter((entry) => !placed.has(entry.page));
  }, [book, anchoring, props.handwriting]);

  const sections = book.toc.filter((entry) => entry.level === 1 && !entry.question).length;
  const article = useMemo(
    () => (
      <ContentContext.Provider value={content}>
        <PagesContext.Provider value={pages}>
        <article className="tb-article" lang="en" onClick={onArticleTap} onKeyDown={onArticleTap}>
          <ChapterHeading
            chapter={chapter}
            number={heading.number}
            title={heading.title}
            minutes={book.minutes}
            sections={sections}
            onOpenTag={(id) => call(props.onOpenTag, id)}
          />
          <Nodes nodes={book.nodes} lead />
          {leftOver.map((entry) => (
            <section key={entry.page}>
              <PageInk page={entry.page} title={entry.title} />
            </section>
          ))}
          {extraImages.map((ref) => (
            <FigureBlock key={ref} node={{ kind: 'figure', number: null, svg: null, imageRef: ref, caption: [] }} />
          ))}
        </article>
        </PagesContext.Provider>
      </ContentContext.Provider>
    ),
    [content, pages, chapter, heading, book, sections, leftOver, extraImages, props.onOpenTag, onArticleTap],
  );

  const contents = (
    <TableOfContents
      toc={book.toc}
      active={active}
      marked={markedSections}
      onJump={jump}
      onToggleMark={toggleSectionMark}
      marks={marks}
      activeMark={activeMark}
      onJumpToMark={jumpToMark}
      onMarkMenu={onMarkMenu}
    />
  );
  const controls = (
    <ReadingControls prefs={prefs} onChange={changePrefs} onUseStandard={() => call(props.onUseStandard)} />
  );
  const activeTitle = book.toc.find((entry) => entry.id === active);

  return (
    <div
      ref={shell}
      className="tb-shell"
      data-theme={theme}
      data-width={prefs.width}
      data-focus={focus}
      data-marks={marks.length > 0}
      style={themeStyle(theme, TEXT_SCALES[prefs.size] ?? 1)}
    >
      <div className="tb-scroll" ref={scroller} data-testid="textbook-scroll">
        <div className="tb-bar" ref={bar} data-scrolled="false">
          <div className="tb-bar-row">
            <button
              type="button"
              className="tb-icon-btn tb-only-narrow"
              onClick={() => setDrawer(true)}
              aria-label="Contents"
              aria-expanded={drawer}
            >
              {ICONS.contents}
            </button>
            <div className="tb-bar-title" aria-hidden="true">
              {activeTitle ? `${activeTitle.number ? `${activeTitle.number}  ` : ''}${activeTitle.title}` : heading.title}
            </div>
            {active && !activeTitle?.question ? (
              <button
                type="button"
                className="tb-icon-btn"
                aria-pressed={markedSections.has(active)}
                aria-label={markedSections.has(active) ? 'Remove the mark from this section' : 'Mark this section'}
                title={markedSections.has(active) ? 'Remove the mark from this section' : 'Mark this section, to come back to'}
                onClick={() => toggleSectionMark(active)}
              >
                {markedSections.has(active) ? ICONS.bookmarked : ICONS.bookmark}
              </button>
            ) : null}
            <button
              type="button"
              className="tb-icon-btn tb-focus-btn"
              aria-pressed={focus}
              aria-label={focus ? 'Exit focus mode' : 'Focus mode'}
              title={focus ? 'Exit focus mode' : 'Focus mode: just the text'}
              onClick={() => {
                setDrawer(false);
                setPanel(false);
                call(props.onFocusChange, !focus);
              }}
            >
              {focus ? ICONS.exitFocus : ICONS.focus}
              <span className="tb-btn-label">{focus ? 'Exit focus' : 'Focus'}</span>
            </button>
            {/* Reading settings are in the app's ⋮ menu; focus mode hides that menu, so they're here. */}
            {focus ? (
              <button
                type="button"
                className="tb-icon-btn"
                onClick={() => setPanel((open) => !open)}
                aria-label="Reading settings"
                aria-expanded={panel}
                style={{ fontFamily: 'var(--tb-font-serif, serif)', fontSize: 17 }}
              >
                Aa
              </button>
            ) : null}
            {props.onOpenAi ? (
              <button
                type="button"
                className="tb-icon-btn tb-ai-btn"
                onClick={() => call(props.onOpenAi)}
                aria-label="AI assistant"
                title="AI assistant: more questions, examples, key points"
              >
                {SELBAR.ai.icon}
                <span className="tb-btn-label">AI</span>
              </button>
            ) : null}
          </div>
          <div
            className="tb-progress"
            role="progressbar"
            aria-label="Reading progress"
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="tb-progress-fill" ref={progress} />
          </div>
        </div>

        <div className="tb-layout">
          <aside className="tb-side">{contents}</aside>
          <main className="tb-main">
            {article}
            {props.addQuestions ? (
              <section className="tb-add-questions" aria-label="Add more questions" aria-live="polite">
                <h2>Add more questions</h2>
                {props.questionsStatus === 'writing' ? (
                  <p className="tb-add-status">
                    <span className="tb-spinner" aria-hidden="true" />
                    AI is writing more questions…
                  </p>
                ) : props.questionsStatus === 'ready' ? (
                  <p className="tb-add-status">New questions are ready to check.</p>
                ) : props.questionsStatus === 'failed' ? (
                  <p className="tb-add-status">The new questions couldn&apos;t be written.</p>
                ) : (
                  <p>Write your own, or let AI write new ones on this note.</p>
                )}
                <div>
                  <button type="button" onClick={() => call(props.onAddQuestions, 'own')}>
                    {SELBAR.write.icon}
                    Write my own
                  </button>
                  <button type="button" className="tb-add-ai" onClick={() => call(props.onAddQuestions, 'ai')}>
                    {SELBAR.ai.icon}
                    {props.questionsStatus === 'writing'
                      ? 'See progress'
                      : props.questionsStatus === 'ready'
                        ? 'Check new questions'
                        : props.questionsStatus === 'failed'
                          ? 'Try again'
                          : 'More with AI'}
                  </button>
                </div>
              </section>
            ) : null}
            {previous || next ? (
              <nav className="tb-pager" aria-label="Chapters">
                <button type="button" disabled={!previous} onClick={() => call(props.onNavigate, 'previous')}>
                  <small>Previous</small>
                  <span>{previous?.title}</span>
                </button>
                <button type="button" className="tb-next" disabled={!next} onClick={() => call(props.onNavigate, 'next')}>
                  <small>Next</small>
                  <span>{next?.title}</span>
                </button>
              </nav>
            ) : null}
          </main>
          <aside className="tb-side" aria-label="Reading settings">
            {controls}
          </aside>
        </div>
      </div>

      {drawer ? (
        <>
          <div className="tb-drawer-backdrop" onClick={() => setDrawer(false)} aria-hidden="true" />
          <div className="tb-drawer" role="dialog" aria-modal="true" aria-label="Contents">
            <div className="tb-drawer-head">
              <span />
              <button type="button" className="tb-icon-btn" onClick={() => setDrawer(false)} aria-label="Close contents">
                {ICONS.close}
              </button>
            </div>
            {contents}
          </div>
        </>
      ) : null}

      {panel ? (
        <>
          <div className="tb-drawer-backdrop" style={{ background: 'transparent' }} onClick={() => setPanel(false)} aria-hidden="true" />
          <div className="tb-panel" role="dialog" aria-label="Reading settings">
            {controls}
          </div>
        </>
      ) : null}

      {marks.length > 0 ? (
        <nav className="tb-rail" aria-label="Marks">
          <button type="button" className="tb-rail-step" aria-label="Previous mark" disabled={markPos < 0} onClick={() => stepMark(-1)}>
            {ICONS.up}
          </button>
          <button
            type="button"
            className="tb-rail-ticks"
            aria-label={`Marks (${marks.length})`}
            aria-expanded={markList}
            aria-haspopup="dialog"
            onClick={() => setMarkList((open) => !open)}
          >
            {marks.map((m) => (
              <span key={m.index} className="tb-rail-tick" data-active={m.index === activeMark} />
            ))}
          </button>
          <button
            type="button"
            className="tb-rail-step"
            aria-label="Next mark"
            disabled={markPos >= marks.length - 1}
            onClick={() => stepMark(1)}
          >
            {ICONS.down}
          </button>
        </nav>
      ) : null}

      {markList && marks.length > 0 ? (
        <>
          <div className="tb-drawer-backdrop" style={{ background: 'transparent' }} onClick={() => setMarkList(false)} aria-hidden="true" />
          <div className="tb-marks" role="dialog" aria-label="Marks">
            <div className="tb-marks-head">
              <span>Marks</span>
              <span className="tb-marks-count">{marks.length}</span>
            </div>
            <MarkList marks={marks} active={activeMark} onJump={jumpToMark} onMenu={onMarkMenu} />
          </div>
        </>
      ) : null}

      {selBar ? (
        <div
          ref={selBarRef}
          className="tb-selbar"
          role="toolbar"
          aria-label="Selected text"
          data-below={!selBar.docked && selBar.below}
          data-docked={selBar.docked}
          style={selBar.docked ? undefined : { left: selBar.x, top: selBar.y }}
          // Pressing a button mustn't take the selection away before it is used.
          onMouseDown={(e) => e.preventDefault()}
        >
          {SELBAR_MAIN.map((action) => (
            <button
              key={action}
              type="button"
              aria-label={SELBAR[action].name}
              onClick={() => call(props.onSelectionAction, action, selBar.info)}
            >
              {SELBAR[action].icon}
              <span>{SELBAR[action].short}</span>
            </button>
          ))}
          <button
            type="button"
            aria-label="More actions"
            aria-haspopup="menu"
            aria-expanded={more}
            onClick={() => setMore((m) => !m)}
          >
            {MORE_ICON}
            <span>More</span>
          </button>
          {more ? (
            <div ref={moreRef} className="tb-selmore" role="menu" aria-label="More actions">
              {SELBAR_MORE.filter((action) => action !== 'write' || (selBar.info.page && props.onOpenPage)).map(
                (action) => (
                  <button
                    key={action}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      if (action === 'copy') {
                        void navigator.clipboard?.writeText(selBar.info.text).then(() => setCopied(true));
                        return;
                      }
                      setMore(false);
                      call(props.onSelectionAction, action, selBar.info);
                    }}
                  >
                    {SELBAR[action].icon}
                    <span>{action === 'copy' && copied ? 'Copied' : SELBAR[action].name}</span>
                  </button>
                ),
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {zoom ? (
        <div className="tb-lightbox" onClick={() => setZoom(null)} role="dialog" aria-label={zoom.alt}>
          <img src={zoom.src} alt={zoom.alt} />
        </div>
      ) : null}
    </div>
  );
}
