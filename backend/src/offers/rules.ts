import { createHash } from 'node:crypto';

import { BASE_PLANS } from '../billing/products.ts';
import type { offers } from '../db/schema.ts';
import { PLAN_IDS, type PlanId } from '../plans/catalog.ts';

// Who sees an offer (README "Offers"). Pure: what the database says about the offer and one main account
// comes in, and out goes null (they see it) or the first reason they don't.

export type Offer = typeof offers.$inferSelect;

/** What an offer gives: its plan free for some days, or a Google Play offer that sells the plan for less. */
export const OFFER_GIVES = ['days', 'play'] as const;
export type OfferGives = (typeof OFFER_GIVES)[number];

/** The plans an offer can be for: every paid one. */
export const OFFER_PLANS = PLAN_IDS.filter((id): id is Exclude<PlanId, 'free'> => id !== 'free');

/** The base plans a Google Play offer can be on (src/billing/products.ts). */
export const OFFER_BASE_PLANS = Object.values(BASE_PLANS);

export const MOST_OFFER_DAYS = 366;

const DAY_MS = 86_400_000;

/**
 * A code as someone typed it ("diwali ", "Diwali-2026"), as offers keep it (upper case), or null when it can't
 * be one: 3 to 32 letters, digits and hyphens, starting with a letter or digit.
 */
export function offerCode(text: string): string | null {
  const code = text.trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9-]{2,31}$/.test(code) ? code : null;
}

/**
 * Where an account falls for an offer's share of accounts, 0 to 99: an offer for 20% of accounts is for those
 * below 20. The same account always falls in the same place for the same offer, and in an unrelated one for
 * another offer, so offers to a share don't all go to the same accounts.
 */
export function shareSlot(offerId: string, userId: string): number {
  return createHash('sha256').update(`${offerId}:${userId}`).digest().readUInt32BE(0) % 100;
}

/** Why a main account doesn't see an offer, checked in this order. */
export type NotShown =
  /** An admin ended it, or its end date went by. */
  | 'ended'
  | 'not_started'
  /** This account took it already. */
  | 'taken'
  /** Every place is taken. */
  | 'full'
  /** A Google Play offer, and plans can't be bought (BILLING_PLAY is off). */
  | 'billing_off'
  /** It has a code, and this account hasn't opened its link or typed the code. */
  | 'locked'
  /** It is for a share of accounts, and this isn't one of them. */
  | 'not_in_share'
  /** It is for a first purchase, and this account has bought a plan before. */
  | 'bought_before'
  /** It would give nothing: the account has the plan or a better one, as long (free days) or paid for (Google Play). */
  | 'has_it';

/** What decides an offer for one main account, from the database. */
export type AccountFacts = {
  /** Its row in offer_claims for this offer, if any. */
  claim: { unlockedAt: string | null; takenAt: string | null } | null;
  /** It has bought a plan through Google Play, ever (a test purchase too). */
  boughtBefore: boolean;
  /** Its subscriptions in force now (src/plans/service.ts): the plan, how it has it, and when it ends (null: it doesn't). */
  running: { plan: PlanId; source: string; endsAt: string | null }[];
};

/**
 * Null when the account sees the offer at `now`, else why not. `unlocking`: it is typing the offer's code (or
 * opening its link) now, so the code is no reason. `selling`: plans can be bought (BILLING_PLAY is on).
 */
export function notShown(
  offer: Offer,
  userId: string,
  facts: AccountFacts,
  { now, selling, unlocking = false }: { now: Date; selling: boolean; unlocking?: boolean },
): NotShown | null {
  const at = now.getTime();
  if (offer.endedAt !== null || (offer.endsAt !== null && Date.parse(offer.endsAt) <= at)) return 'ended';
  if (Date.parse(offer.startsAt) > at) return 'not_started';
  if (facts.claim?.takenAt) return 'taken';
  if (offer.places !== null && offer.taken >= offer.places) return 'full';
  if (offer.gives === 'play' && !selling) return 'billing_off';
  if (offer.code !== null && !unlocking && !facts.claim?.unlockedAt) return 'locked';
  if (offer.sharePercent < 100 && shareSlot(offer.id, userId) >= offer.sharePercent) return 'not_in_share';
  if (offer.newBuyersOnly && facts.boughtBefore) return 'bought_before';
  if (!givesMore(offer, facts.running, now)) return 'has_it';
  return null;
}

/**
 * Whether the offer gives the account more than it has: free days, unless a plan at least as good runs at least
 * as long already; a lower price, unless it already pays for a plan at least as good through Google Play.
 */
function givesMore(offer: Offer, running: AccountFacts['running'], now: Date): boolean {
  const rank = PLAN_IDS.indexOf(offer.plan as PlanId);
  const asGood = running.filter((s) => PLAN_IDS.indexOf(s.plan) >= rank);
  if (offer.gives === 'play') return !asGood.some((s) => s.source === 'play');
  const until = now.getTime() + (offer.days ?? 0) * DAY_MS;
  return !asGood.some((s) => s.endsAt === null || Date.parse(s.endsAt) >= until);
}

/** When free days taken at `now` end. */
export const daysEnd = (offer: Pick<Offer, 'days'>, now: Date) => new Date(now.getTime() + (offer.days ?? 0) * DAY_MS);

/** Places left, or null when there is no limit. */
export const placesLeft = (offer: Pick<Offer, 'places' | 'taken'>) => (offer.places === null ? null : Math.max(0, offer.places - offer.taken));
