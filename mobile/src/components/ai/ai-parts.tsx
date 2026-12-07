import { QueryClientContext } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useCallback, useContext, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View, type TextStyle } from 'react-native';

import { Button, EmptyState, Icon, type IconName, useColors } from '@/components/ui';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { aiStatusKey, useAiStatus, type AiUsage } from '@/services/ai-api';

// Pieces the AI assistant's screens share (app/ai-note.tsx, app/note-ai.tsx, app/note-cards.tsx).

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

/**
 * Shows `children` only when the assistant can be used: signed in, and set up on the server.
 * Otherwise says why, with a way forward (sign in).
 */
export function AiGate({ children }: { children: ReactNode }) {
  const { user, isPending } = useAccount();
  const status = useAiStatus(user?.id ?? null);

  if (isPending || (user && status.isPending)) return <View className="flex-1 bg-page" />;
  if (!user) {
    return (
      <EmptyState
        icon="sparkles-outline"
        title="Sign in to use the AI assistant"
        text="The assistant writes notes, improves them, and makes flashcards and practice questions for you. It needs a free StudyMeAI account."
        action={<Button label="Sign in" icon="person-circle-outline" onPress={() => router.push('/account')} />}
      />
    );
  }
  if (status.isError || !status.data) {
    return (
      <EmptyState
        icon="cloud-offline-outline"
        title="Can't reach StudyMeAI"
        text="The AI assistant needs an internet connection. Check yours and try again."
        action={<Button label="Try again" icon="refresh" variant="secondary" onPress={() => void status.refetch()} />}
      />
    );
  }
  if (!status.data.enabled) {
    return (
      <EmptyState
        icon="construct-outline"
        title="AI assistant coming soon"
        text="It isn't switched on yet. Meanwhile you can connect ChatGPT or Claude to make notes, flashcards and learning paths."
        action={<Button label="Connect an AI app" icon="link-outline" variant="secondary" onPress={() => router.push('/connect-ai')} />}
      />
    );
  }
  return <>{children}</>;
}

/**
 * `children` once the assistant can be used; otherwise, in a small space (a pop-up), why not: sign
 * in, offline, or not switched on. `onLeave` closes the pop-up before going to sign in.
 */
export function AiInlineGate({ children, onLeave }: { children: ReactNode; onLeave?: () => void }) {
  const colors = useColors();
  const { user, isPending } = useAccount();
  const status = useAiStatus(user?.id ?? null);
  if (isPending || (user && status.isPending)) {
    return <ActivityIndicator className="py-6" color={colors.primary} />;
  }
  let message: string | null = null;
  let action: React.ReactNode = null;
  if (!user) {
    message = 'Sign in to use the AI assistant. It needs a free StudyMeAI account.';
    action = (
      <Button
        label="Sign in"
        icon="person-circle-outline"
        onPress={() => {
          onLeave?.();
          router.push('/account');
        }}
      />
    );
  } else if (status.isError || !status.data) {
    message = "Can't reach StudyMeAI. The AI assistant needs an internet connection.";
    action = <Button label="Try again" icon="refresh" variant="secondary" onPress={() => void status.refetch()} />;
  } else if (!status.data.enabled) {
    message = "The AI assistant isn't switched on yet.";
  }
  if (message) {
    return (
      <View className="gap-3">
        <Text className="text-sm leading-5 text-ink">{message}</Text>
        {action}
      </View>
    );
  }
  return <>{children}</>;
}

/** Keeps the "AI tokens left today" count up to date after a request answers. */
export function useUpdateAiUsage() {
  // Read without useQueryClient, which throws where there is no query cache (some tests).
  const client = useContext(QueryClientContext);
  const user = useOptionalAccount()?.user ?? null;
  return useCallback(
    (usage: AiUsage | undefined) => {
      if (!usage || !client) return;
      client.setQueryData(aiStatusKey(user?.id ?? null), (old: { usage: AiUsage } | undefined) =>
        old ? { ...old, usage } : old,
      );
    },
    [client, user?.id],
  );
}

/** "Used 2 AI tokens · 48 of 60 left today". Each request costs what it took: small jobs 1, big ones more. */
export function AiUsageLine() {
  const { user } = useAccount();
  const usage = useAiStatus(user?.id ?? null).data?.usage;
  if (!usage) return null;
  return (
    <Text className={`text-center text-xs ${usage.left === 0 ? 'text-alert' : 'text-muted'}`}>
      {usage.left === 0
        ? `No AI tokens left today (${usage.limit} a day). More tomorrow.`
        : usage.cost
          ? `Used ${usage.cost} AI ${usage.cost === 1 ? 'token' : 'tokens'} · ${usage.left} of ${usage.limit} left today`
          : `${usage.left} of ${usage.limit} AI tokens left today`}
    </Text>
  );
}

/** Shown while the AI writes. */
export function AiWorking({ label }: { label: string }) {
  const colors = useColors();
  return (
    <View className="items-center gap-3 rounded-3xl border border-line bg-card px-6 py-10">
      <ActivityIndicator size="large" color={colors.primary} />
      <Text className="text-center text-base font-semibold text-ink">{label}</Text>
      <Text className="text-center text-sm text-muted">This can take up to a minute.</Text>
    </View>
  );
}

export function AiErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const colors = useColors();
  return (
    <View className="gap-3 rounded-2xl border border-alert/40 bg-alert/10 p-4">
      <View className="flex-row items-start gap-3">
        <Icon name="alert-circle-outline" size={22} color={colors.alert} />
        <Text className="flex-1 text-sm leading-5 text-ink">{message}</Text>
      </View>
      {onRetry ? <Button label="Try again" icon="refresh" variant="secondary" onPress={onRetry} /> : null}
    </View>
  );
}

/** A row of choices where one is picked, e.g. Short / Medium / Detailed. */
export function Chips<T extends string | number>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <Pressable
            key={String(option.value)}
            onPress={() => onChange(option.value)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            className={`rounded-full px-4 py-2 ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
          >
            <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A labelled text box for the AI screens' forms. */
export function AiField({
  label,
  hint,
  value,
  onChange,
  placeholder,
  multiline,
  maxLength,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  multiline?: boolean;
  maxLength?: number;
}) {
  const colors = useColors();
  return (
    <View className="gap-1.5">
      <Text className="px-1 text-sm font-bold text-ink">{label}</Text>
      {hint ? <Text className="px-1 text-xs text-muted">{hint}</Text> : null}
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.faint}
        accessibilityLabel={label}
        multiline={multiline}
        maxLength={maxLength}
        textAlignVertical={multiline ? 'top' : 'center'}
        style={NO_WEB_FOCUS_RING}
        className={`rounded-xl border border-line bg-card px-3 py-2.5 text-base text-ink ${multiline ? 'min-h-28' : ''}`}
      />
    </View>
  );
}

/** A tappable row choosing one AI action, e.g. "Simplify — Easier words". */
export function AiOption({
  icon,
  label,
  hint,
  selected,
  onPress,
}: {
  icon: IconName;
  label: string;
  hint: string;
  selected?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole={selected === undefined ? 'button' : 'radio'}
      accessibilityState={selected === undefined ? undefined : { checked: selected }}
      accessibilityLabel={`${label}: ${hint}`}
      className={`flex-row items-center gap-3 rounded-2xl border p-3 ${
        selected ? 'border-primary bg-primary-soft' : 'border-line bg-card active:bg-surface'
      }`}
    >
      <View className="h-10 w-10 items-center justify-center rounded-xl bg-primary-soft">
        <Icon name={icon} size={20} color={colors.primary} />
      </View>
      <View className="flex-1">
        <Text className="text-base font-semibold text-ink">{label}</Text>
        <Text className="text-sm text-muted">{hint}</Text>
      </View>
      {selected === undefined ? <Icon name="chevron-forward" size={18} color={colors.muted} /> : null}
    </Pressable>
  );
}
