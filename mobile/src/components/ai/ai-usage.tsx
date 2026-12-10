import { QueryClientContext } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useCallback, useContext } from 'react';
import { Text, View } from 'react-native';

import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { aiStatusKey, useAiStatus, type AiUsage } from '@/services/ai-api';
import { planKeys } from '@/services/plans-api';

// The "AI credits left today" count. Apart from ai-parts.tsx, which passes these on, so voice typing
// (components/ui/voice-input.tsx) can use them without importing the AI screens' parts.

/** Keeps the "AI credits left today" count (and the Account tab's plan) up to date after a request answers. */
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
      void client.invalidateQueries({ queryKey: planKeys.mine(user?.id ?? null) });
    },
    [client, user?.id],
  );
}

const credits = (n: number) => `${n.toLocaleString()} AI ${n === 1 ? 'credit' : 'credits'}`;

/**
 * "Used 2 AI credits · 48 of 60 left today", and " · 1,200 carried over" on a plan with rollover.
 * None left at all: says so, and links to the plans.
 */
export function usageText(usage: AiUsage): string {
  const carried = usage.rollover ? ` · ${usage.rollover.toLocaleString()} carried over` : '';
  if (usage.left === 0 && !usage.rollover) return `No AI credits left today (${usage.limit.toLocaleString()} a day). More tomorrow.`;
  return usage.cost
    ? `Used ${credits(usage.cost)} · ${usage.left.toLocaleString()} of ${usage.limit.toLocaleString()} left today${carried}`
    : `${usage.left.toLocaleString()} of ${credits(usage.limit)} left today${carried}`;
}

/**
 * The AI credits left today, under each AI screen. Each request costs a set number of credits.
 * While StudyMeAI's monthly AI budget has run out, a second line says what that changes: the faster
 * model, or AI paused until the month ends.
 */
export function AiUsageLine() {
  const { user } = useAccount();
  const usage = useAiStatus(user?.id ?? null).data?.usage;
  if (!usage) return null;
  const none = usage.left === 0 && !usage.rollover;
  const left = <CreditsLine usage={usage} none={none} />;
  if (!usage.ceiling) return left;
  return (
    <View className="gap-1">
      {left}
      <Text className={`text-center text-xs ${usage.ceiling.kind === 'paused' ? 'text-alert' : 'text-muted'}`}>
        {usage.ceiling.message}
      </Text>
    </View>
  );
}

function CreditsLine({ usage, none }: { usage: AiUsage; none: boolean }) {
  return (
    <Text className={`text-center text-xs ${none ? 'text-alert' : 'text-muted'}`}>
      {usageText(usage)}
      {none ? (
        <>
          {' '}
          <Text accessibilityRole="link" className="font-semibold text-primary underline" onPress={() => router.push('/plans')}>
            See plans
          </Text>
        </>
      ) : null}
    </Text>
  );
}
