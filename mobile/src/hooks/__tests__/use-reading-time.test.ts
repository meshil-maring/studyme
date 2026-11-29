import { renderHook } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';

import * as activity from '@/data/activity';
import * as events from '@/data/events';
import { MAX_READING_SECONDS, useReadingTime } from '@/hooks/use-reading-time';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('@/data/activity', () => ({ recordStudyTime: jest.fn() }));
jest.mock('@/data/events', () => ({ newEventId: () => 'visit', addReadingTime: jest.fn() }));

const db = {} as SQLiteDatabase;
const saved = () => jest.mocked(activity.recordStudyTime).mock.calls.reduce((sum, [, seconds]) => sum + seconds, 0);

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
});
afterEach(() => jest.useRealTimers());

async function read(seconds: number) {
  const view = await renderHook(() => useReadingTime(db, 'n1'));
  jest.advanceTimersByTime(seconds * 1000);
  await view.unmount();
}

describe('reading time', () => {
  it('ignores a glance', async () => {
    await read(20);
    expect(saved()).toBe(0);
  });

  it('records the whole visit once it is long enough', async () => {
    await read(50);
    expect(saved()).toBe(50);
    expect(events.addReadingTime).toHaveBeenLastCalledWith(db, 'visit', 'n1', expect.any(Number));
  });

  it('stops counting a note left open', async () => {
    await read(MAX_READING_SECONDS * 3);
    expect(saved()).toBe(MAX_READING_SECONDS);
  });
});
