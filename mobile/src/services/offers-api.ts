import { useQuery } from '@tanstack/react-query';

import { API_URL } from '@/services/api';
import { signedInFetchOptions } from '@/services/auth-fetch';
import { isMyPlan, type MyPlan } from '@/services/plans-api';

// Offers (backend src/offers): a plan free for some days, or a Google Play offer that sells it for less, for the
// main accounts each is for. GET /api/offers lists the ones the signed-in account sees, POST /api/offers/unlock
// opens one by its code (typed on Plans, or from its link: app/offer/[code].tsx), and POST /api/offers/<id>/take
// takes an offer of free days. A user a main account added gets none: the plan is the main account's.

export type Offer = {
  id: string;
  title: string;
  details: string | null;
  plan: { id: string; name: string };
  /** days: the plan free for `days` days from when it is taken; play: bought for less through Google Play. */
  gives: 'days' | 'play';
  days?: number;
  /** A Google Play offer: what the Buy button is to buy the plan with (not built: nothing can be bought yet). */
  play?: { productId: string; basePlanId: string; offerId: string };
  /** When the offer ends; null: when StudyMeAI ends it. */
  endsAt: string | null;
  /** Null: no limit. */
  placesLeft: number | null;
};

export class OffersApiError extends Error {
  constructor(
    message: string,
    /** The server's code ('no_such_code', 'full', 'added_user', …), 'offline', or 'error'. */
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'OffersApiError';
  }
}

const OFFLINE = "Couldn't reach StudyMeAI. Check your connection and try again.";

async function call(path: string, init: { method?: string; body?: unknown } = {}): Promise<unknown> {
  // Loaded when needed, so screens that only might use this don't load the sign-in client.
  const { credentials, headers } = await signedInFetchOptions();
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/offers${path}`, {
      method: init.method ?? 'GET',
      credentials,
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new OffersApiError(OFFLINE, 'offline', 0);
  }
  const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
  if (res.status === 401) throw new OffersApiError('Please sign in again.', 'signed_out', 401);
  if (!res.ok) {
    // A server from before offers has no such route.
    if (res.status === 404 && !body?.code) throw new OffersApiError("Offers aren't available yet.", 'not_available', 404);
    throw new OffersApiError(body?.error ?? `The server said ${res.status}.`, body?.code ?? 'error', res.status);
  }
  return body;
}

const isOffer = (v: unknown): v is Offer => {
  const o = v as Offer | null;
  return (
    typeof o === 'object' &&
    o !== null &&
    typeof o.id === 'string' &&
    typeof o.title === 'string' &&
    typeof o.plan?.name === 'string' &&
    (o.gives === 'days' || o.gives === 'play') &&
    (o.placesLeft === null || typeof o.placesLeft === 'number')
  );
};

/** The offers the signed-in account sees. None from a server from before offers. */
export async function fetchOffers(): Promise<Offer[]> {
  try {
    const body = (await call('')) as { offers?: unknown } | null;
    // An offer of a kind this app doesn't know is left out.
    return Array.isArray(body?.offers) ? body.offers.filter(isOffer) : [];
  } catch (error) {
    if (error instanceof OffersApiError && error.code === 'not_available') return [];
    throw error;
  }
}

/** Opens an offer by its code, typed or from its link, so it shows on Plans. */
export async function unlockOffer(code: string): Promise<Offer> {
  const body = (await call('/unlock', { method: 'POST', body: { code } })) as { offer?: unknown } | null;
  if (!isOffer(body?.offer)) throw new OffersApiError('Something went wrong opening the offer. Try again.', 'error', 0);
  return body.offer;
}

/**
 * Takes an offer of free days. Gives the account's plan after, as GET /api/plans/mine gives it, or null
 * when the answer can't be read (the offer was taken all the same).
 */
export async function takeOffer(id: string): Promise<MyPlan | null> {
  const body = await call(`/${encodeURIComponent(id)}/take`, { method: 'POST' });
  return isMyPlan(body) ? body : null;
}

export const offerKeys = {
  all: ['offers'] as const,
  mine: (userId: string | null) => ['offers', userId] as const,
};

/** The offers the signed-in account sees (nothing for guests). */
export function useOffers(userId: string | null) {
  return useQuery({ queryKey: offerKeys.mine(userId), queryFn: fetchOffers, enabled: userId !== null, staleTime: 60 * 1000, retry: 1 });
}
