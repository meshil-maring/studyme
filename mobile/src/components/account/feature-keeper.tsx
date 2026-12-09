import { useContext, useEffect } from 'react';

import { AccountContext } from '@/providers/account-context';
import { setKnownFeatures } from '@/services/feature-locks';
import { useMyPlan, usePlans } from '@/services/plans-api';

/**
 * Keeps services/feature-locks.ts up to date with the student's plan features: the signed-in
 * student's plan, or Free's for a guest (from the price list). While neither is known (checking the
 * session, offline, loading) it says nothing is known, and nothing is locked. Renders nothing.
 */
export function FeatureKeeper() {
  const account = useContext(AccountContext);
  const user = account?.user ?? null;
  const pending = account?.isPending ?? false;
  const mine = useMyPlan(user?.id ?? null);
  const plans = usePlans();

  const list = plans.data?.plans ?? null;
  const features = pending ? null : user ? (mine.data?.plan.features ?? null) : (list?.find((p) => p.id === 'free')?.features ?? null);
  useEffect(() => {
    setKnownFeatures(features === null ? null : { features, plans: list });
  }, [features, list]);
  return null;
}
