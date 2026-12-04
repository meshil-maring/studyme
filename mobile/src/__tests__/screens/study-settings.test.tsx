import { fireEvent, render, screen } from '@testing-library/react-native';

import StudySettingsScreen from '@/app/progress/settings';
import * as analytics from '@/data/analytics';
import * as goals from '@/data/goals';
import { studyData } from '@/test-utils/study-data';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/data/analytics', () => ({ loadStudyData: jest.fn() }));
jest.mock('@/data/goals', () => ({ saveGoals: jest.fn(async () => {}) }));
jest.mock('@/services/reminders', () => ({ remindersSupported: () => false, applyReminder: jest.fn() }));

const load = jest.mocked(analytics.loadStudyData);
const hourADay = [{ day: '2026-01-01', goals: { dailyMinutes: 60, weeklyMinutes: 300, weeklyDays: 5 } }];

beforeEach(() => jest.clearAllMocks());

describe('Study settings', () => {
  it('changes the goals, and can undo a change before saving', async () => {
    load.mockResolvedValue(studyData({ goals: hourADay }));
    await render(<StudySettingsScreen />);

    expect(await screen.findByText('60 min')).toBeOnTheScreen();
    expect(screen.queryByText('Save goals')).toBeNull(); // nothing changed yet
    await fireEvent.press(screen.getByLabelText('More: Minutes a day'));
    expect(screen.getByText('65 min')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Cancel'));
    expect(screen.getByText('60 min')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Less: Minutes a day'));
    await fireEvent.press(screen.getByText('Save goals'));

    expect(goals.saveGoals).toHaveBeenCalledWith(expect.anything(), { dailyMinutes: 55, weeklyMinutes: 300, weeklyDays: 5 });
    expect(await screen.findByText('Saved. Your new goals count from today.')).toBeOnTheScreen();
    expect(screen.queryByText('Save goals')).toBeNull();
  });

  it('starts from the default goal, and has the study reminder', async () => {
    load.mockResolvedValue(studyData());
    await render(<StudySettingsScreen />);

    expect(await screen.findByText('30 min')).toBeOnTheScreen();
    expect(screen.getByText(/Reminders work in the newest Android app/)).toBeOnTheScreen();
  });
});
