import { QueryClientContext } from '@tanstack/react-query';
import { useCallback, useContext } from 'react';
import { Text } from 'react-native';

import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { aiStatusKey, useAiStatus, type AiUsage } from '@/services/ai-api';

// The "AI tokens left today" count. Apart from ai-parts.tsx, which passes these on, so voice typing
// (components/ui/voice-input.tsx) can use them without importing the AI screens' parts.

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
