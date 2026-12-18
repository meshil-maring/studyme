import { useSyncExternalStore } from 'react';

import { featureState, lockedSentence, needsText, type Feature, type FeatureState } from '@/lib/features';
import type { Plan } from '@/services/plans-api';

// Which plan features the student has (lib/features.ts), for screens and for saving (data/note-tabs.ts
// keeps a new quiz out of Memories). components/plans/feature-keeper.tsx fills it in from their plan;
// a guest's is Free's. Until it is known (offline, still loading) nothing is locked: the server checks
// what goes through it (a new path's roadmap, AI apps' changes) whatever the app thinks.

export type KnownFeatures = { features: readonly string[]; plans: readonly Plan[] | null };

let known: KnownFeatures | null = null;
const listeners = new Set<() => void>();

export function setKnownFeatures(next: KnownFeatures | null) {
  known = next;
  for (const listener of listeners) listener();
}

export function getKnownFeatures(): KnownFeatures | null {
  return known;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** True only when the plan is known and doesn't have it. */
export function isLocked(feature: Feature): boolean {
  return featureState(known?.features ?? null, feature) === 'off';
}

/** "Study music needs Starter or higher.": what a locked feature needs, said outside a screen. */
export function lockedText(feature: Feature): string {
  return lockedSentence(feature, needsText(known?.plans ?? null, feature));
}

/** For a screen: whether the student's plan has `feature`, and what it needs ("Plus or higher"). */
export function useFeature(feature: Feature): { state: FeatureState; needs: string } {
  const now = useSyncExternalStore(subscribe, getKnownFeatures, getKnownFeatures);
  return { state: featureState(now?.features ?? null, feature), needs: needsText(now?.plans ?? null, feature) };
}
