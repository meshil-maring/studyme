import { router } from 'expo-router';

import { GoalSettings } from '@/components/stats/goals-section';
import { Row, Section, StatsScreen } from '@/components/stats/parts';
import { ReminderSection } from '@/components/stats/reminder-section';
import { useStudyData } from '@/hooks/use-study-data';

/**
 * Study settings, from Consistency & Stats (its Settings button, or the Daily Goal box): the daily
 * and weekly goals the streak and statistics are measured against, and the study reminder. The
 * other notifications are in Notification settings (app/notifications/settings.tsx).
 */
export default function StudySettingsScreen() {
  const { db, data, failed, reload } = useStudyData();
  return (
    <StatsScreen data={data} failed={failed} reload={reload}>
      {(loaded) => (
        <>
          <GoalSettings db={db} data={loaded} today={new Date()} />
          <ReminderSection db={db} />
          <Section title="More notifications">
            <Row
              label="Notification settings"
              detail="Streak saver, due reviews, path sessions, AI results and a weekly summary"
              onPress={() => router.push('/notifications/settings')}
            />
          </Section>
        </>
      )}
    </StatsScreen>
  );
}
