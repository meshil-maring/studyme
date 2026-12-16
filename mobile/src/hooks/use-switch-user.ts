import { router } from 'expo-router';
import { useState } from 'react';

import { confirm } from '@/lib/confirm';
import { tell, toast } from '@/lib/dialogs';
import { useAccount } from '@/providers/account';
import type { PlanUser } from '@/services/members-api';

/**
 * Switching to another user on the plan (services/members-api.ts), with the questions it needs, as signing
 * out has: are you sure, and (when some changes couldn't be sent) switch anyway and lose them? Then home,
 * where the other user's notes and decks download.
 */
export function useSwitchUser() {
  const { switchUser } = useAccount();
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);

  async function switchWithChecks(target: PlanUser) {
    if (target.you || switchingTo) return;
    const ok = await confirm(
      `Switch to ${target.name}?`,
      `Your notes and decks stay in your account and leave this device. ${target.name}'s download in their place.`,
      'Switch',
      'default',
    );
    if (!ok) return;
    setSwitchingTo(target.id);
    try {
      let result = await switchUser(target.id);
      if (result) {
        const force = await confirm(
          'Some changes are not saved',
          `${result.unsynced} change(s) could not reach your account (are you offline?). Switch anyway and lose them?`,
          'Switch anyway',
        );
        if (!force) return;
        result = await switchUser(target.id, { force: true });
      }
      router.dismissTo('/');
      toast(`Now using StudyMeAI as ${target.name}`);
    } catch (error) {
      tell("Couldn't switch user", error instanceof Error && error.message ? error.message : 'Try again.');
    } finally {
      setSwitchingTo(null);
    }
  }

  return { switchingTo, switchUser: switchWithChecks };
}
