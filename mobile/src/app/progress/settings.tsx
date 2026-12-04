import { GoalSettings } from '@/components/stats/goals-section';
import { StatsScreen } from '@/components/stats/parts';
import { ReminderSection } from '@/components/stats/reminder-section';
import { useStudyData } from '@/hooks/use-study-data';

/**
 * Study settings, from Consistency & Stats (its Settings button, or the Daily Goal box): the daily
 * and weekly goals the streak and statistics are measured against, and the study reminder.
 */
export default function StudySettingsScreen() {
  const { db, data, failed, reload } = useStudyData();
  return (
    <StatsScreen data={data} failed={failed} reload={reload}>
      {(loaded) => (
        <>
          <GoalSettings db={db} data={loaded} today={new Date()} />
          <ReminderSection db={db} />
        </>
      )}
    </StatsScreen>
  );
}
