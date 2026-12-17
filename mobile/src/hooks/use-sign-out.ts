import { router } from 'expo-router';
import { useState } from 'react';

import { confirm } from '@/lib/confirm';
import { useAccount } from '@/providers/account';

/**
 * Signing out of this device, with the questions it needs: are you sure, and (when some changes
 * couldn't be sent) sign out anyway and lose them? Then goes back. `mainName`: for a user a main account
 * added to its plan, that account, which is signed out of the device too (services/members-api.ts).
 */
export function useSignOut({ mainName }: { mainName?: string | null } = {}) {
  const { signOut } = useAccount();
  const [signingOut, setSigningOut] = useState(false);

  async function signOutWithChecks() {
    const ok = await confirm(
      'Sign out?',
      mainName
        ? `Your decks and notes stay in your account and are removed from this device. Everyone on the plan is signed out of it: ${mainName} signs in again to use it.`
        : 'Your decks and notes stay in your account and are removed from this device.',
      'Sign out',
    );
    if (!ok) return;
    setSigningOut(true);
    try {
      let result = await signOut();
      if (result) {
        const force = await confirm(
          'Some changes are not saved',
          `${result.unsynced} change(s) could not reach your account (are you offline?). Sign out anyway and lose them?`,
          'Sign out anyway',
        );
        if (!force) return;
        result = await signOut({ force: true });
      }
      router.back();
    } finally {
      setSigningOut(false);
    }
  }

  return { signingOut, signOut: signOutWithChecks };
}
