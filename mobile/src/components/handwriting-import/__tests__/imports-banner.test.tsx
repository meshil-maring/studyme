import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { ImportsInProgress, importsShownIn } from '@/components/handwriting-import/imports-banner';
import { useOptionalAccount } from '@/providers/account-context';
import { importApi, type ImportSummary } from '@/services/handwriting-import-api';
import { mockRouter } from '@/test-utils/mock-router';
import { TestQueryProvider } from '@/test-utils/query';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('@/providers/account-context', () => ({ useOptionalAccount: jest.fn() }));
jest.mock('@/services/handwriting-import-api', () => ({
  ...jest.requireActual('@/services/handwriting-import-api'),
  importApi: { list: jest.fn() },
}));

const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false };

function summary(over: Partial<ImportSummary>): ImportSummary {
  return {
    id: 'imp-1',
    status: 'processing',
    stage: 'reading',
    mode: 'structured',
    title: '',
    folderId: null,
    pageCount: 5,
    pagesDone: 1,
    error: null,
    createdAt: '2026-12-08T10:00:00.000Z',
    updatedAt: '2026-12-08T10:00:00.000Z',
    ...over,
  };
}

const show = (folderId: string | null) =>
  render(
    <TestQueryProvider>
      <ImportsInProgress folderId={folderId} />
    </TestQueryProvider>,
  );

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
});

describe('importsShownIn', () => {
  const all = [
    summary({ id: 'a', status: 'processing', folderId: null }),
    summary({ id: 'b', status: 'ready', folderId: 'bio' }),
    summary({ id: 'c', status: 'failed', folderId: 'chem' }),
    summary({ id: 'd', status: 'queued', folderId: 'bio' }),
    summary({ id: 'e', status: 'cancelled', folderId: null }),
    summary({ id: 'f', status: 'draft', folderId: 'bio' }),
  ];

  it('shows every import being read, ready or stopped at the top level, and not cancelled or unstarted ones', () => {
    expect(importsShownIn(all, null).map((j) => j.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('shows inside a folder only the imports whose note goes in it', () => {
    expect(importsShownIn(all, 'bio').map((j) => j.id)).toEqual(['b', 'd']);
    expect(importsShownIn(all, 'maths')).toEqual([]);
  });
});

describe('ImportsInProgress', () => {
  it('shows an import being read, how far it has got, and opens it', async () => {
    jest.mocked(importApi.list).mockResolvedValue({ imports: [summary({ title: 'Plant cells' })] });
    await show(null);

    expect(await screen.findByText('Plant cells')).toBeTruthy();
    expect(screen.getByText('Recognizing handwriting · page 2 of 5')).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Handwritten notes import, Plant cells. Recognizing handwriting · page 2 of 5'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/handwriting-import', params: { importId: 'imp-1' } });
  });

  it('says when one is ready to check, and when one stopped', async () => {
    jest.mocked(importApi.list).mockResolvedValue({
      imports: [summary({ id: 'r', status: 'ready', stage: null, pagesDone: 5 }), summary({ id: 'f', status: 'failed', stage: null, title: 'Chemistry' })],
    });
    await show(null);

    expect(await screen.findByText('Ready to check · 5 pages. Tap to check it and save it.')).toBeTruthy();
    expect(screen.getByText('Handwritten notes')).toBeTruthy();
    expect(screen.getByText('Chemistry')).toBeTruthy();
    expect(screen.getByText('Stopped · Tap to see why and try again.')).toBeTruthy();
  });

  it('inside a folder, shows only the imports that will be saved there', async () => {
    jest.mocked(importApi.list).mockResolvedValue({
      imports: [summary({ id: 'here', title: 'Into biology', folderId: 'bio' }), summary({ id: 'there', title: 'Into chemistry', folderId: 'chem' })],
    });
    await show('bio');

    expect(await screen.findByText('Into biology')).toBeTruthy();
    expect(screen.queryByText('Into chemistry')).toBeNull();
  });

  it('lists three, and the rest are on the import screen', async () => {
    jest.mocked(importApi.list).mockResolvedValue({
      imports: ['1', '2', '3', '4'].map((n) => summary({ id: n, title: `Import ${n}` })),
    });
    await show(null);

    expect(await screen.findByText('Import 3')).toBeTruthy();
    expect(screen.queryByText('Import 4')).toBeNull();
    await fireEvent.press(screen.getByText('See all 4 imports'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/handwriting-import');
  });

  it('shows nothing when there is nothing to show, or for a guest', async () => {
    jest.mocked(importApi.list).mockResolvedValue({ imports: [summary({ status: 'cancelled' })] });
    await show(null);
    await waitFor(() => expect(importApi.list).toHaveBeenCalledTimes(1));
    expect(screen.toJSON()).toBeNull();

    jest.clearAllMocks();
    jest.mocked(useOptionalAccount).mockReturnValue({ ...signedIn, user: null } as never);
    await show(null);
    expect(screen.toJSON()).toBeNull();
    expect(importApi.list).not.toHaveBeenCalled();
  });
});
