import { EncryptedPDFError, ParseSpeeds, PDFDocument } from 'pdf-lib';
import sharp from 'sharp';

import { imageDimensions, MAX_IMAGE_SIDE, mb, sniffImageType, type ImageType } from '../files/images.ts';

// Checking the files a student imports (photos of handwritten pages, and PDFs) from their own
// bytes, never from their name or the type the phone says, and taking single pages out of a PDF so
// each can be read on its own.

/** A PDF with more pages than this isn't opened at all (an import reads at most HANDWRITING_MAX_PAGES of them). */
export const MAX_PDF_PAGES = 300;

/** The types an import takes, by what the bytes really are. */
export const IMPORT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
export type ImportType = (typeof IMPORT_TYPES)[number];

export type CheckedFile =
  | { kind: 'image'; mimeType: ImageType; width: number; height: number; size: number }
  | { kind: 'pdf'; mimeType: 'application/pdf'; pageCount: number; size: number };

/** A file that can't be imported, with a message for the student; `status` is the HTTP status to answer with. */
export class ImportFileError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 413 | 415 = 415,
  ) {
    super(message);
  }
}

/** "%PDF-" near the start: PDF readers allow a little junk before it, up to 1 KB. */
export function looksLikePdf(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, 1024)).toString('latin1');
  return head.includes('%PDF-');
}

/** "image/JPG; x" → "image/jpeg"; null for a type an import doesn't take. */
export function importType(value: string | null | undefined): ImportType | null {
  const type = (value ?? '').split(';')[0].trim().toLowerCase();
  const aliased = type === 'image/jpg' || type === 'image/pjpeg' ? 'image/jpeg' : type;
  return (IMPORT_TYPES as readonly string[]).includes(aliased) ? (aliased as ImportType) : null;
}

/**
 * Opens a PDF, waiting between objects so a big one doesn't hold up the server's other requests.
 * pdf-lib opens some broken files without complaint and fails only when asked for their pages, so
 * that is asked here too.
 */
export async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    const doc = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Medium, updateMetadata: false });
    doc.getPageCount();
    doc.getPages();
    return doc;
  } catch (error) {
    if (error instanceof EncryptedPDFError) {
      throw new ImportFileError('This PDF is protected with a password. Save a copy without the password, then import that.');
    }
    throw new ImportFileError('This PDF is damaged, or not really a PDF.');
  }
}

/** One page of a PDF (1 = the first) as a PDF of its own, with what it shows (pictures, fonts). */
export async function pdfPage(doc: PDFDocument, page: number): Promise<Uint8Array> {
  if (!Number.isInteger(page) || page < 1 || page > doc.getPageCount()) throw new ImportFileError(`This PDF has no page ${page}.`, 400);
  const single = await PDFDocument.create();
  const [copied] = await single.copyPages(doc, [page - 1]);
  single.addPage(copied);
  return single.save({ useObjectStreams: true });
}

/**
 * Checks an uploaded file: a JPEG, PNG or WebP photo that opens and isn't too big, or a PDF that
 * opens without a password and has pages. Anything else is refused, whatever its name says.
 */
export async function checkImportFile(
  bytes: Uint8Array,
  limits: { maxImageBytes: number; maxPdfBytes: number },
): Promise<CheckedFile> {
  if (bytes.length === 0) throw new ImportFileError('The file is empty.', 400);

  const imageType = sniffImageType(bytes);
  if (imageType) {
    if (bytes.length > limits.maxImageBytes) {
      throw new ImportFileError(`Photos can be up to ${mb(limits.maxImageBytes)}; this one is ${mb(bytes.length)}.`, 413);
    }
    const size = imageDimensions(bytes, imageType);
    if (!size || size.width < 1 || size.height < 1) throw new ImportFileError('This photo is damaged: its size could not be read.');
    if (size.width > MAX_IMAGE_SIDE || size.height > MAX_IMAGE_SIDE) {
      throw new ImportFileError(`Photos can be at most ${MAX_IMAGE_SIDE} pixels wide or tall.`, 413);
    }
    // The header can claim anything: open the picture itself.
    try {
      const meta = await sharp(bytes, { failOn: 'error', limitInputPixels: MAX_IMAGE_SIDE * MAX_IMAGE_SIDE }).metadata();
      if (!meta.width || !meta.height) throw new Error('no size');
    } catch {
      throw new ImportFileError('This photo is damaged and could not be opened.');
    }
    return { kind: 'image', mimeType: imageType, width: size.width, height: size.height, size: bytes.length };
  }

  if (looksLikePdf(bytes)) {
    if (bytes.length > limits.maxPdfBytes) {
      throw new ImportFileError(`PDFs can be up to ${mb(limits.maxPdfBytes)}; this one is ${mb(bytes.length)}.`, 413);
    }
    const doc = await loadPdf(bytes);
    const pageCount = doc.getPageCount();
    if (pageCount < 1) throw new ImportFileError('This PDF has no pages.');
    if (pageCount > MAX_PDF_PAGES) {
      throw new ImportFileError(`This PDF has ${pageCount} pages; it can have up to ${MAX_PDF_PAGES}. Split it into smaller files.`, 413);
    }
    return { kind: 'pdf', mimeType: 'application/pdf', pageCount, size: bytes.length };
  }

  throw new ImportFileError('Only photos (JPG, PNG or WebP) and PDF files can be imported, and this file is neither.');
}
