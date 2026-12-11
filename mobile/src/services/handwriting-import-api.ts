import { AiRequestError, type AiUsage } from '@/services/ai-api';
import { API_URL } from '@/services/api';
import { signedInFetchOptions } from '@/services/auth-fetch';

// Importing handwritten notes (backend/src/handwriting/, "Importing handwritten notes" in
// backend/README.md). The photos and PDFs go to the account's file storage, the server reads them
// with AI in the background, and the app shows what it made for the student to check. Saving makes
// it a note on this device like any other (data/handwriting-import.ts).

/** How the pages become a note. */
export type ImportMode = 'exact' | 'structured' | 'clean' | 'exam';

/** What else to make (backend/src/handwriting/modes.ts importOptions). */
export type ImportOptions = {
  /** A short revision summary at the end of the note. */
  summary: boolean;
  keyPoints: boolean;
  qa: boolean;
  /** Multiple choice, true or false, fill in the blank. */
  quiz: boolean;
  /** Formulas as LaTeX, typeset in the app; off: as they are written. */
  formulas: boolean;
  /** Drawings: a reference picture from Wikimedia Commons, or redrawn by AI, next to the student's own. */
  diagrams: boolean;
  /** The photos and PDFs stay attached to the note. */
  keepPages: boolean;
};

/**
 * draft: pages being added; queued and processing: being read; ready: to check and save;
 * failed or cancelled: stopped (can be tried again); saved: a note was made from it.
 */
export type ImportStatus = 'draft' | 'queued' | 'processing' | 'ready' | 'failed' | 'cancelled' | 'saved';
export type ImportStage = 'preparing' | 'reading' | 'organizing' | 'checking' | 'finishing';
/**
 * Why an import stopped: out of AI credits, paused until the month ends (the server's AI ceiling), the
 * AI not answering, nothing readable, or something else.
 */
export type ImportErrorCode = 'out_of_tokens' | 'ai_paused' | 'ai_unavailable' | 'unreadable' | 'internal';

export type ImportFile = {
  id: string;
  name: string;
  kind: 'image' | 'pdf' | null;
  mimeType: string;
  size: number;
  width: number | null;
  height: number | null;
  pageCount: number | null;
  /** pending: uploading; ready: checked; rejected: not a photo or PDF that can be read (`error` says why). */
  status: 'pending' | 'ready' | 'rejected';
  error: string | null;
  /** Where it is stored, once it is checked (for /api/files/download-urls). */
  key: string | null;
};

export type ImportPage = {
  number: number;
  fileId: string;
  /** The page of a PDF; null for a photo. */
  pdfPage: number | null;
  status: 'pending' | 'done' | 'failed';
  error: string | null;
};

export type ReviewKind = 'uncertain' | 'unreadable' | 'formula' | 'missing' | 'changed' | 'diagram' | 'quality';

/** Something to check before saving; `page` is 1-based, null for the whole note. */
export type ReviewItem = { kind: ReviewKind; page: number | null; message: string; text?: string };

/** A file the note shows (a drawing cut from a page, a reference picture, or an original page). */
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
  /** web: a reference picture; svg: redrawn by AI; page: only the student's own drawing (or what it shows). */
  source: 'web' | 'svg' | 'page';
  markup: string;
  files: ResultFile[];
  credit: { provider: string; author: string; license: string; url: string } | null;
};

export type ResultTab = { kind: 'key_points' | 'qa' | 'quiz'; title: string; body: string };

/** A page of the note: its text has the marks lib/handwriting-import.ts reads ([[?…]], [?], [[DIAGRAM 2.1]]). */
export type ResultPage = ImportPage & { text: string; blank: boolean; quality: 'good' | 'fair' | 'poor' | null };

export type ImportResult = {
  title: string;
  language: string;
  summary: string;
  tabs: ResultTab[];
  diagrams: DiagramResult[];
  checks: ReviewItem[];
  extrasDone: boolean;
  /** Why the summary and tabs couldn't be made, when they couldn't. */
  extrasNote: string;
  diagramsDone: boolean;
  pages: ResultPage[];
  /** The photos and PDFs the pages came from. */
  originals: ResultFile[];
};

export type HandwritingImport = {
  id: string;
  status: ImportStatus;
  stage: ImportStage | null;
  mode: ImportMode;
  options: ImportOptions;
  title: string;
  folderId: string | null;
  pageCount: number;
  pagesDone: number;
  error: string | null;
  errorCode: ImportErrorCode | null;
  tokensUsed: number;
  noteId: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  files: ImportFile[];
  pages: ImportPage[];
  /** Once it is ready: the note to check and save. */
  result: ImportResult | null;
};

/** An import in the list of recent ones, to pick up again; `folderId` is where its note will be saved. */
export type ImportSummary = Pick<
  HandwritingImport,
  'id' | 'status' | 'stage' | 'mode' | 'title' | 'folderId' | 'pageCount' | 'pagesDone' | 'error' | 'createdAt' | 'updatedAt'
>;

/**
 * The query of the recent imports (importApi.list), per account: shared by the import screen's
 * "Pick up where you left off" and the imports shown above the notes. Refresh it with the first part.
 */
export const importsKey = (userId: string | null) => ['handwriting-imports', userId] as const;

export type ImportLimits = {
  maxPages: number;
  maxFiles: number;
  maxImageBytes: number;
  maxPdfBytes: number;
  /** Whether reference pictures are looked for on Wikimedia Commons. */
  webDiagrams: boolean;
};

export type ImportService = { enabled: boolean; modes: ImportMode[]; limits: ImportLimits; usage: AiUsage };

/** About how many AI credits an import takes: `low` for a plain one, `high` with every drawing redrawn. */
export type TokenEstimate = { low: number; high: number };

export type StartInput = {
  pages: { fileId: string; pdfPage?: number }[];
  mode: ImportMode;
  options: ImportOptions;
  title?: string;
  folderId?: string | null;
};

/** A message to show. Not enough AI credits left today (429) also says how many there are, and the estimate. */
export class ImportRequestError extends AiRequestError {
  constructor(
    message: string,
    status: number,
    usage?: AiUsage,
    readonly left?: number,
    readonly estimate?: TokenEstimate,
  ) {
    super(message, status, usage);
  }
}

type ErrorBody = { error?: string; usage?: AiUsage; left?: number; estimate?: TokenEstimate };

/** GETs `path`, or POSTs `body` to it (every change is a POST: see backend/src/app.ts, CORS). */
async function call<T>(path: string, body?: unknown): Promise<T> {
  // Loaded when needed, like the AI assistant's requests (services/ai-api.ts).
  const { credentials, headers } = await signedInFetchOptions();
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/handwriting${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      credentials,
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ImportRequestError('Could not reach StudyMeAI. Check your internet connection and try again.', 0);
  }
  const answer = (await res.json().catch(() => null)) as (T & ErrorBody) | null;
  // Answered, but the answer didn't arrive whole: like no answer at all (status 0), as for the AI
  // assistant (services/ai-api.ts). Asking again is safe: the server answers an import as it is.
  if (res.ok && !answer) throw new ImportRequestError("The answer didn't arrive in full. Check your internet connection and try again.", 0);
  if (!res.ok || !answer) {
    const message =
      answer?.error ?? (res.status === 401 ? 'Your session ended. Please sign in again.' : `The server said ${res.status}.`);
    throw new ImportRequestError(message, res.status, answer?.usage, answer?.left, answer?.estimate);
  }
  return answer;
}

const at = (importId: string) => `/imports/${encodeURIComponent(importId)}`;
const fileAt = (importId: string, fileId: string) => `${at(importId)}/files/${encodeURIComponent(fileId)}`;

export const importApi = {
  /** Whether imports can be made, the limits, and the AI credits left today. */
  service: () => call<ImportService>(''),
  estimate: (input: { pages: number; mode: ImportMode; options: ImportOptions }) =>
    call<{ estimate: TokenEstimate; usage: AiUsage }>('/estimate', input),
  /** The student's recent imports that aren't saved yet, newest first. */
  list: () => call<{ imports: ImportSummary[] }>('/imports'),
  /** Makes an import with the app's own id; asking again with the same id answers the same import. */
  create: (input: { id: string; title?: string; folderId?: string | null }) => call<HandwritingImport>('/imports', input),
  get: (importId: string) => call<HandwritingImport>(at(importId)),
  /** Adds a file; PUT its bytes to `upload.url`, then call completeFile. */
  addFile: (importId: string, input: { id: string; name: string; size: number; mimeType: string }) =>
    call<{ file: ImportFile; upload: { key: string; url: string } }>(`${at(importId)}/files`, input),
  /** Checks an uploaded file by its contents: an error when it isn't a photo or PDF that can be read. */
  completeFile: (importId: string, fileId: string) => call<{ file: ImportFile }>(`${fileAt(importId, fileId)}/complete`, {}),
  removeFile: (importId: string, fileId: string) => call<{ ok: true }>(`${fileAt(importId, fileId)}/remove`, {}),
  start: (importId: string, input: StartInput) => call<HandwritingImport>(`${at(importId)}/start`, input),
  cancel: (importId: string) => call<HandwritingImport>(`${at(importId)}/cancel`, {}),
  retry: (importId: string) => call<HandwritingImport>(`${at(importId)}/retry`, {}),
  /** After the note is saved on the device: keeps the files it uses, removes the rest. */
  saved: (importId: string, input: { noteId: string; keepFiles: string[] }) => call<HandwritingImport>(`${at(importId)}/saved`, input),
  /** Throws the import away, with its files. */
  discard: (importId: string) => call<{ ok: true }>(`${at(importId)}/discard`, {}),
};
