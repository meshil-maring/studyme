import { router, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Linking, Platform, ScrollView, Switch, Text, View } from 'react-native';

import { Section, Stepper } from '@/components/stats/parts';
import { ReminderSection } from '@/components/stats/reminder-section';
import { Button, Icon, useColors } from '@/components/ui';
import { getNotificationPrefs, setNotificationPrefs } from '@/data/notifications';
import { listPaths, updatePath, type PathSummary } from '@/data/paths';
import type { AlertTime, NotificationPrefs } from '@/lib/notifications';
import { ALERT_LEAD } from '@/lib/path-alerts';
import { recallsChanged } from '@/lib/recall-events';
import { remindersChanged } from '@/lib/reminder-events';
import { notificationPermission, notificationsSupported, refreshStudyAlerts, type Permission } from '@/services/notifications';
import { refreshSessionAlerts } from '@/services/path-alerts';

const two = (n: number) => String(n).padStart(2, '0');

/** Time steppers change quickly; plan the notifications once the student stops. */
const PLAN_AFTER_MS = 800;

/**
 * URL: /notifications/settings — the gear on the Notifications screen. Which phone notifications
 * this device gets and when. Each is a local notification planned on the phone (services/
 * notifications.ts); the choices aren't synced, except each learning path's, which is the path's own.
 */
export default function NotificationSettingsScreen() {
  const db = useSQLiteContext();
  const colors = useColors();
  const supported = notificationsSupported();
  const [prefs, setPrefs] = useState<NotificationPrefs | null>(null);
  const [paths, setPaths] = useState<PathSummary[] | null>(null);
  const [permission, setPermission] = useState<Permission | null>(null);
  const known = useRef<Permission | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Plans everything again: after a change, or once notifications are allowed. */
  const planAll = useCallback(() => {
    void refreshStudyAlerts(db).catch((error: unknown) => console.warn('Could not plan notifications:', error));
    void refreshSessionAlerts(db).catch(() => undefined);
  }, [db]);

  const checkPermission = useCallback(
    async ({ ask = false } = {}) => {
      const now = await notificationPermission({ ask });
      // Allowed since last look (asked here, or in the phone's settings): what waited can go now.
      if (now === 'granted' && known.current !== null && known.current !== 'granted') planAll();
      known.current = now;
      setPermission(now);
      return now;
    },
    [planAll],
  );

  useFocusEffect(
    useCallback(() => {
      getNotificationPrefs(db).then(setPrefs);
      listPaths(db).then((all) => setPaths(all.filter((p) => p.status === 'active' || p.status === 'paused')));
      void checkPermission();
    }, [db, checkPermission]),
  );

  // Back from the phone's settings.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => state === 'active' && void checkPermission());
    return () => sub.remove();
  }, [checkPermission]);
  // Leaving the screen still plans what was changed.
  useEffect(
    () => () => {
      if (!timer.current) return;
      clearTimeout(timer.current);
      void refreshStudyAlerts(db).catch(() => undefined);
    },
    [db],
  );

  async function change(next: NotificationPrefs, turnedOn: boolean) {
    setPrefs(next);
    await setNotificationPrefs(db, next);
    // The banners inside the app follow the same switches.
    if (prefs && (next.calendarReminders !== prefs.calendarReminders || next.recallCards !== prefs.recallCards)) {
      remindersChanged();
      recallsChanged();
    }
    if (turnedOn) await checkPermission({ ask: true });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      void refreshStudyAlerts(db).catch(() => undefined);
    }, PLAN_AFTER_MS);
  }

  async function setPathNotify(path: PathSummary, notify: boolean) {
    setPaths((list) => list?.map((p) => (p.id === path.id ? { ...p, preferences: { ...p.preferences, notify } } : p)) ?? null);
    await updatePath(db, path.id, { preferences: { notify } });
    if (notify) await checkPermission({ ask: true });
    void refreshSessionAlerts(db).catch(() => undefined);
  }

  if (!supported) {
    return (
      <ScrollView className="flex-1 bg-page" contentContainerClassName="w-full max-w-xl self-center px-5 pb-10 pt-3">
        <Notice
          icon="phone-portrait-outline"
          title={Platform.OS === 'web' ? 'Notifications come on your phone' : 'Update the app for notifications'}
          text={
            Platform.OS === 'web'
              ? "Reminders, due reviews and the rest are sent by the StudyMeAI Android app. Here, the Notifications screen (the bell on Home) shows what needs you."
              : 'Notifications work in the newest version of the app. Update it to use them; the Notifications screen works already.'
          }
        />
        {prefs ? (
          <InAppReminders
            prefs={prefs}
            inApp
            onChange={(next) => {
              setPrefs(next);
              void setNotificationPrefs(db, next).then(() => {
                remindersChanged();
                recallsChanged();
              });
            }}
          />
        ) : null}
      </ScrollView>
    );
  }

  function setTimed(key: 'streakSaver' | 'dueReviews' | 'weeklySummary', value: AlertTime, turnedOn: boolean) {
    if (prefs) void change({ ...prefs, [key]: value }, turnedOn);
  }

  return (
    <ScrollView className="flex-1 bg-page" contentContainerClassName="w-full max-w-xl self-center px-5 pb-10 pt-3">
      {permission === 'undetermined' ? (
        <Notice
          icon="notifications-outline"
          title="Allow notifications"
          text="Your phone asks once whether StudyMeAI may send notifications. Without that, none of these can reach you."
          action={<Button label="Allow notifications" icon="notifications" onPress={() => void checkPermission({ ask: true })} />}
        />
      ) : permission === 'denied' ? (
        <Notice
          icon="notifications-off-outline"
          tone="alert"
          title="Notifications are off for StudyMeAI"
          text="Your choices here are kept, but nothing can reach you until you allow notifications in your phone's settings."
          action={<Button label="Open phone settings" icon="open-outline" variant="secondary" onPress={() => void Linking.openSettings()} />}
        />
      ) : null}

      <ReminderSection db={db} />

      {prefs ? (
        <>
          <TimedAlert
            title="Streak saver"
            label="Remind me when my streak needs me"
            note="In the evening, only on days your daily goal isn't met yet and you have a streak to keep."
            value={prefs.streakSaver}
            onChange={(value, on) => setTimed('streakSaver', value, on)}
          />
          <TimedAlert
            title="Due reviews"
            label="Tell me when reviews are due"
            note="In the morning, on days flashcards or Memories questions come back, saying how many."
            value={prefs.dueReviews}
            onChange={(value, on) => setTimed('dueReviews', value, on)}
          />
        </>
      ) : null}

      <Section title="Learning path sessions" note={`${ALERT_LEAD} minutes before each session. The same switch as in each path's settings.`}>
        {paths === null ? null : paths.length === 0 ? (
          <Text className="text-sm text-muted">Start a learning path to be reminded before each of its sessions.</Text>
        ) : (
          paths.map((path) => (
            <View key={path.id} className="flex-row items-center gap-3">
              <View className="flex-1">
                <Text className="text-sm font-semibold text-ink" numberOfLines={1}>
                  {path.title}
                </Text>
                {path.status === 'paused' ? <Text className="text-xs text-muted">Paused: no sessions until it’s resumed</Text> : null}
              </View>
              <Switch
                accessibilityLabel={`Remind me before ${path.title} sessions`}
                value={path.preferences.notify}
                onValueChange={(notify) => void setPathNotify(path, notify)}
                trackColor={{ true: colors.primary }}
              />
            </View>
          ))
        )}
      </Section>

      {prefs ? (
        <>
          <InAppReminders
            prefs={prefs}
            onChange={(next) => void change(next, (next.calendarReminders && !prefs.calendarReminders) || (next.recallCards && !prefs.recallCards))}
          />
          <Section title="AI results" note="When a roadmap or more questions finish while you're away from the app.">
            <View className="flex-row items-center justify-between gap-3">
              <Text className="flex-1 text-sm font-semibold text-ink">Tell me when AI work is ready</Text>
              <Switch
                accessibilityLabel="Tell me when AI work is ready"
                value={prefs.aiResults}
                onValueChange={(aiResults) => void change({ ...prefs, aiResults }, aiResults)}
                trackColor={{ true: colors.primary }}
              />
            </View>
          </Section>
          <TimedAlert
            title="Weekly summary"
            label="Send me a weekly summary"
            note="On Sundays: last week's study time, days, goals and XP."
            value={prefs.weeklySummary}
            onChange={(value, on) => setTimed('weeklySummary', value, on)}
          />
        </>
      ) : null}

      <Text className="mt-5 px-1 text-xs text-muted">
        Set on this device only: each phone has its own. On Android you can also mute each kind in the phone’s notification settings.
      </Text>
    </ScrollView>
  );
}

/**
 * Calendar reminders and "Recall me": each reminds at its own time. The switches cover the phone's
 * notifications and the banner inside the app (on the web, only the banner and the browser's own
 * notification, which is all there is there).
 */
function InAppReminders({ prefs, onChange, inApp = false }: { prefs: NotificationPrefs; onChange: (next: NotificationPrefs) => void; inApp?: boolean }) {
  const colors = useColors();
  return (
    <>
      <Section
        title="Calendar reminders"
        note={
          inApp
            ? 'A banner when a study session, reminder or exam on your Calendar comes, while StudyMeAI is open in this browser.'
            : 'At the time each study session, reminder or exam on your Calendar is set to remind you. To change one, open it on the Calendar.'
        }
      >
        <View className="flex-row items-center justify-between gap-3">
          <Text className="flex-1 text-sm font-semibold text-ink">Remind me of my calendar</Text>
          <Switch
            accessibilityLabel="Remind me of my calendar"
            value={prefs.calendarReminders}
            onValueChange={(calendarReminders) => onChange({ ...prefs, calendarReminders })}
            trackColor={{ true: colors.primary }}
          />
        </View>
        <Button label="Open the calendar" icon="calendar-outline" variant="secondary" onPress={() => router.push('/calendar')} />
      </Section>
      <Section title="Recall me" note="When a card you asked to see again while studying is ready to recall.">
        <View className="flex-row items-center justify-between gap-3">
          <Text className="flex-1 text-sm font-semibold text-ink">Remind me when a card is ready</Text>
          <Switch
            accessibilityLabel="Remind me when a Recall me card is ready"
            value={prefs.recallCards}
            onValueChange={(recallCards) => onChange({ ...prefs, recallCards })}
            trackColor={{ true: colors.primary }}
          />
        </View>
      </Section>
    </>
  );
}

/** A notification sent at a time of day: on or off, and when. */
function TimedAlert({
  title,
  label,
  note,
  value,
  onChange,
}: {
  title: string;
  label: string;
  note: string;
  value: AlertTime;
  onChange: (value: AlertTime, turnedOn: boolean) => void;
}) {
  const colors = useColors();
  return (
    <Section title={title} note={note}>
      <View className="flex-row items-center justify-between gap-3">
        <Text className="flex-1 text-sm font-semibold text-ink">{label}</Text>
        <Switch accessibilityLabel={label} value={value.enabled} onValueChange={(enabled) => onChange({ ...value, enabled }, enabled)} trackColor={{ true: colors.primary }} />
      </View>
      {value.enabled ? (
        <>
          <Stepper label="Hour" name={`${title} hour`} value={value.hour} text={two(value.hour)} step={1} min={0} max={23} onChange={(hour) => onChange({ ...value, hour }, false)} />
          <Stepper
            label="Minute"
            name={`${title} minute`}
            value={value.minute}
            text={two(value.minute)}
            step={5}
            min={0}
            max={55}
            onChange={(minute) => onChange({ ...value, minute }, false)}
          />
        </>
      ) : null}
    </Section>
  );
}

function Notice({
  icon,
  title,
  text,
  action,
  tone = 'primary',
}: {
  icon: 'notifications-outline' | 'notifications-off-outline' | 'phone-portrait-outline';
  title: string;
  text: string;
  action?: ReactNode;
  tone?: 'primary' | 'alert';
}) {
  const colors = useColors();
  return (
    <View className={`mt-2 gap-3 rounded-3xl border bg-card p-4 ${tone === 'alert' ? 'border-alert/50' : 'border-primary'}`}>
      <View className="flex-row items-center gap-3">
        <View className={`h-11 w-11 items-center justify-center rounded-2xl ${tone === 'alert' ? 'bg-alert/10' : 'bg-primary-soft'}`}>
          <Icon name={icon} size={22} color={tone === 'alert' ? colors.alert : colors.primary} />
        </View>
        <View className="flex-1">
          <Text className="text-base font-bold text-ink">{title}</Text>
          <Text className="text-sm text-muted">{text}</Text>
        </View>
      </View>
      {action}
    </View>
  );
}
