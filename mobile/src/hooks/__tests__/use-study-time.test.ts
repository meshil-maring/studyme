import { renderHook } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';

import * as studyTime from '@/data/study-time';
import { MIN_VISIT_SECONDS, useStudyTime } from '@/hooks/use-study-time';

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

async function visit(seconds: number) {
  const view = await renderHook(() => useStudyTime(db, { kind: 'quiz' }));
  jest.advanceTimersByTime(seconds * 1000);
  await view.unmount();
  await Promise.resolve();
  await Promise.resolve();
}

describe('study time on a quiz, exercise or topic', () => {
  it("doesn't count opening one for a moment, so a glance can't keep a streak going", async () => {
    await visit(MIN_VISIT_SECONDS - 5);
    expect(saved()).toBe(0);
  });

  it('counts the whole visit once it is long enough', async () => {
    await visit(MIN_VISIT_SECONDS + 10);
    expect(saved()).toBe(MIN_VISIT_SECONDS + 10);
  });
});
