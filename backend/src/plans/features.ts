import type { Db } from '../db/client.ts';
import type { Feature } from './catalog.ts';
import { currentPlans, planOf, type Plan } from './service.ts';

// The plan features that are checked (README.md "Plans", "Feature locks"): here, a new learning path and
// putting questions in Memories. What a student already has keeps working on every plan: paths they
// made go on, and questions already in Memories keep coming back. The app checks study music and
// background sounds itself: its study sounds are files on the website, which go through no server
// check. Themes for notes and flashcards (not built yet), "advanced reminders" and "advanced AI" are in
// the plans' terms but nothing checks them yet.

export const FEATURE_NAMES: Record<Feature, string> = {
  learning_paths: 'Learning paths',
  memories: 'Memories',
  advanced_reminders: 'Advanced reminders',
  advanced_ai: 'Advanced AI',
  themes: 'Themes for notes and flashcards',
  study_music: 'Study music',
  background_sounds: 'Background sounds',
};

/** The AI actions (POST /api/ai/<name>) a feature is needed for: planning a new path's roadmap. */
export const ACTION_FEATURES: Partial<Record<string, Feature>> = { path_plan: 'learning_paths' };

export const hasFeature = (plan: Plan, feature: Feature) => plan.features.includes(feature);

/** The cheapest plan that has `feature` now (the admin pages can change which do); null if none. */
export async function cheapestWith(db: Db, feature: Feature): Promise<Plan | null> {
  return (await currentPlans(db)).find((p) => hasFeature(p, feature)) ?? null;
}

/** What a student is told when their plan doesn't have `feature`, and what still works. */
export async function lockedMessage(db: Db, feature: Feature, plan: Plan): Promise<string> {
  const lowest = await cheapestWith(db, feature);
  const needs = lowest ? `needs ${lowest.name}${lowest.id === 'pro_max' ? '' : ' or higher'}` : "isn't on any plan right now";
  if (feature === 'learning_paths') {
    return `Making a new learning path ${needs}; this account is on ${plan.name}. The learning paths it already has keep working.`;
  }
  if (feature === 'memories') {
    return `Putting questions in Memories ${needs}; this account is on ${plan.name}. Questions already in Memories keep coming back for review.`;
  }
  return `${FEATURE_NAMES[feature]} ${needs}; this account is on ${plan.name}.`;
}

/** Whether the user's plan has `feature` now; when it doesn't, the message to show them. */
export async function featureCheck(
  db: Db,
  userId: string,
  feature: Feature,
  now = new Date(),
): Promise<{ ok: true; plan: Plan } | { ok: false; plan: Plan; message: string }> {
  const { plan } = await planOf(db, userId, now);
  return hasFeature(plan, feature) ? { ok: true, plan } : { ok: false, plan, message: await lockedMessage(db, feature, plan) };
}
