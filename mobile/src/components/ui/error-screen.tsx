import { router, useCanGoBack, type ErrorBoundaryProps } from 'expo-router';
import { useEffect } from 'react';
import { Platform, Text, View } from 'react-native';

import { Button, Icon, useColors } from '@/components/ui';
import { reportError } from '@/services/crash-reports';

/**
 * Shown in place of a screen that fails while it is drawn. Its header and the tab bar stay, so the student can
 * try again or go somewhere else. The root layout gives it to every screen (app/_layout.tsx).
 */
export function ScreenError({ error, retry }: ErrorBoundaryProps) {
  const canGoBack = useCanGoBack();
  return (
    <ErrorMessage
      where="screen"
      text="This screen ran into a problem. Your saved notes and flashcards are safe."
      error={error}
      retry={retry}
      back={canGoBack ? () => router.back() : undefined}
    />
  );
}

/**
 * Shown in place of the whole app when something outside the screens fails: what sits over them, or what they
 * all run inside. It needs none of the app's providers, as it is shown instead of them (app/_layout.tsx).
 */
export function AppError({ error, retry }: ErrorBoundaryProps) {
  const restart = Platform.OS === 'web' ? 'reload the page' : 'close the app and open it again';
  return (
    <ErrorMessage
      where="app"
      text={`StudyMeAI ran into a problem. Your saved notes and flashcards are safe. If trying again doesn't help, ${restart}.`}
      error={error}
      retry={retry}
    />
  );
}

function ErrorMessage({
  where,
  text,
  error,
  retry,
  back,
}: ErrorBoundaryProps & { where: 'screen' | 'app'; text: string; back?: () => void }) {
  const colors = useColors();
  // Reported to the server, once for each error (services/crash-reports.ts).
  useEffect(() => {
    void reportError(error, where);
  }, [error, where]);
  return (
    <View className="flex-1 items-center justify-center bg-page px-8">
      <View className="mb-5 h-20 w-20 items-center justify-center rounded-3xl" style={{ backgroundColor: colors.badFill }}>
        <Icon name="alert-circle-outline" size={36} color={colors.badIcon} />
      </View>
      <Text accessibilityRole="header" className="mb-2 text-center text-xl font-bold text-ink">
        Something went wrong
      </Text>
      <Text className="mb-6 max-w-xs text-center text-base leading-6 text-muted">{text}</Text>
      <View className="w-full max-w-xs gap-3">
        <Button label="Try again" icon="refresh" onPress={() => void retry()} />
        {back ? <Button label="Go back" icon="arrow-back" variant="secondary" onPress={back} /> : null}
      </View>
      {/* What went wrong, for a student to pass on when they report it. */}
      {error.message ? (
        <Text selectable numberOfLines={4} className="mt-6 max-w-xs text-center text-xs text-muted">
          Details: {error.message}
        </Text>
      ) : null}
    </View>
  );
}
