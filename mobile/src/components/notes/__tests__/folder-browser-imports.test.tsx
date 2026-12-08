import { render, screen } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';

import { FolderBrowser } from '@/components/notes/folder-browser';
import { createFolder } from '@/data/folders';
import { useOptionalAccount } from '@/providers/account-context';
import { importApi, type ImportSummary } from '@/services/handwriting-import-api';
import { TestQueryProvider } from '@/test-utils/query';
import { createTestDb } from '@/test-utils/test-db';

// Handwritten notes imports not saved yet show at the top of the notes list, above New: every one at
// the top level, and inside a folder the ones that will be saved in it.

let mockDb: SQLiteDatabase;

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/providers/account-context', () => ({
  ...jest.requireActual('@/providers/account-context'),
  useOptionalAccount: jest.fn(),
}));
jest.mock('@/services/handwriting-import-api', () => ({
  ...jest.requireActual('@/services/handwriting-import-api'),
  importApi: { list: jest.fn() },
}));

const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false };

const reading = (id: string, title: string, folderId: string | null): ImportSummary => ({
  id,
  status: 'processing',
  stage: 'reading',
  mode: 'structured',
  title,
  folderId,
  pageCount: 4,
  pagesDone: 0,
  error: null,
  createdAt: '2026-12-08T10:00:00.000Z',
  updatedAt: '2026-12-08T10:00:00.000Z',
});

/** Whether `first` is drawn before `then` on the screen, top to bottom. */
function drawnBefore(first: string, then: string): boolean {
  const tree = JSON.stringify(screen.toJSON());
  const a = tree.indexOf(JSON.stringify(first));
  const b = tree.indexOf(JSON.stringify(then));
  return a !== -1 && b !== -1 && a < b;
}

const show = (folderId: string | null) =>
  render(
    <TestQueryProvider>
      <FolderBrowser folderId={folderId} emptyText="Nothing here" />
    </TestQueryProvider>,
  );

let biology: string;
beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  biology = await createFolder(mockDb, { parentId: null, name: 'Biology' });
  await createFolder(mockDb, { parentId: biology, name: 'Cells' });
  jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
  jest.mocked(importApi.list).mockResolvedValue({
    imports: [reading('imp-1', 'Into biology', biology), reading('imp-2', 'Loose pages', null)],
  });
});

it('shows every import being read at the top level, above New', async () => {
  await show(null);

  expect(await screen.findByText('Into biology')).toBeTruthy();
  expect(screen.getByText('Loose pages')).toBeTruthy();
  expect(await screen.findByText('Biology')).toBeTruthy();
  expect(drawnBefore('Loose pages', 'New')).toBe(true);
  expect(drawnBefore('Into biology', 'Biology')).toBe(true);
});

it('inside a folder, shows the imports going into it, above New', async () => {
  await show(biology);

  expect(await screen.findByText('Into biology')).toBeTruthy();
  expect(screen.queryByText('Loose pages')).toBeNull();
  expect(await screen.findByText('Cells')).toBeTruthy();
  expect(drawnBefore('Into biology', 'New')).toBe(true);
});

it('shows nothing extra for a guest', async () => {
  jest.mocked(useOptionalAccount).mockReturnValue({ ...signedIn, user: null } as never);
  await show(null);

  expect(await screen.findByText('Biology')).toBeTruthy();
  expect(screen.queryByText('Into biology')).toBeNull();
  expect(importApi.list).not.toHaveBeenCalled();
});
