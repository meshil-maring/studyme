import { fireEvent, render, screen } from '@testing-library/react-native';

import { FolderTrail } from '@/components/notes/folder-browser';
import { mockRouter } from '@/test-utils/mock-router';

// The way to a folder at the top of Notes: one row, with the folders in the middle as dots when the
// names don't fit. There is no real layout in tests, so each says where the last name was drawn.

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => ({}) }));

const LESSONS = { id: 'f-1', name: 'Learning paths' };
const PATH = { id: 'f-2', name: 'AI Engineer Interview Preparation' };
const STAGE = '1. Stage 1 — HR, Communication & Resume';

const drawn = (row: number) =>
  fireEvent(screen.getByTestId('trail-last'), 'layout', { nativeEvent: { layout: { x: 0, y: row * 28, width: 200, height: 28 } } });

beforeEach(() => jest.clearAllMocks());

it('shows every name when they fit on one row', async () => {
  await render(<FolderTrail path={[LESSONS, PATH]} current={STAGE} />);
  await drawn(0);
  expect(screen.getByText('Learning paths')).toBeOnTheScreen();
  expect(screen.queryByText('…')).toBeNull();
  expect(screen.queryByLabelText('Show on one row')).toBeNull();
});

it('turns the folders in the middle into dots when they do not, and shows them all on a tap', async () => {
  await render(<FolderTrail path={[LESSONS, PATH]} current={STAGE} />);
  await drawn(2);
  expect(screen.getAllByText('…')).toHaveLength(2);
  expect(screen.getByLabelText('Go to Home')).toBeOnTheScreen();
  expect(screen.getByLabelText('Go to Notes')).toBeOnTheScreen();
  expect(screen.getByText(STAGE)).toBeOnTheScreen();
  expect(screen.queryByText('Learning paths')).toBeNull();

  await fireEvent.press(screen.getByLabelText('Show every folder: Learning paths, AI Engineer Interview Preparation'));
  await drawn(2);
  expect(screen.queryByText('…')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Go to Learning paths'));
  expect(mockRouter.router.dismissTo).toHaveBeenLastCalledWith({ pathname: '/folder/[id]', params: { id: 'f-1' } });

  await fireEvent.press(screen.getByLabelText('Show on one row'));
  expect(screen.getAllByText('…')).toHaveLength(2);
});

it('keeps the folder a note is in as a link, and never shows more than two dots', async () => {
  const deep = ['Class 10', 'Physics', 'Term 2', 'Waves'].map((name, i) => ({ id: `d-${i}`, name }));
  await render(<FolderTrail path={deep} />);
  await drawn(1);
  expect(screen.getAllByText('…')).toHaveLength(2);
  expect(screen.getByLabelText('Show every folder: Class 10, Physics, Term 2')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Go to Waves'));
  expect(mockRouter.router.dismissTo).toHaveBeenLastCalledWith({ pathname: '/folder/[id]', params: { id: 'd-3' } });
});

it('measures again for other names', async () => {
  await render(<FolderTrail path={[LESSONS, PATH]} current={STAGE} />);
  await drawn(1);
  expect(screen.getAllByText('…')).toHaveLength(2);
  await screen.rerender(<FolderTrail path={[LESSONS]} current="Python" />);
  expect(screen.queryByText('…')).toBeNull();
  expect(screen.getByText('Learning paths')).toBeOnTheScreen();
});
