import {
  acceptAllGuesses,
  countMarks,
  currentStep,
  expandPdf,
  importProgress,
  importStatusLabel,
  markPieces,
  movePage,
  noteBody,
  noteFiles,
  pageKey,
  refinedNoteBody,
  refineSource,
  reviewText,
  settleMark,
  stepsFor,
  uploadType,
  wordsToCheck,
  type ImportPageItem,
} from '@/lib/handwriting-import';
import type { DiagramResult, ResultFile } from '@/services/handwriting-import-api';

const file = (fileId: string, extra: Partial<ResultFile> = {}): ResultFile => ({
  fileId,
  key: `u/user-1/${fileId}`,
  mimeType: 'image/jpeg',
  name: `${fileId}.jpg`,
  caption: '',
  altText: '',
  sourceUrl: null,
  ...extra,
});

const webDiagram: DiagramResult = {
  id: '1.1',
  page: 1,
  description: 'A plant cell',
  source: 'web',
  markup: ':::image crop-1\n:::image web-1',
  files: [file('crop-1', { caption: 'Your drawing (page 1)' }), file('web-1', { sourceUrl: 'https://commons.wikimedia.org/wiki/File:Cell.png' })],
  credit: { provider: 'Wikimedia Commons', author: 'A. Author', license: 'CC BY-SA 4.0', url: 'https://commons.wikimedia.org/wiki/File:Cell.png' },
};

describe('the pages', () => {
  const pages: ImportPageItem[] = ['a', 'b', 'c'].map((id) => ({ key: id, fileId: id, pdfPage: null }));

  it('moves a page one place earlier or later, and not past either end', () => {
    expect(movePage(pages, 1, -1).map((p) => p.fileId)).toEqual(['b', 'a', 'c']);
    expect(movePage(pages, 1, 1).map((p) => p.fileId)).toEqual(['a', 'c', 'b']);
    expect(movePage(pages, 0, -1)).toBe(pages);
    expect(movePage(pages, 2, 1)).toBe(pages);
  });

  it("puts a checked PDF's pages where the PDF was", () => {
    const withPdf = [pages[0], { key: 'pdf', fileId: 'pdf', pdfPage: null }, pages[1]];
    expect(expandPdf(withPdf, 'pdf', 3).map((p) => p.key)).toEqual(['a', pageKey('pdf', 1), 'pdf:2', 'pdf:3', 'b']);
    expect(expandPdf(pages, 'pdf', 3)).toBe(pages);
  });

  it('uploads photos as JPEG unless they are PNG or WEBP, and PDFs as PDFs', () => {
    expect(uploadType({ kind: 'pdf', mimeType: null })).toBe('application/pdf');
    expect(uploadType({ kind: 'image', mimeType: 'image/PNG' })).toBe('image/png');
    expect(uploadType({ kind: 'image', mimeType: 'image/webp' })).toBe('image/webp');
    expect(uploadType({ kind: 'image', mimeType: 'image/heic' })).toBe('image/jpeg');
    expect(uploadType({ kind: 'image', mimeType: null })).toBe('image/jpeg');
  });
});

describe('how far an import has got', () => {
  const job = (status: string, stage: string | null, pagesDone = 0, pageCount = 4) =>
    ({ status, stage, pagesDone, pageCount }) as Parameters<typeof importProgress>[0] & object;

  it('names the step it is at', () => {
    expect(currentStep(null)).toBe('uploading');
    expect(currentStep(job('draft', null))).toBe('uploading');
    expect(currentStep(job('queued', null))).toBe('preparing');
    expect(currentStep(job('processing', 'reading'))).toBe('reading');
    expect(currentStep(job('ready', null))).toBe('done');
  });

  it('moves on page by page while reading', () => {
    expect(importProgress(job('processing', 'reading', 0))).toBeCloseTo(0.1);
    expect(importProgress(job('processing', 'reading', 2))).toBeCloseTo(0.4);
    expect(importProgress(job('processing', 'checking'))).toBeCloseTo(0.85);
    expect(importProgress(job('ready', null))).toBe(1);
  });

  it("skips organizing for an exact transcription, and says the spec's steps", () => {
    expect(stepsFor('exact').map((s) => s.label)).not.toContain('Organizing content');
    expect(stepsFor('structured').map((s) => s.label)).toEqual([
      'Uploading files',
      'Preparing pages',
      'Recognizing handwriting',
      'Organizing content',
      'Checking recognition quality',
      'Preparing your digital note',
      'Completed',
    ]);
  });

  it('labels recent imports', () => {
    expect(importStatusLabel({ status: 'ready', stage: null })).toBe('Ready to check');
    expect(importStatusLabel({ status: 'processing', stage: 'organizing' })).toBe('Organizing content');
    expect(importStatusLabel({ status: 'failed', stage: null })).toBe('Stopped');
  });
});

describe('the marks', () => {
  const text = 'The [[?mitochondria]] makes [?] for the cell.\n[[DIAGRAM 1.1]]\nIt has [[?two]] membranes, and [?] too.';

  it('finds guesses, unreadable words and drawings in order', () => {
    expect(markPieces(text).filter((p) => p.kind !== 'text')).toEqual([
      { kind: 'unsure', guess: 'mitochondria', index: 0 },
      { kind: 'unreadable', index: 0 },
      { kind: 'diagram', page: 1, id: '1.1' },
      { kind: 'unsure', guess: 'two', index: 1 },
      { kind: 'unreadable', index: 1 },
    ]);
    expect(countMarks(text)).toEqual({ unsure: 2, unreadable: 2 });
    expect(markPieces('[[DIAGRAM 3]]')).toEqual([{ kind: 'diagram', page: 3, id: null }]);
  });

  it('lists the words to check with a little of the text around them', () => {
    const words = wordsToCheck(text);
    expect(words).toHaveLength(4);
    expect(words[0]).toMatchObject({ kind: 'unsure', guess: 'mitochondria', before: 'The', after: 'makes [?] for the cell.' });
    expect(words[1]).toMatchObject({ kind: 'unreadable', index: 0, before: 'The mitochondria makes' });
  });

  it('settles one mark at a time, and leaves it for a blank answer', () => {
    const once = settleMark(text, 'unsure', 1, ' three ');
    expect(once).toContain('It has three membranes');
    expect(once).toContain('[[?mitochondria]]');
    expect(settleMark(text, 'unreadable', 1, 'cristae')).toContain('and cristae too.');
    expect(settleMark(text, 'unreadable', 0, '   ')).toBe(text);
    expect(acceptAllGuesses(text)).toBe('The mitochondria makes [?] for the cell.\n[[DIAGRAM 1.1]]\nIt has two membranes, and [?] too.');
  });

  it('highlights them for checking, with the drawings as the note shows them', () => {
    const shown = reviewText(text, [webDiagram]);
    expect(shown).toContain('==mitochondria (?)== makes ==[?]==');
    expect(shown).toContain('\n\n:::image crop-1\n:::image web-1\n\n');
    expect(reviewText('[[DIAGRAM 2.4]]', [webDiagram])).toBe('*[Drawing on page 2]*');
  });
});

describe('the saved note', () => {
  it('marks unchecked guesses, puts the pictures in, says what is missing and ends with the summary', () => {
    const body = noteBody({
      title: 'Cells',
      pages: [
        { number: 1, status: 'done', text: '# Cells\n\nThe [[?mitochondria]] makes [?].\n[[DIAGRAM 1.1]]\nEnd of page one.' },
        { number: 2, status: 'failed', text: '' },
        { number: 3, status: 'done', text: '   ' },
        { number: 4, status: 'done', text: 'Page four.' },
      ],
      diagrams: [webDiagram],
      summary: 'Cells make energy.',
    });
    expect(body).toBe(
      [
        'The mitochondria [?] makes [?].',
        '',
        ':::image crop-1',
        ':::image web-1',
        '',
        'End of page one.',
        '',
        "*[Page 2 couldn't be read: see the original page.]*",
        '',
        'Page four.',
        '',
        ':::summary Summary',
        'Cells make energy.',
        ':::',
      ].join('\n'),
    );
  });

  it("keeps the pictures of the drawings the note shows, and the original pages when they're kept", () => {
    const originals = [file('photo-1'), file('scan', { mimeType: 'application/pdf', name: 'scan.pdf' })];
    const kept = noteFiles({ diagrams: [webDiagram], originals }, 'Text\n\n:::image crop-1\n:::image web-1', true);
    expect(kept.map((f) => [f.fileId, f.kind])).toEqual([
      ['crop-1', 'image'],
      ['web-1', 'image'],
      ['photo-1', 'image'],
      ['scan', 'pdf'],
    ]);
    // The drawing's mark was deleted while checking, and the pages aren't kept.
    expect(noteFiles({ diagrams: [webDiagram], originals }, 'Text only', false)).toEqual([]);
    // Refined by AI, which kept only the reference picture.
    expect(noteFiles({ diagrams: [webDiagram], originals }, 'Text\n\n:::image web-1', false).map((f) => f.fileId)).toEqual(['web-1']);
  });
});

describe('refining it with AI', () => {
  const svgDiagram: DiagramResult = {
    id: '2.1',
    page: 2,
    description: 'A graph',
    source: 'svg',
    markup: ':::diagram Redrawn by AI from the drawing on page 2: check it against the page\n<svg viewBox="0 0 10 10"></svg>\n:::',
    files: [],
    credit: null,
  };
  const pages = [
    { number: 1, status: 'done' as const, text: '# Cells\n\nThe [[?nucleus]] holds DNA.\n[[DIAGRAM 1.1]]' },
    { number: 2, status: 'done' as const, text: 'Growth [?] over time.\n[[DIAGRAM 2.1]]' },
  ];

  it('sends the note without its summary, each drawing one line, guesses still marked', () => {
    expect(refineSource({ title: 'Cells', pages, diagrams: [webDiagram, svgDiagram] })).toBe(
      'The nucleus [?] holds DNA.\n\n:::image drawing-1-1\n\nGrowth [?] over time.\n\n:::image drawing-2-1',
    );
  });

  it("puts the drawings back in the AI's version, drops lines it made up, and ends with the summary", () => {
    const body = refinedNoteBody({
      title: 'Cells',
      text: '# Cells\n\n## The nucleus\n- Holds **DNA** [?]\n:::image drawing-1-1\n:::image not-ours\n\n## Growth\n:::image DRAWING-2-1\n:::image drawing-9-9',
      diagrams: [webDiagram, svgDiagram],
      summary: 'Cells hold DNA.',
    });
    expect(body).toBe(
      [
        '## The nucleus',
        '- Holds **DNA** [?]',
        '',
        ':::image crop-1',
        ':::image web-1',
        '',
        '## Growth',
        '',
        ':::diagram Redrawn by AI from the drawing on page 2: check it against the page',
        '<svg viewBox="0 0 10 10"></svg>',
        ':::',
        '',
        ':::summary Summary',
        'Cells hold DNA.',
        ':::',
      ].join('\n'),
    );
  });

  it('shows a drawing left out as it is now, not as it was when the AI refined the note', () => {
    const leftOut = { ...webDiagram, markup: '*[Drawing on page 1: A plant cell]*', files: [] };
    expect(refinedNoteBody({ title: 'Cells', text: 'Text\n:::image drawing-1-1', diagrams: [leftOut], summary: '' })).toBe(
      'Text\n\n*[Drawing on page 1: A plant cell]*',
    );
  });
});
