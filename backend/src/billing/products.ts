import { createHash } from 'node:crypto';

import type { PlanId } from '../plans/catalog.ts';

// What is sold on Google Play: one subscription product per paid plan, each with a monthly and a yearly
// base plan. Neither kind of id can be changed or used again once made in the Play Console, so they name
// the plan and the period, never a price.

export const PLAY_PRODUCTS: Record<Exclude<PlanId, 'free'>, string> = { starter: 'starter', plus: 'plus', pro: 'pro', pro_max: 'pro_max' };

/** The base plans every product has. */
export const BASE_PLANS = { monthly: 'monthly', yearly: 'yearly' } as const;

/** The plan a Play product gives, or null for a product that isn't ours. */
export function planOfProduct(productId: string): Exclude<PlanId, 'free'> | null {
  const found = Object.entries(PLAY_PRODUCTS).find(([, id]) => id === productId);
  return found ? (found[0] as Exclude<PlanId, 'free'>) : null;
}

/** What the app needs to sell a plan, or null for Free. */
export function playOffer(plan: PlanId): { productId: string; monthly: string; yearly: string } | null {
  return plan === 'free' ? null : { productId: PLAY_PRODUCTS[plan], ...BASE_PLANS };
}

/**
 * What the app gives Google as the buyer's "obfuscated account id", so a purchase says which StudyMe
 * account it is for without naming it: the SHA-256 of the user id, in hex (64 characters, Google's limit).
 */
export const playAccountId = (userId: string) => createHash('sha256').update(userId).digest('hex');
