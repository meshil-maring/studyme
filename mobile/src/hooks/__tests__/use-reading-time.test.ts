import { renderHook } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';

import * as studyTime from '@/data/study-time';
import { MAX_READING_SECONDS, useReadingTime } from '@/hooks/use-reading-time';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('@/data/events', () => ({ newEventId: () => 'visit' }));
jest.mock('@/data/study-time', () => ({ studyTags: jest.fn(async () => ({ pathId: null, nodeId: null })), recordTime: jest.fn() }));

const db = {} as SQLiteDatabase;
const saved = () => jest.mocked(studyTime.recordTime).mock.calls.reduce((sum, call) => sum + call[4], 0);

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
});
afterEach(() => jest.useRealTimers());

async function read(seconds: number) {
  const view = await renderHook(() => useReadingTime(db, 'n1'));
  jest.advanceTimersByTime(seconds * 1000);
  await view.unmount();
  // Saving waits for the path lookup (a promise).
  await Promise.resolve();
  await Promise.resolve();
}

describe('reading time', () => {
  it('ignores a glance', async () => {
    await read(20);
    expect(saved()).toBe(0);
  });

  it('records the whole visit once it is long enough', async () => {
    await read(50);
    expect(saved()).toBe(50);
    expect(studyTime.recordTime).toHaveBeenLastCalledWith(db, 'visit', { kind: 'reading', noteId: 'n1' }, { pathId: null, nodeId: null }, expect.any(Number));
  });

  it('stops counting a note left open', async () => {
    await read(MAX_READING_SECONDS * 3);
    expect(saved()).toBe(MAX_READING_SECONDS);
  });
});
