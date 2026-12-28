import '../global.css';

import { Stack, useCanGoBack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useUniwind } from 'uniwind';

import { FeatureKeeper } from '@/components/account/feature-keeper';
import { DatabaseGate } from '@/components/database-gate';
import { ErrorRouteKeeper } from '@/components/error-route-keeper';
import { LevelUpWatcher } from '@/components/stats/level-up';
import { NotificationKeeper } from '@/components/notifications/notification-keeper';
import { RecallKeeper } from '@/components/notifications/recall-keeper';
import { BannerStack } from '@/components/notifications/reminder-banner';
import { ReminderKeeper } from '@/components/notifications/reminder-keeper';
import { PathCalendarKeeper } from '@/components/paths/calendar-keeper';
import { StudyPill } from '@/components/study/study-pill';
import { DialogHost } from '@/components/ui/dialog-host';
import { AppError, ScreenError } from '@/components/ui/error-screen';
import { HeaderHomeButton } from '@/components/ui/header-home-button';
import { useColors } from '@/components/ui';
import { FocusSoundProvider } from '@/providers/focus-sound';
import { PomodoroProvider } from '@/providers/pomodoro';
import { AppTextProvider, useAppText } from '@/providers/app-text';
import { ReadingSizeProvider } from '@/providers/reading-size';
import { ThemeProvider } from '@/providers/theme';
import { TimeFormatProvider } from '@/providers/time-format';
import { AccountProvider } from '@/providers/account';
import { QueryProvider } from '@/providers/query';
import { headerOptions } from '@/lib/header-options';
import { moveToLocalhostIfNeeded } from '@/lib/dev-host';
import { applyDeviceScale } from '@/lib/device-scale';
import { installCrashReporting } from '@/services/crash-reports';

// Development on the web: 127.0.0.1 can't reach the localhost server, so switch (lib/dev-host.ts).
moveToLocalhostIfNeeded();

// Tablets (iPad, Android tablets) draw everything larger (lib/device-scale.ts).
applyDeviceScale();

// Errors nothing else catches are reported to the server, like those the error screens below show
// (services/crash-reports.ts).
installCrashReporting();

// A screen that fails while it is drawn shows ScreenError in its place, its header and the tab bar still there;
// anything else that fails shows AppError instead of the app (components/ui/error-screen.tsx). Without them, an
// error in one screen took down the whole app. Expo Router still marks the setting unstable, so
// components/ui/__tests__/error-screen.test.tsx checks that it works.
export const unstable_settings = { screenErrorBoundary: ScreenError };
export { AppError as ErrorBoundary };

// The bottom tabs (Home, Notes, Flashcards, More) live in (tabs)/.
// Screens opened from them (a deck, a study session…) are stacked on top here,
// so the tab bar is hidden while studying.
export default function RootLayout() {
  return (
    // The local database (data/db.ts); copes with it being open in another browser tab.
    <DatabaseGate>
      {/* Cache for server data — not for decks and notes, which are local (services/queries.ts). */}
      <QueryProvider>
        {/* Signed-in user and sync with their account (providers/account.tsx). */}
        <AccountProvider>
          {/* Light or dark colours, from Settings → Appearance (providers/theme.tsx). */}
          <ThemeProvider>
            {/* Times as 5:30 pm or 17:30, from Settings (providers/time-format.tsx). */}
            <TimeFormatProvider>
            {/* Text size and font for the whole app, from Settings (providers/app-text.tsx). */}
            <AppTextProvider>
            {/* Text size for notes and flashcards, from Settings (providers/reading-size.tsx). */}
            <ReadingSizeProvider>
              {/* Music / rain to study to; keeps playing across screens (providers/focus-sound.tsx). */}
              <FocusSoundProvider>
              {/* Pomodoro timer; keeps counting across screens (providers/pomodoro.tsx). */}
              <PomodoroProvider>
              <RootStack />
              </PomodoroProvider>
              </FocusSoundProvider>
            </ReadingSizeProvider>
            </AppTextProvider>
            </TimeFormatProvider>
          </ThemeProvider>
        </AccountProvider>
      </QueryProvider>
    </DatabaseGate>
  );
}

/** The screens, with what sits over them; inside the providers so the header follows Settings. */
function RootStack() {
  const colors = useColors();
  const { theme } = useUniwind();
  const appText = useAppText();
  // False when the screen showing was opened straight from a link (nothing behind it).
  const canGoBack = useCanGoBack();
  return (
    <>
      <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
      {/* Learning-path calendars: missed sessions and reminders, on open (components/paths/calendar-keeper.tsx). */}
      <PathCalendarKeeper />
      {/* Phone notifications: opening what's tapped, planning the streak saver and the rest (components/notifications/notification-keeper.tsx). */}
      <NotificationKeeper />
      {/* Which plan features the student has, for the screens that lock some (components/account/feature-keeper.tsx). */}
      <FeatureKeeper />
      {/* Celebrates reaching a new XP level, wherever the student is (components/stats/level-up.tsx). */}
      <LevelUpWatcher />
      {/* Which screen is showing, for error reports (components/error-route-keeper.tsx). */}
      <ErrorRouteKeeper />
      <Stack
        screenOptions={{
          ...headerOptions(colors, appText),
          contentStyle: { backgroundColor: colors.page },
          // A screen opened straight from a link (or after Google sign-in on the web) has
          // nothing to go back to, so its back button goes Home instead of disappearing.
          ...(canGoBack ? {} : { headerLeft: () => <HeaderHomeButton /> }),
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="new-revision" options={{ title: 'Create Revision' }} />
        <Stack.Screen
          name="welcome"
          options={{ headerShown: false, presentation: 'fullScreenModal', gestureEnabled: false }}
        />
        <Stack.Screen name="help-menu" options={{ title: 'Help' }} />
        <Stack.Screen name="notifications" options={{ title: 'Notifications' }} />
        <Stack.Screen name="notifications/settings" options={{ title: 'Notification settings' }} />
        <Stack.Screen name="help" options={{ title: 'Help & guide' }} />
        <Stack.Screen name="help/[topic]" options={{ title: 'Help' }} />
        <Stack.Screen name="favorites" options={{ title: 'Favourites' }} />
        <Stack.Screen name="recall" options={{ title: 'Recall me' }} />
        <Stack.Screen name="calendar" options={{ title: 'Calendar' }} />
        <Stack.Screen name="calendar/reminder" options={{ title: '', presentation: 'modal' }} />
        <Stack.Screen name="calendar/study" options={{ title: '', presentation: 'modal' }} />
        <Stack.Screen name="study-sessions" options={{ title: 'Study sessions' }} />
        <Stack.Screen name="calendar/plan" options={{ title: 'Plan with AI', presentation: 'modal' }} />
        <Stack.Screen name="bin" options={{ title: 'Recycle bin' }} />
        <Stack.Screen name="consistency" options={{ title: 'Consistency' }} />
        {/* Has its own header (app/stats.tsx). */}
        <Stack.Screen name="stats" options={{ headerShown: false }} />
        <Stack.Screen name="progress/study" options={{ title: 'Study statistics' }} />
        <Stack.Screen name="progress/flashcards" options={{ title: 'Flashcard statistics' }} />
        <Stack.Screen name="progress/subjects" options={{ title: 'Subjects' }} />
        <Stack.Screen name="progress/deck/[id]" options={{ title: '' }} />
        <Stack.Screen name="progress/achievements" options={{ title: 'Achievements' }} />
        <Stack.Screen name="progress/reports" options={{ title: 'Reports' }} />
        <Stack.Screen name="progress/insights" options={{ title: 'Learning insights' }} />
        <Stack.Screen name="progress/quizzes" options={{ title: 'Quiz statistics' }} />
        <Stack.Screen name="progress/settings" options={{ title: 'Study settings' }} />
        <Stack.Screen name="card-editor" options={{ title: '', presentation: 'modal' }} />
        <Stack.Screen name="coming-soon" options={{ title: '' }} />
        <Stack.Screen name="account" options={{ title: 'Account' }} />
        <Stack.Screen name="account/profile" options={{ title: 'Profile' }} />
        <Stack.Screen name="account/security" options={{ title: 'Security' }} />
        <Stack.Screen name="account/privacy" options={{ title: 'Privacy & notifications' }} />
        <Stack.Screen name="account/manage" options={{ title: 'Account management' }} />
        <Stack.Screen name="account/users" options={{ title: 'Users' }} />
        <Stack.Screen name="plans" options={{ title: 'Plans' }} />
        <Stack.Screen name="offer/[code]" options={{ title: 'Offer' }} />
        <Stack.Screen name="settings" options={{ title: 'Settings' }} />
        <Stack.Screen name="connect-ai" options={{ title: 'Connect AI' }} />
        <Stack.Screen name="ai-note" options={{ title: 'Make a note with AI', presentation: 'modal' }} />
        <Stack.Screen name="note-ai" options={{ title: 'AI assistant', presentation: 'modal' }} />
        <Stack.Screen name="ai" options={{ title: 'AI tools' }} />
        <Stack.Screen name="summarize" options={{ title: 'Summarize', presentation: 'modal' }} />
        <Stack.Screen name="handwriting-ai" options={{ title: 'Type with AI', presentation: 'modal' }} />
        <Stack.Screen name="handwriting-import" options={{ title: 'Import handwritten notes', presentation: 'modal' }} />
        <Stack.Screen name="card-coach" options={{ title: 'Flashcard coach' }} />
        <Stack.Screen name="anki-import" options={{ title: 'Import from AnkiDroid' }} />
        <Stack.Screen name="ai-cards" options={{ title: 'Cards with AI', presentation: 'modal' }} />
        <Stack.Screen name="quizzes" options={{ title: 'Quizzes' }} />
        <Stack.Screen name="quiz-new" options={{ title: 'New quiz', presentation: 'modal' }} />
        <Stack.Screen name="quiz/[id]" options={{ title: '' }} />
        <Stack.Screen name="quiz-play" options={{ title: 'Quiz' }} />
        <Stack.Screen name="paths" options={{ title: 'Learning paths' }} />
        <Stack.Screen name="paths/new" options={{ title: 'New learning path', presentation: 'modal' }} />
        <Stack.Screen name="paths/[id]" options={{ title: '' }} />
        <Stack.Screen name="paths/[id]/schedule" options={{ title: 'Schedule' }} />
        <Stack.Screen name="paths/[id]/progress" options={{ title: 'Progress' }} />
        <Stack.Screen name="paths/[id]/practice/index" options={{ title: 'Practice' }} />
        <Stack.Screen name="paths/[id]/projects" options={{ title: 'Projects' }} />
        <Stack.Screen name="paths/[id]/settings" options={{ title: 'Path settings' }} />
        <Stack.Screen name="paths/[id]/topic/[nodeId]" options={{ title: '' }} />
        <Stack.Screen name="paths/[id]/practice/[nodeId]" options={{ title: 'Practice' }} />
        <Stack.Screen name="paths/[id]/external/[nodeId]" options={{ title: 'Use another AI' }} />
        <Stack.Screen name="paths/[id]/exercise/[exerciseId]" options={{ title: '' }} />
        <Stack.Screen name="assistant" options={{ title: 'Study assistant' }} />
        <Stack.Screen name="assistant/[id]" options={{ title: 'Study assistant' }} />
        {/* One screen per folder, so the path at the top can jump back to it. */}
        <Stack.Screen name="folder/[id]" options={{ title: '' }} dangerouslySingular />
        <Stack.Screen name="note/[id]" options={{ title: '' }} />
        <Stack.Screen name="shared/[token]" options={{ title: 'Shared note' }} />
        <Stack.Screen name="tag/[id]" options={{ title: '' }} />
        <Stack.Screen name="note-editor" options={{ title: '', presentation: 'modal' }} />
        <Stack.Screen name="note-cards" options={{ title: 'Make flashcards', presentation: 'modal' }} />
        <Stack.Screen name="note-flashcards" options={{ title: 'Flashcards from note' }} />
      </Stack>
      {/* Timer and sound controls floating over every screen while either is on (components/study/study-pill.tsx). */}
      <StudyPill />
      {/* Reminders that come while the app is open, one under the other at the top (components/notifications/reminder-banner.tsx):
          Calendar reminders (components/notifications/reminder-keeper.tsx) and "Time to recall" for Recall me cards
          (components/notifications/recall-keeper.tsx), with the browser's notification on the web. */}
      <BannerStack>
        <ReminderKeeper />
        <RecallKeeper />
      </BannerStack>
      {/* Every question, message and short notice, over whatever is showing (components/ui/dialog-host.tsx). */}
      <DialogHost />
    </>
  );
}
