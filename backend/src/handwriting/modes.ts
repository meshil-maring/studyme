import { z } from 'zod';

// What a handwriting import makes, and the shapes it keeps in the database (handwriting_imports.result,
// handwriting_import_pages.reading). The app reads them in mobile/src/services/handwriting-import-api.ts.

/** How the pages become a note, chosen before the import starts. */
export const IMPORT_MODES = ['exact', 'structured', 'clean', 'exam'] as const;
export type ImportMode = (typeof IMPORT_MODES)[number];

export const importMode = z.enum(IMPORT_MODES);

/** What else to make. Tabs are only added when the note has enough in it for them. */
export const importOptions = z
  .object({
    /** A short revision summary at the end of the note. */
    summary: z.boolean().default(true),
    /** A "Key points" tab. */
    keyPoints: z.boolean().default(true),
    /** A "Questions & answers" tab. */
    qa: z.boolean().default(true),
    /** A "Quiz" tab: multiple choice, true or false, fill in the blank. */
    quiz: z.boolean().default(true),
    /** Formulas as LaTeX (typeset in the app); off: as they are written. */
    formulas: z.boolean().default(true),
    /** Drawings on the pages: a reference picture from Wikimedia Commons, or one redrawn by AI. */
    diagrams: z.boolean().default(true),
    /** The photos and PDFs stay attached to the note. */
    keepPages: z.boolean().default(true),
  })
  .prefault({});
export type ImportOptions = z.infer<typeof importOptions>;

/** One drawing on a page, as the AI described it. */
export type PageDiagram = {
  /** "2.1": the first drawing on page 2. The page's text has [[DIAGRAM 2.1]] where it is. */
  id: string;
  page: number;
  description: string;
  labels: string[];
  /** Words to look for a clean picture of the same thing with. */
  search: string;
  /** Where it is in the photo, 0–1000 of its width and height: left, top, right, bottom. */
  box: [number, number, number, number] | null;
  /** The drawing cut out of the student's photo (photos only), stored like an upload. */
  crop: { fileId: string; key: string } | null;
};

/** What the AI read on one page (handwriting_import_pages.reading). */
export type PageReading = {
  /** The page typed out, with the marks in src/handwriting/text.ts. */
  text: string;
  language: string;
  /** How easy the writing was to read. */
  quality: 'good' | 'fair' | 'poor';
  blank: boolean;
  /** Writing runs off the edge of the photo. */
  cutOff: boolean;
  /** Things the AI says the student should check. */
  notes: string[];
  diagrams: PageDiagram[];
  /** The photo was cut to the sheet of paper before it was read. */
  cropped: boolean;
};

export const REVIEW_KINDS = ['uncertain', 'unreadable', 'formula', 'missing', 'changed', 'diagram', 'quality'] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];

/** Something for the student to check before saving; `page` is 1-based, null for the whole note. */
export type ReviewItem = { kind: ReviewKind; page: number | null; message: string; text?: string };

/** A file the note shows (a drawing cut from a page, or a reference picture), to attach when saving. */
export type ResultFile = {
  fileId: string;
  key: string;
  mimeType: string;
  name: string;
  caption: string;
  altText: string;
  /** Where a picture from the web came from (its Wikimedia Commons page). */
  sourceUrl: string | null;
};

/** A drawing as the note shows it: `markup` takes the place of its [[DIAGRAM 2.1]] mark. */
export type DiagramResult = {
  id: string;
  page: number;
  description: string;
  /** web: a reference picture, svg: redrawn by AI, page: only the student's own drawing (or its description). */
  source: 'web' | 'svg' | 'page';
  markup: string;
  files: ResultFile[];
  /** For a web picture: who provides it, and its author and licence. */
  credit: { provider: string; author: string; license: string; url: string } | null;
};

export type ResultTab = { kind: 'key_points' | 'qa' | 'quiz'; title: string; body: string };

/** What the finished import made (handwriting_imports.result), besides each page's text. */
export type ImportResult = {
  title: string;
  language: string;
  summary: string;
  tabs: ResultTab[];
  diagrams: DiagramResult[];
  checks: ReviewItem[];
  /** The summary, title and tabs were made (or tried), so a retry doesn't pay for them again. */
  extrasDone: boolean;
  /** Why they couldn't be made, if they couldn't. */
  extrasNote: string;
  diagramsDone: boolean;
};

export const emptyResult = (): ImportResult => ({
  title: '',
  language: '',
  summary: '',
  tabs: [],
  diagrams: [],
  checks: [],
  extrasDone: false,
  extrasNote: '',
  diagramsDone: false,
});

/** The result as stored, with anything missing filled in (older or partly made results). */
export function readResult(value: unknown): ImportResult {
  const v = value && typeof value === 'object' ? (value as Partial<ImportResult>) : {};
  return { ...emptyResult(), ...v };
}
