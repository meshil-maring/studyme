import { fireEvent, render, screen } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';

import { checkLevelUp, LevelUpCelebration } from '@/components/stats/level-up';
import { recordStudyTime } from '@/data/activity';
import { achievements } from '@/lib/achievements';
import { mockRouter } from '@/test-utils/mock-router';
import { activity, studyData } from '@/test-utils/study-data';
import { createTestDb } from '@/test-utils/test-db';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);

describe('noticing a new level', () => {
  let db: SQLiteDatabase;
  beforeEach(async () => {
    db = await createTestDb();
  });

  it('remembers the level the first time, then celebrates each new level once', async () => {
    expect(await checkLevelUp(db)).toBeNull(); // level 1, remembered
    await recordStudyTime(db, 3600); // an hour: minutes, streak, goal and badges
    const up = await checkLevelUp(db);
    expect(up?.from).toBe(1);
    expect(up?.xp.level).toBeGreaterThanOrEqual(2);
    expect(await checkLevelUp(db)).toBeNull(); // already seen
  });

  it("doesn't celebrate levels earned before it first looked", async () => {
    await recordStudyTime(db, 3600);
    expect(await checkLevelUp(db)).toBeNull();
  });
});

describe('the celebration', () => {
  const today = new Date(2026, 2, 11, 12);
  const xp = achievements(studyData({ activity: activity(['2026-03-10', 100, 7200], ['2026-03-11', 100, 7200]) }), today).level;

  it('shows the new level and how far to the next, and opens achievements', async () => {
    const onClose = jest.fn();
    await render(<LevelUpCelebration up={{ from: xp.level - 2, xp }} onClose={onClose} />);

    expect(screen.getByText('Level up!')).toBeOnTheScreen();
    expect(screen.getByLabelText(`Level up! You reached level ${xp.level}`)).toBeOnTheScreen();
    expect(screen.getByText(new RegExp(`^Up 2 levels at once, from ${xp.level - 2} to ${xp.level}`))).toBeOnTheScreen();
    expect(screen.getByText(`${xp.next - xp.points} to level ${xp.level + 1}`)).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('See achievements'));
    expect(onClose).toHaveBeenCalled();
    expect(mockRouter.router.push).toHaveBeenCalledWith('/progress/achievements');
  });

  it('closes with Keep going', async () => {
    const onClose = jest.fn();
    await render(<LevelUpCelebration up={{ from: xp.level - 1, xp }} onClose={onClose} />);
    await fireEvent.press(screen.getByText('Keep going'));
    expect(onClose).toHaveBeenCalled();
  });
});
