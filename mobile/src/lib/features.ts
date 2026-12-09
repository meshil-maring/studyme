// The plan features the app checks (backend src/plans/features.ts): a new learning path, and
// putting questions in Memories. What the student already has keeps working on every plan: their
// paths go on, and questions already in Memories keep coming back. "Advanced reminders" and
// "advanced AI" are in the plans' terms but nothing checks them yet.

import type { Plan } from '@/services/plans-api';

export type Feature = 'learning_paths' | 'memories' | 'advanced_reminders' | 'advanced_ai';

export const FEATURE_NAMES: Record<Feature, string> = {
  learning_paths: 'Learning paths',
  memories: 'Memories',
  advanced_reminders: 'Advanced reminders',
  advanced_ai: 'Advanced AI',
};

/** Whether the plan has it; 'unknown' while the plan isn't known (offline, loading), when nothing is locked. */
export type FeatureState = 'on' | 'off' | 'unknown';

export function featureState(features: readonly string[] | null, feature: Feature): FeatureState {
  if (features === null) return 'unknown';
  return features.includes(feature) ? 'on' : 'off';
}

/** "Plus or higher": the cheapest plan with it (`plans` cheapest first, as the server lists them). */
export function needsText(plans: readonly Plan[] | null, feature: Feature): string {
  const lowest = plans?.find((p) => p.features.includes(feature));
  if (!plans || !lowest) return 'a higher plan';
  return lowest === plans[plans.length - 1] ? lowest.name : `${lowest.name} or higher`;
}
