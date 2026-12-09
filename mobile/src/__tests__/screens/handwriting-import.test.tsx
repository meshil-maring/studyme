import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ReactNode } from 'react';

import HandwritingImportScreen from '@/app/handwriting-import';
import { createFolder } from '@/data/folders';
import { listNoteTabs } from '@/data/note-tabs';
import { getNote, listNoteAttachments } from '@/data/notes';
import { pickImages, pickPdfs, putFile } from '@/lib/attachment-files';
import { DEFAULT_OPTIONS } from '@/lib/handwriting-import';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { fetchAiStatus, runAi } from '@/services/ai-api';
import { filesApi } from '@/services/files-api';
import {
  importApi,
  ImportRequestError,
  type HandwritingImport,
  type ImportFile,
  type StartInput,
} from '@/services/handwriting-import-api';
import { mockRouter } from '@/test-utils/mock-router';
import { createTestQueryClient, TestQueryProvider } from '@/test-utils/query';
import { createTestDb } from '@/test-utils/test-db';

let mockDb: SQLiteDatabase;

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('@/providers/account-context', () => ({ useAccount: jest.fn(), useOptionalAccount: jest.fn() }));
jest.mock('@/services/auth-client', () => ({ authFetchOptions: jest.fn() }));
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(async () => true) }));
jest.mock('@/services/ai-api', () => {
  const actual = jest.requireActual('@/services/ai-api');
  const { useQuery } = jest.requireActual('@tanstack/react-query');
  const fetchAiStatus = jest.fn();
  return {
    ...actual,
    fetchAiStatus,
    runAi: jest.fn(),
    useAiStatus: (userId: string | null) =>
      useQuery({ queryKey: actual.aiStatusKey(userId), queryFn: () => fetchAiStatus(), enabled: userId !== null }),
  };
});
jest.mock('@/services/handwriting-import-api', () => ({
  ...jest.requireActual('@/services/handwriting-import-api'),
  importApi: {
    service: jest.fn(),
    estimate: jest.fn(),
    list: jest.fn(),
    create: jest.fn(),
    get: jest.fn(),
    addFile: jest.fn(),
    completeFile: jest.fn(),
    removeFile: jest.fn(),
    start: jest.fn(),
    cancel: jest.fn(),
    retry: jest.fn(),
    saved: jest.fn(),
    discard: jest.fn(),
  },
}));
jest.mock('@/services/files-api', () => ({
  filesApi: {
    upload: jest.fn(),
    downloadUrls: jest.fn(async (keys: string[]) => Object.fromEntries(keys.map((k) => [k, `https://files.example/${k}`]))),
    download: jest.fn(async (_url: string, file: { id: string }) => `file:///attachments/${file.id}`),
  },
}));
jest.mock('@/lib/attachment-files', () => ({
  ...jest.requireActual('@/lib/attachment-files'),
  pickImages: jest.fn(),
  pickPdfs: jest.fn(),
  takePhoto: jest.fn(),
  putFile: jest.fn(async () => undefined),
  readFileBlob: jest.fn(async () => ({ size: 120_000 })),
  keepFile: jest.fn(async (file: { name: string }) => `file:///kept/${file.name}`),
  openFile: jest.fn(async () => undefined),
}));

const usage = { used: 3, limit: 60, left: 57 };
const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false, syncNow: jest.fn(async () => undefined) };
const wrap = (children: ReactNode) => <TestQueryProvider client={createTestQueryClient()}>{children}</TestQueryProvider>;

function view(over: Partial<HandwritingImport> = {}): HandwritingImport {
  return {
    id: 'imp-1',
    status: 'draft',
    stage: null,
    mode: 'structured',
    options: DEFAULT_OPTIONS,
    title: '',
    folderId: null,
    pageCount: 0,
    pagesDone: 0,
    error: null,
    errorCode: null,
    tokensUsed: 0,
    noteId: null,
    createdAt: '2026-12-08T10:00:00.000Z',
    updatedAt: '2026-12-08T10:00:00.000Z',
    expiresAt: '2026-12-15T10:00:00.000Z',
    files: [],
    pages: [],
    result: null,
    ...over,
  };
}

const importFile = (id: string, name: string, over: Partial<ImportFile> = {}): ImportFile => ({
  id,
  name,
  kind: 'image',
  mimeType: 'image/jpeg',
  size: 120_000,
  width: 1000,
  height: 1400,
  pageCount: null,
  status: 'ready',
  error: null,
  key: `u/u1/${id}`,
  ...over,
});

/** The import as the server has it once both photos are read. */
function readyView(id: string, input: Pick<StartInput, 'pages' | 'mode' | 'options' | 'folderId'>, names: string[]): HandwritingImport {
  const [first, second] = input.pages;
  return view({
    id,
    status: 'ready',
    mode: input.mode,
    options: input.options,
    folderId: input.folderId ?? null,
    pageCount: 2,
    pagesDone: 2,
    tokensUsed: 7,
    files: input.pages.map((p, i) => importFile(p.fileId, names[i])),
    pages: input.pages.map((p, i) => ({ number: i + 1, fileId: p.fileId, pdfPage: null, status: 'done', error: null })),
    result: {
      title: 'Plant cells',
      language: 'en',
      summary: 'Chloroplasts make sugar from light.',
      tabs: [
        { kind: 'key_points', title: 'Key points', body: '- Chloroplasts make sugar\n- Cells have walls\n- Walls are made of cellulose' },
        { kind: 'qa', title: 'Questions & answers', body: 'Q: What makes sugar?\nA: Chloroplasts.\n\nQ: What are walls made of?\nA: Cellulose.' },
      ],
      diagrams: [
        {
          id: '1.1',
          page: 1,
          description: 'A plant cell',
          source: 'web',
          markup: ':::image web-1',
          files: [
            {
              fileId: 'web-1',
              key: 'u/u1/web-1',
              mimeType: 'image/png',
              name: 'Plant cell.png',
              caption: 'Reference picture: Plant cell. Provided by Wikimedia Commons (A. Author, CC BY-SA 4.0).',
              altText: 'A plant cell',
              sourceUrl: 'https://commons.wikimedia.org/wiki/File:Plant_cell.png',
            },
          ],
          credit: { provider: 'Wikimedia Commons', author: 'A. Author', license: 'CC BY-SA 4.0', url: 'https://commons.wikimedia.org/wiki/File:Plant_cell.png' },
        },
      ],
      checks: [{ kind: 'formula', page: 1, message: 'Check the formula for photosynthesis against the page.' }],
      extrasDone: true,
      extrasNote: '',
      diagramsDone: true,
      pages: [
        { number: 1, fileId: first.fileId, pdfPage: null, status: 'done', error: null, text: 'The [[?chloroplast]] makes sugar from [?].\n[[DIAGRAM 1.1]]', blank: false, quality: 'good' },
        { number: 2, fileId: second.fileId, pdfPage: null, status: 'done', error: null, text: 'Cells have walls.', blank: false, quality: 'good' },
      ],
      originals: input.pages.map((p, i) => ({
        fileId: p.fileId,
        key: `u/u1/${p.fileId}`,
        mimeType: 'image/jpeg',
        name: names[i],
        caption: '',
        altText: `Handwritten page: ${names[i]}`,
        sourceUrl: null,
      })),
    },
  });
}

const photo = (name: string) => ({ kind: 'image' as const, uri: `file:///cache/${name}`, name, mimeType: 'image/jpeg' });

let folder: string;
beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  folder = await createFolder(mockDb, { parentId: null, name: 'Biology' });
  mockRouter.useLocalSearchParams.mockReturnValue({});
  jest.mocked(useAccount).mockReturnValue(signedIn as never);
  jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage });
  jest.mocked(importApi.service).mockResolvedValue({
    enabled: true,
    modes: ['exact', 'structured', 'clean', 'exam'],
    limits: { maxPages: 20, maxFiles: 20, maxImageBytes: 10_000_000, maxPdfBytes: 25_000_000, webDiagrams: true },
    usage,
  });
  jest.mocked(importApi.list).mockResolvedValue({ imports: [] });
  jest.mocked(importApi.estimate).mockResolvedValue({ estimate: { low: 4, high: 8 }, usage });
  jest.mocked(importApi.create).mockImplementation(async (input) => view({ id: input.id, folderId: input.folderId ?? null }));
  jest.mocked(importApi.addFile).mockImplementation(async (_importId, input) => ({
    file: importFile(input.id, input.name, { status: 'pending', key: null }),
    upload: { key: `u/u1/${input.id}`, url: `https://upload.example/${input.id}` },
  }));
  jest.mocked(importApi.completeFile).mockImplementation(async (_importId, fileId) => ({ file: importFile(fileId, 'photo.jpg') }));
  jest.mocked(importApi.removeFile).mockResolvedValue({ ok: true });
  jest.mocked(importApi.discard).mockResolvedValue({ ok: true });
  jest.mocked(importApi.saved).mockImplementation(async (importId) => view({ id: importId, status: 'saved' }));
});

/** The draft import's id, once the screen has made it. */
const draftId = () => jest.mocked(importApi.create).mock.calls[0][0].id;

describe('Import handwritten notes', () => {
  it('uploads the pages, reads them in the order and way chosen, then saves the checked note with its tabs and pictures', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ folderId: folder });
    jest.mocked(pickImages).mockResolvedValue([photo('first.jpg'), photo('second.jpg')]);
    let input: StartInput | null = null;
    jest.mocked(importApi.start).mockImplementation(async (id, start) => {
      input = start;
      return view({ id, status: 'queued', mode: start.mode, options: start.options, pageCount: start.pages.length });
    });
    jest.mocked(importApi.get).mockImplementation(async (id) => readyView(id, input!, ['second.jpg', 'first.jpg']));
    await render(wrap(<HandwritingImportScreen />));

    await fireEvent.press(await screen.findByLabelText('Choose photos'));
    await waitFor(() => expect(importApi.completeFile).toHaveBeenCalledTimes(2));
    expect(importApi.create).toHaveBeenCalledWith({ id: expect.any(String), folderId: folder });
    expect(importApi.addFile).toHaveBeenCalledWith(draftId(), { id: expect.any(String), name: 'first.jpg', size: 120_000, mimeType: 'image/jpeg' });
    expect(putFile).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/upload\.example\//), 'file:///cache/first.jpg', 'image/jpeg');
    const [firstId, secondId] = jest.mocked(importApi.addFile).mock.calls.map((call) => call[1].id);

    // Second page first, exam-ready, no quiz.
    await fireEvent.press(screen.getByLabelText('Move page 2 up'));
    await fireEvent.press(screen.getByLabelText(/^Exam-ready notes:/));
    await fireEvent(screen.getByLabelText('Quiz tab'), 'valueChange', false);
    expect(await screen.findByText('This uses about 4–8 AI credits.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Import 2 pages'));

    await waitFor(() => expect(importApi.start).toHaveBeenCalled());
    expect(input).toEqual({
      pages: [{ fileId: secondId }, { fileId: firstId }],
      mode: 'exam',
      options: { ...DEFAULT_OPTIONS, quiz: false },
      title: undefined,
      folderId: folder,
    });

    // Checking it: settle the guess, type the word it couldn't read.
    expect(await screen.findByText('Words to check on this page (2)', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText('Check the formula for photosynthesis against the page.')).toBeTruthy();
    expect(screen.getByText(/A matching picture provided by Wikimedia Commons \(by A\. Author, CC BY-SA 4\.0\)/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('chloroplast looks right'));
    await fireEvent.press(screen.getByLabelText('Type the unreadable word'));
    await fireEvent.changeText(screen.getByLabelText('What the unreadable word says'), 'light');
    await fireEvent.press(screen.getByText('Use this'));
    expect(screen.queryByText(/Words to check on this page/)).toBeNull();

    await fireEvent.press(screen.getByText('Save note'));
    await waitFor(() => expect(mockRouter.router.replace).toHaveBeenCalled());
    const noteId = jest.mocked(mockRouter.router.replace).mock.calls[0][0].params.id as string;
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: noteId } });

    const note = await getNote(mockDb, noteId);
    expect(note).toMatchObject({ title: 'Plant cells', folderId: folder, style: 'plain' });
    expect(note?.body).toBe(
      'The chloroplast makes sugar from light.\n\n:::image web-1\n\nCells have walls.\n\n:::summary Summary\nChloroplasts make sugar from light.\n:::',
    );
    expect((await listNoteTabs(mockDb, noteId)).map((t) => t.title)).toEqual(['Key points', 'Questions & answers']);
    expect((await listNoteAttachments(mockDb, noteId)).map((a) => [a.remoteKey, a.uri])).toEqual([
      ['u/u1/web-1', 'file:///attachments/web-1'],
      [`u/u1/${secondId}`, 'file:///kept/second.jpg'],
      [`u/u1/${firstId}`, 'file:///kept/first.jpg'],
    ]);
    expect(importApi.saved).toHaveBeenCalledWith(draftId(), { noteId, keepFiles: ['web-1', secondId, firstId] });
    expect(signedIn.syncNow).toHaveBeenCalled();
  });

  it('shows each step while the pages are read, and can cancel and carry on', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ importId: 'imp-9' });
    const reading = view({ id: 'imp-9', status: 'processing', stage: 'reading', pageCount: 3, pagesDone: 1, title: 'Physics' });
    jest.mocked(importApi.get).mockResolvedValue(reading);
    jest.mocked(importApi.cancel).mockResolvedValue({ ...reading, status: 'cancelled', stage: null });
    jest.mocked(importApi.retry).mockResolvedValue({ ...reading, status: 'queued', stage: null });
    await render(wrap(<HandwritingImportScreen />));

    expect(await screen.findByText('Recognizing handwriting')).toBeTruthy();
    expect(screen.getByText('Page 2 of 3')).toBeTruthy();
    expect(screen.getByText('Uploading files')).toBeTruthy();
    expect(screen.getByText('Preparing your digital note')).toBeTruthy();

    jest.mocked(importApi.get).mockResolvedValue({ ...reading, status: 'cancelled', stage: null });
    await fireEvent.press(screen.getByText('Cancel import'));
    expect(importApi.cancel).toHaveBeenCalledWith('imp-9');
    expect(await screen.findByText(/You cancelled this import/)).toBeTruthy();

    jest.mocked(importApi.get).mockResolvedValue({ ...reading, status: 'queued', stage: null });
    await fireEvent.press(screen.getByText('Carry on'));
    expect(importApi.retry).toHaveBeenCalledWith('imp-9');
    expect(await screen.findByText('Cancel import')).toBeTruthy();
  });

  it("says when there aren't enough AI credits left today, and doesn't start", async () => {
    jest.mocked(pickImages).mockResolvedValue([photo('page.jpg')]);
    jest.mocked(importApi.estimate).mockResolvedValue({ estimate: { low: 9, high: 12 }, usage: { used: 55, limit: 60, left: 5 } });
    await render(wrap(<HandwritingImportScreen />));

    await fireEvent.press(await screen.findByLabelText('Choose photos'));
    expect(await screen.findByText(/This needs about 9 AI credits and you have 5 left today/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Import 1 page'));
    expect(importApi.start).not.toHaveBeenCalled();
  });

  it("says why a file can't be imported, and takes it off when it is removed", async () => {
    jest.mocked(pickPdfs).mockResolvedValue([{ kind: 'pdf', uri: 'file:///cache/notes.pdf', name: 'notes.pdf', mimeType: 'application/pdf' }]);
    jest
      .mocked(importApi.completeFile)
      .mockRejectedValue(new ImportRequestError('This PDF is locked with a password. Remove the password and try again.', 400));
    await render(wrap(<HandwritingImportScreen />));

    await fireEvent.press(await screen.findByLabelText('Choose PDFs'));
    expect(await screen.findByText('This PDF is locked with a password. Remove the password and try again.')).toBeTruthy();
    expect(importApi.addFile).toHaveBeenCalledWith(draftId(), expect.objectContaining({ name: 'notes.pdf', mimeType: 'application/pdf' }));
    await fireEvent.press(screen.getByText('Import 1 page'));
    expect(importApi.start).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText('Remove page 1'));
    await waitFor(() => expect(importApi.removeFile).toHaveBeenCalledWith(draftId(), expect.any(String)));
    expect(screen.getByText('Add pages to import')).toBeTruthy();
  });

  it("splits a PDF into its pages once it's checked", async () => {
    jest.mocked(pickPdfs).mockResolvedValue([{ kind: 'pdf', uri: 'file:///cache/notes.pdf', name: 'notes.pdf', mimeType: 'application/pdf' }]);
    jest.mocked(importApi.completeFile).mockImplementation(async (_importId, fileId) => ({
      file: importFile(fileId, 'notes.pdf', { kind: 'pdf', mimeType: 'application/pdf', pageCount: 3, width: null, height: null }),
    }));
    await render(wrap(<HandwritingImportScreen />));

    await fireEvent.press(await screen.findByLabelText('Choose PDFs'));
    expect(await screen.findByText('notes.pdf · page 3')).toBeTruthy();
    expect(screen.getByText('Import 3 pages')).toBeTruthy();
  });

  it('throws the import away when the screen is left before it starts', async () => {
    jest.mocked(pickImages).mockResolvedValue([photo('page.jpg')]);
    const { unmount } = await render(wrap(<HandwritingImportScreen />));
    await fireEvent.press(await screen.findByLabelText('Choose photos'));
    await waitFor(() => expect(importApi.completeFile).toHaveBeenCalled());

    await unmount();
    await waitFor(() => expect(importApi.discard).toHaveBeenCalledWith(draftId()));
  });

  it('picks up an import started before, showing the pages from the account', async () => {
    jest.mocked(importApi.list).mockResolvedValue({
      imports: [
        { id: 'imp-7', status: 'ready', stage: null, mode: 'clean', title: 'Old notes', folderId: null, pageCount: 2, pagesDone: 2, error: null, createdAt: '', updatedAt: '' },
        { id: 'imp-8', status: 'draft', stage: null, mode: 'clean', title: 'Never started', folderId: null, pageCount: 0, pagesDone: 0, error: null, createdAt: '', updatedAt: '' },
      ],
    });
    jest.mocked(importApi.get).mockResolvedValue(
      readyView('imp-7', { pages: [{ fileId: 'f-1' }, { fileId: 'f-2' }], mode: 'clean', options: DEFAULT_OPTIONS, folderId: null }, ['a.jpg', 'b.jpg']),
    );
    await render(wrap(<HandwritingImportScreen />));

    expect(await screen.findByText('Pick up where you left off')).toBeTruthy();
    expect(screen.queryByText('Never started')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Old notes: Ready to check. Open'));
    expect(await screen.findByText('Words to check on this page (2)')).toBeTruthy();

    await fireEvent.press(screen.getByText('Original page'));
    await waitFor(() => expect(filesApi.downloadUrls).toHaveBeenCalledWith(expect.arrayContaining(['u/u1/f-1', 'u/u1/web-1'])));
    expect(await screen.findByLabelText('Page 1 as you wrote it')).toBeTruthy();
  });

  describe('refining it with AI before saving', () => {
    const refinedAnswer = '## Simply put\n- The chloroplast [?] makes sugar.\n:::image drawing-1-1\n- Cells have walls.';

    async function openReady() {
      mockRouter.useLocalSearchParams.mockReturnValue({ importId: 'imp-7' });
      jest.mocked(importApi.get).mockResolvedValue(
        readyView('imp-7', { pages: [{ fileId: 'f-1' }, { fileId: 'f-2' }], mode: 'clean', options: DEFAULT_OPTIONS, folderId: null }, ['a.jpg', 'b.jpg']),
      );
      jest.mocked(runAi).mockResolvedValue({ body: refinedAnswer, usage: { ...usage, cost: 2 } } as never);
      await render(wrap(<HandwritingImportScreen />));
      expect(await screen.findByText('Words to check on this page (2)')).toBeTruthy();
    }

    /** Refine beside Save note, then the way chosen. */
    async function refine(way?: string) {
      await fireEvent.press(screen.getByLabelText('Refine with AI'));
      if (way) await fireEvent.press(screen.getByText(way));
      await fireEvent.press(screen.getByText('Refine the note'));
    }

    async function savedNote() {
      await fireEvent.press(screen.getByText('Save note'));
      await waitFor(() => expect(mockRouter.router.replace).toHaveBeenCalled());
      const noteId = jest.mocked(mockRouter.router.replace).mock.calls[0][0].params.id as string;
      return { noteId, note: await getNote(mockDb, noteId) };
    }

    it('refines the checked note the way chosen, shows it, and saves it with its drawings put back', async () => {
      await openReady();
      await fireEvent.press(screen.getByLabelText('Refine with AI'));
      await fireEvent.press(screen.getByText('Simplify'));
      expect(screen.getByText('2 words are still marked: the AI keeps them marked [?]. Check them first to have them refined too.')).toBeTruthy();
      await fireEvent.press(screen.getByText('Refine the note'));

      // The drawing goes as one line, so the AI never copies a picture.
      expect(runAi).toHaveBeenCalledWith('enhance_note', {
        title: 'Plant cells',
        body: 'The chloroplast [?] makes sugar from [?].\n\n:::image drawing-1-1\n\nCells have walls.',
        mode: 'simplify',
        instructions: undefined,
      });
      expect(await screen.findByText('Simplify: this is what is saved')).toBeTruthy();
      expect(screen.getByText('Simply put')).toBeTruthy();
      await fireEvent.press(screen.getByText('Done'));
      // Refine beside Save note says the AI version is the one saved.
      expect(screen.getByLabelText('Refined with AI: change it')).toBeTruthy();

      const { noteId, note } = await savedNote();
      expect(note?.body).toBe(
        '## Simply put\n- The chloroplast [?] makes sugar.\n\n:::image web-1\n\n- Cells have walls.\n\n:::summary Summary\nChloroplasts make sugar from light.\n:::',
      );
      expect((await listNoteTabs(mockDb, noteId)).map((t) => t.title)).toEqual(['Key points', 'Questions & answers']);
      expect(importApi.saved).toHaveBeenCalledWith('imp-7', { noteId, keepFiles: ['web-1', 'f-1', 'f-2'] });
    });

    it('edits the page, or the AI version once it is the one saved, from Edit beside Save note', async () => {
      await openReady();
      await fireEvent.press(screen.getByLabelText('Edit the text of this page'));
      await fireEvent.changeText(screen.getByLabelText('Text of page 1'), 'The [[?chloroplast]] makes sugar from light.\n[[DIAGRAM 1.1]]');
      await fireEvent.press(screen.getByLabelText('Done editing this page'));
      expect(screen.queryByLabelText('Text of page 1')).toBeNull();

      await refine();
      expect(runAi).toHaveBeenCalledWith('enhance_note', expect.objectContaining({ mode: 'improve', body: expect.stringContaining('from light.') }));
      await fireEvent.press(await screen.findByText('Done'));

      await fireEvent.press(screen.getByLabelText('Edit the AI version'));
      await fireEvent.changeText(screen.getByLabelText('Text of the AI version'), `${refinedAnswer}\n- Walls are made of cellulose.`);
      await fireEvent.press(screen.getByText('Done editing'));
      await fireEvent.press(screen.getByText('Done'));

      const { note } = await savedNote();
      expect(note?.body).toMatch(/^## Simply put\n[\s\S]*:::image web-1[\s\S]*- Walls are made of cellulose\.\n\n:::summary Summary/);
    });

    it('saves the pages instead when the student turns the AI version off', async () => {
      await openReady();
      await refine();
      await fireEvent(await screen.findByLabelText('Save the AI version'), 'valueChange', false);
      expect(screen.getByText('Off: your checked pages are saved as they are')).toBeTruthy();
      await fireEvent.press(screen.getByText('Done'));
      expect(screen.getByLabelText('Refine with AI')).toBeTruthy();

      const { note } = await savedNote();
      expect(note?.body).toBe(
        'The chloroplast [?] makes sugar from [?].\n\n:::image web-1\n\nCells have walls.\n\n:::summary Summary\nChloroplasts make sugar from light.\n:::',
      );
    });

    it('saves the pages when they change after refining, unless the student keeps the AI version', async () => {
      await openReady();
      await refine();
      await fireEvent.press(await screen.findByText('Done'));

      await fireEvent.press(screen.getByLabelText('chloroplast looks right'));
      expect(screen.getByLabelText('Refine with AI')).toBeTruthy();
      await fireEvent.press(screen.getByLabelText('Refine with AI'));
      expect(screen.getByText(/You changed your pages after the AI refined them/)).toBeTruthy();

      await fireEvent.press(screen.getByText('Save the earlier AI version anyway'));
      await fireEvent.press(screen.getByText('Done'));
      expect(screen.getByLabelText('Refined with AI: change it')).toBeTruthy();
      const { note } = await savedNote();
      expect(note?.body).toMatch(/^## Simply put\n/);
    });

    it('needs to be told what to change for "Your own", and says when the AI fails', async () => {
      await openReady();
      await refine('Your own');
      expect(runAi).not.toHaveBeenCalled();

      jest.mocked(runAi).mockRejectedValue(new Error('No AI credits left today.'));
      await fireEvent.changeText(screen.getByLabelText('What should change?'), 'Make a table');
      await fireEvent.press(screen.getByText('Refine the note'));
      expect(runAi).toHaveBeenCalledWith('enhance_note', expect.objectContaining({ mode: 'custom', instructions: 'Make a table' }));
      expect(await screen.findByText('No AI credits left today.')).toBeTruthy();
      await fireEvent.press(screen.getByLabelText('Close'));

      const { note } = await savedNote();
      expect(note?.body).toMatch(/^The chloroplast \[\?\] makes sugar/);
    });
  });
});
