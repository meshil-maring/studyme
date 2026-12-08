import type { AttachmentKind } from '@/data/types';
import { bodyWithoutTitle, imageRefs, removeImageRefs } from '@/lib/rich-text';
import type {
  DiagramResult,
  HandwritingImport,
  ImportMode,
  ImportOptions,
  ImportResult,
  ImportSummary,
  ResultFile,
  ResultPage,
} from '@/services/handwriting-import-api';

// Importing handwritten notes (app/handwriting-import.tsx): the choices, the order of the pages,
// how far the import has got, and the note made from what the AI read.
//
// The text the AI typed marks what the student should check:
//   [[?word]]         a word the AI wasn't sure of (its best guess inside)
//   [?]               a word it couldn't read
//   [[DIAGRAM 2.1]]   a drawing (the first on page 2), shown as a picture in the saved note
// A guess left unchecked is saved as "word [?]", so the note never shows it as certain.
//
// Before saving, the student can have AI refine the note (enhance_note, as for any note): it is sent
// with each drawing as one ":::image drawing-2-1" line, which the AI keeps like the note's pictures,
// and the drawings are put back in its answer (refineSource, refinedNoteBody).

export const IMPORT_MODES: { mode: ImportMode; label: string; hint: string }[] = [
  { mode: 'exact', label: 'Exact transcription', hint: 'Word for word, as you wrote it' },
  { mode: 'structured', label: 'Structured notes', hint: 'Your words, with headings, lists, definitions and tables' },
  { mode: 'clean', label: 'Clean notes', hint: 'Easy to read: spelling fixed, shorthand written out, repeats dropped' },
  { mode: 'exam', label: 'Exam-ready notes', hint: 'Definitions, key points and formulas laid out to revise from' },
];

export const DEFAULT_MODE: ImportMode = 'structured';

export const DEFAULT_OPTIONS: ImportOptions = {
  summary: true,
  keyPoints: true,
  qa: true,
  quiz: true,
  formulas: true,
  diagrams: true,
  keepPages: true,
};

export type OptionKey = keyof ImportOptions;

/** The choices, in the order they are shown. Tabs are only added when the note has enough in it for them. */
export const IMPORT_OPTIONS: { key: OptionKey; label: string; hint: string }[] = [
  { key: 'summary', label: 'Short summary', hint: 'A few lines at the end to revise from' },
  { key: 'keyPoints', label: 'Key points tab', hint: 'The main points, when there are enough' },
  { key: 'qa', label: 'Questions & answers tab', hint: 'Questions your notes answer' },
  { key: 'quiz', label: 'Quiz tab', hint: 'Multiple choice, true or false and fill in the blank' },
  { key: 'formulas', label: 'Recognize formulas', hint: 'Maths and chemistry typeset neatly' },
  {
    key: 'diagrams',
    label: 'Diagrams',
    hint: 'Your drawings, with a matching picture from Wikimedia Commons (credited) or one redrawn by AI',
  },
  { key: 'keepPages', label: 'Keep the original pages', hint: 'Your photos and PDFs stay attached to the note' },
];

/** Exam-ready notes always end with a summary. */
export const optionLocked = (key: OptionKey, mode: ImportMode) => key === 'summary' && mode === 'exam';

// --- the pages ------------------------------------------------------------------------------------

/** A page as the student orders them: a photo, or one page of a PDF (`pdfPage` null until the PDF is checked). */
export type ImportPageItem = { key: string; fileId: string; pdfPage: number | null };

export const pageKey = (fileId: string, pdfPage: number | null) => (pdfPage === null ? fileId : `${fileId}:${pdfPage}`);

/** The list with the item at `index` moved one place earlier (-1) or later (1). */
export function movePage<T>(pages: T[], index: number, by: -1 | 1): T[] {
  const to = index + by;
  if (index < 0 || index >= pages.length || to < 0 || to >= pages.length) return pages;
  const moved = [...pages];
  [moved[index], moved[to]] = [moved[to], moved[index]];
  return moved;
}

/** A checked PDF's pages, first to last, where the PDF was in the list. */
export function expandPdf(pages: ImportPageItem[], fileId: string, pageCount: number): ImportPageItem[] {
  const at = pages.findIndex((p) => p.fileId === fileId && p.pdfPage === null);
  if (at === -1) return pages;
  const own = Array.from({ length: pageCount }, (_, i) => ({ key: pageKey(fileId, i + 1), fileId, pdfPage: i + 1 }));
  return [...pages.slice(0, at), ...own, ...pages.slice(at + 1)];
}

/** The type to upload a picked file as. Photos in another format are sent as JPEG, which the picker makes them; the server checks the bytes. */
export function uploadType(file: { kind: 'image' | 'pdf'; mimeType: string | null }): string {
  if (file.kind === 'pdf') return 'application/pdf';
  const type = (file.mimeType ?? '').toLowerCase();
  if (type === 'image/png' || type === 'image/webp') return type;
  return 'image/jpeg';
}

// --- how far it has got ---------------------------------------------------------------------------

export const IMPORT_STEPS = [
  { id: 'uploading', label: 'Uploading files' },
  { id: 'preparing', label: 'Preparing pages' },
  { id: 'reading', label: 'Recognizing handwriting' },
  { id: 'organizing', label: 'Organizing content' },
  { id: 'checking', label: 'Checking recognition quality' },
  { id: 'finishing', label: 'Preparing your digital note' },
  { id: 'done', label: 'Completed' },
] as const;

export type StepId = (typeof IMPORT_STEPS)[number]['id'];

/** The steps an import goes through: an exact transcription isn't organized. */
export const stepsFor = (mode: ImportMode) => IMPORT_STEPS.filter((s) => s.id !== 'organizing' || mode !== 'exact');

type Progress = Pick<HandwritingImport, 'status' | 'stage' | 'pageCount' | 'pagesDone'>;

/** The step an import is at: uploading until it starts, done once it is ready. */
export function currentStep(job: Pick<HandwritingImport, 'status' | 'stage'> | null): StepId {
  if (!job || job.status === 'draft') return 'uploading';
  if (job.status === 'ready' || job.status === 'saved') return 'done';
  if (job.status === 'processing' && job.stage) return job.stage;
  return 'preparing';
}

const STEP_SPAN: Record<StepId, [number, number]> = {
  uploading: [0, 0.05],
  preparing: [0.05, 0.1],
  reading: [0.1, 0.7],
  organizing: [0.7, 0.85],
  checking: [0.85, 0.9],
  finishing: [0.9, 0.98],
  done: [1, 1],
};

/** How far along it is, 0–1; reading moves on page by page. */
export function importProgress(job: Progress | null): number {
  const step = currentStep(job);
  const [from, to] = STEP_SPAN[step];
  if (step === 'reading' && job && job.pageCount > 0) {
    return from + ((to - from) * Math.min(job.pagesDone, job.pageCount)) / job.pageCount;
  }
  return from;
}

/** What a recent import is doing, for the list of ones to pick up again. */
export function importStatusLabel(job: Pick<ImportSummary, 'status' | 'stage'>): string {
  switch (job.status) {
    case 'ready':
      return 'Ready to check';
    case 'failed':
      return 'Stopped';
    case 'cancelled':
      return 'Cancelled';
    case 'draft':
      return 'Not started';
    case 'saved':
      return 'Saved';
    default:
      return IMPORT_STEPS.find((s) => s.id === currentStep(job))?.label ?? 'Preparing pages';
  }
}

export const isWorking = (job: Pick<HandwritingImport, 'status'> | null) => job?.status === 'queued' || job?.status === 'processing';

// --- the marks ------------------------------------------------------------------------------------

/** [[?guess]], [?] or [[DIAGRAM 2.1]] (the same patterns as backend/src/handwriting/text.ts). */
const MARKS = /\[\[\?((?:[^\]\n]|\](?!\]))*?)\]\]|\[\?\]|\[\[\s*DIAGRAM\s+(\d+)(?:\.(\d+))?\s*\]\]/gi;

export type MarkPiece =
  | { kind: 'text'; text: string }
  /** `index`: which guess on the page it is (0 = the first). */
  | { kind: 'unsure'; guess: string; index: number }
  | { kind: 'unreadable'; index: number }
  /** `id`: "2.1"; null when the mark has no drawing number. */
  | { kind: 'diagram'; page: number; id: string | null };

/** The text cut into plain text and marks, in order. */
export function markPieces(text: string): MarkPiece[] {
  const pieces: MarkPiece[] = [];
  let last = 0;
  let unsure = 0;
  let unreadable = 0;
  for (const m of text.matchAll(MARKS)) {
    const at = m.index ?? 0;
    if (at > last) pieces.push({ kind: 'text', text: text.slice(last, at) });
    if (m[1] !== undefined) pieces.push({ kind: 'unsure', guess: m[1], index: unsure++ });
    else if (m[2] !== undefined) pieces.push({ kind: 'diagram', page: Number(m[2]), id: m[3] !== undefined ? `${Number(m[2])}.${Number(m[3])}` : null });
    else pieces.push({ kind: 'unreadable', index: unreadable++ });
    last = at + m[0].length;
  }
  if (last < text.length) pieces.push({ kind: 'text', text: text.slice(last) });
  return pieces;
}

export function countMarks(text: string): { unsure: number; unreadable: number } {
  let unsure = 0;
  let unreadable = 0;
  for (const piece of markPieces(text)) {
    if (piece.kind === 'unsure') unsure++;
    else if (piece.kind === 'unreadable') unreadable++;
  }
  return { unsure, unreadable };
}

/** A word to check: a guess or an unreadable word, with a little of the text either side to find it by. */
export type CheckWord = { kind: 'unsure' | 'unreadable'; index: number; guess: string; before: string; after: string };

const CONTEXT = 28;
const plainOf = (piece: MarkPiece) =>
  piece.kind === 'text' ? piece.text : piece.kind === 'unsure' ? piece.guess : piece.kind === 'unreadable' ? '[?]' : ' ';

/** Text as a short one-line snippet, cut at a word. */
function snippet(text: string, from: 'start' | 'end'): string {
  const flat = text.replace(/[#*_=`|>]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (flat.length <= CONTEXT) return flat;
  if (from === 'end') {
    const tail = flat.slice(-CONTEXT);
    const space = tail.indexOf(' ');
    return `…${(space === -1 ? tail : tail.slice(space + 1)).trim()}`;
  }
  const head = flat.slice(0, CONTEXT);
  const space = head.lastIndexOf(' ');
  return `${(space === -1 ? head : head.slice(0, space)).trim()}…`;
}

/** The words on a page the student should check, in order. */
export function wordsToCheck(text: string): CheckWord[] {
  const pieces = markPieces(text);
  const words: CheckWord[] = [];
  pieces.forEach((piece, i) => {
    if (piece.kind !== 'unsure' && piece.kind !== 'unreadable') return;
    const before = pieces.slice(Math.max(0, i - 3), i).map(plainOf).join('');
    const after = pieces.slice(i + 1, i + 4).map(plainOf).join('');
    words.push({
      kind: piece.kind,
      index: piece.index,
      guess: piece.kind === 'unsure' ? piece.guess : '',
      before: snippet(before, 'end'),
      after: snippet(after, 'start'),
    });
  });
  return words;
}

/**
 * The text with one mark settled: the `index`-th guess (or unreadable word) replaced by `word`,
 * what the student says it is. A blank word leaves the mark as it is.
 */
export function settleMark(text: string, kind: 'unsure' | 'unreadable', index: number, word: string): string {
  const value = word.replace(/\s+/g, ' ').trim();
  if (!value) return text;
  const pieces = markPieces(text);
  return pieces
    .map((piece) => {
      if (piece.kind === kind && piece.index === index) return value;
      return markText(piece);
    })
    .join('');
}

/** A piece as it is written in the text. */
function markText(piece: MarkPiece): string {
  switch (piece.kind) {
    case 'text':
      return piece.text;
    case 'unsure':
      return `[[?${piece.guess}]]`;
    case 'unreadable':
      return '[?]';
    case 'diagram':
      return `[[DIAGRAM ${piece.id ?? piece.page}]]`;
  }
}

/** Takes the guesses as they are, everywhere on the page. */
export const acceptAllGuesses = (text: string) =>
  markPieces(text)
    .map((piece) => (piece.kind === 'unsure' ? piece.guess : markText(piece)))
    .join('');

// --- the note -------------------------------------------------------------------------------------

/** What a drawing's mark becomes: its pictures or redrawing, or what it shows when there are none. */
function drawingText(page: number, id: string | null, diagrams: Map<string, DiagramResult>): string {
  const diagram = id ? diagrams.get(id) : undefined;
  return `\n\n${diagram ? diagram.markup.trim() : `*[Drawing on page ${page}]*`}\n\n`;
}

const tidy = (text: string) => text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/**
 * A page as RichText shows it while it is being checked: guesses and unreadable words highlighted,
 * drawings as the note will show them.
 */
export function reviewText(text: string, diagrams: DiagramResult[]): string {
  const byId = new Map(diagrams.map((d) => [d.id, d]));
  return tidy(
    markPieces(text)
      .map((piece) => {
        if (piece.kind === 'unsure') return `==${piece.guess.trim() || '…'} (?)==`;
        if (piece.kind === 'unreadable') return '==[?]==';
        if (piece.kind === 'diagram') return drawingText(piece.page, piece.id, byId);
        return piece.text;
      })
      .join(''),
  );
}

/** A page's text as the student left it. */
export type EditedPage = Pick<ResultPage, 'number' | 'status'> & { text: string };

/**
 * The saved note's text: the pages in order, drawings as pictures, guesses still unchecked marked
 * "word [?]", a page that couldn't be read said so, and the summary at the end.
 */
export function noteBody(input: { title: string; pages: EditedPage[]; diagrams: DiagramResult[]; summary: string }): string {
  const byId = new Map(input.diagrams.map((d) => [d.id, d]));
  const parts: string[] = [];
  for (const page of input.pages) {
    const text = page.text.trim();
    if (!text) {
      if (page.status === 'failed') parts.push(`*[Page ${page.number} couldn't be read: see the original page.]*`);
      continue;
    }
    parts.push(
      markPieces(text)
        .map((piece) => {
          if (piece.kind === 'unsure') return piece.guess.trim() ? `${piece.guess.trim()} [?]` : '[?]';
          if (piece.kind === 'unreadable') return '[?]';
          if (piece.kind === 'diagram') return drawingText(piece.page, piece.id, byId);
          return piece.text;
        })
        .join(''),
    );
  }
  return withSummary(bodyWithoutTitle(tidy(parts.join('\n\n')), input.title), input.summary);
}

/** The note's text with the summary at the end, when there is one. */
function withSummary(body: string, summary: string): string {
  const text = summary.trim();
  return tidy(text ? `${body}\n\n:::summary Summary\n${text}\n:::` : body);
}

// --- refining it with AI --------------------------------------------------------------------------

/** The most the AI refines at once (backend/src/ai/actions.ts MAX_NOTE_CHARS). */
export const MAX_REFINE_CHARS = 100_000;

/** "drawing-2-1": a drawing as the text sent to the AI names it, on a ":::image" line. */
const drawingRef = (id: string) => `drawing-${id.replace(/[^A-Za-z0-9]+/g, '-')}`;

/** A ":::image drawing-…" line. */
const DRAWING_LINE = /^[ \t]*:::[ \t]*image[ \t]+(drawing-[A-Za-z0-9-]+)[ \t]*$/gim;

/**
 * What the AI refines: the note as the pages make it, without the summary (added when it is saved),
 * each drawing one line so the AI never has to copy a picture or a redrawing.
 */
export function refineSource(input: { title: string; pages: EditedPage[]; diagrams: DiagramResult[] }): string {
  const diagrams = input.diagrams.map((d) => ({ ...d, markup: `:::image ${drawingRef(d.id)}` }));
  return noteBody({ title: input.title, pages: input.pages, diagrams, summary: '' });
}

/**
 * The note's text from what the AI refined (or from refineSource, to show it as it was): the
 * drawings put back as they are now, pictures it doesn't have left out, and the summary at the end.
 */
export function refinedNoteBody(input: { title: string; text: string; diagrams: DiagramResult[]; summary: string }): string {
  const markup = new Map(input.diagrams.map((d) => [drawingRef(d.id).toLowerCase(), d.markup.trim()]));
  const text = input.text.replace(DRAWING_LINE, (_line, ref: string) => `\n${markup.get(ref.toLowerCase()) ?? ''}\n`);
  const known = new Set(input.diagrams.flatMap((d) => d.files.map((f) => f.fileId)));
  const body = removeImageRefs(text, imageRefs(text).filter((ref) => !known.has(ref)));
  return withSummary(bodyWithoutTitle(tidy(body), input.title), input.summary);
}

// --- its files ------------------------------------------------------------------------------------

export type NoteFile = ResultFile & { kind: AttachmentKind };

/**
 * The files the saved note has: the pictures of the drawings its text shows (the student may have
 * deleted a drawing's mark, or the AI left one out), then (if kept) the original pages.
 */
export function noteFiles(result: Pick<ImportResult, 'diagrams' | 'originals'>, body: string, keepOriginals: boolean): NoteFile[] {
  const shown = new Set(imageRefs(body));
  const files: NoteFile[] = [];
  const seen = new Set<string>();
  const add = (file: ResultFile, kind: AttachmentKind) => {
    if (seen.has(file.fileId)) return;
    seen.add(file.fileId);
    files.push({ ...file, kind });
  };
  for (const diagram of result.diagrams) for (const file of diagram.files) if (shown.has(file.fileId)) add(file, 'image');
  if (keepOriginals) for (const file of result.originals) add(file, file.mimeType === 'application/pdf' ? 'pdf' : 'image');
  return files;
}
