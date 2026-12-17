import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT, type JWTVerifyGetKey } from 'jose';

import type { PlayConfig } from '../env.ts';

// The only code that talks to Google Play: the Play Developer API (what a purchase is, acknowledging it,
// stopping its renewal) with a service account, and the check that a notification really comes from our
// Pub/Sub subscription. Checked against Google's reference on 2026-12-14 (docs/billing-design.md).

/**
 * A purchase's state, as Google names it without SUBSCRIPTION_STATE_. `grace`: a payment failed and Google
 * is still trying, with access kept. `on_hold`: it gave up for now, without access. `canceled`: it won't
 * renew, and is good until it expires.
 */
export type PlayState = 'pending' | 'active' | 'grace' | 'on_hold' | 'paused' | 'canceled' | 'expired';

export type PlayPurchase = {
  state: PlayState;
  productId: string;
  basePlanId: string | null;
  /** The Play Console offer it was bought with (a lower price for a while), if any: one of ours in src/offers, or not. */
  offerId: string | null;
  /** The buyer's StudyMe account (playAccountId), from this purchase or the one it renews from Play's own pages. */
  accountId: string | null;
  expiresAt: Date | null;
  autoRenewing: boolean;
  /** The order of the newest payment. */
  orderId: string | null;
  /** The purchase this one takes the place of, after a change of plan. */
  linkedPurchaseToken: string | null;
  /** Another plan is to take over when this period ends (a downgrade). */
  changesLater: boolean;
  acknowledged: boolean;
  testPurchase: boolean;
  regionCode: string | null;
  currency: string | null;
};

export interface PlayClient {
  /** The purchase as Google has it now; null when Google doesn't know the token (any more). */
  getPurchase(purchaseToken: string): Promise<PlayPurchase | null>;
  /** Tells Google the purchase was received. Without it, Google refunds the purchase after 3 days. */
  acknowledge(productId: string, purchaseToken: string): Promise<void>;
  /** Stops the next payment for good. What is paid for stays until it expires. */
  stopRenewal(purchaseToken: string): Promise<void>;
}

/** Google answered with an error, or couldn't be reached (`status` 0). */
export class PlayError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const TIMEOUT_MS = 15_000;

const STATES: Record<string, PlayState> = {
  SUBSCRIPTION_STATE_PENDING: 'pending',
  SUBSCRIPTION_STATE_ACTIVE: 'active',
  SUBSCRIPTION_STATE_IN_GRACE_PERIOD: 'grace',
  SUBSCRIPTION_STATE_ON_HOLD: 'on_hold',
  SUBSCRIPTION_STATE_PAUSED: 'paused',
  SUBSCRIPTION_STATE_CANCELED: 'canceled',
  SUBSCRIPTION_STATE_EXPIRED: 'expired',
  SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED: 'expired',
};

type LineItem = {
  productId?: string;
  expiryTime?: string;
  latestSuccessfulOrderId?: string;
  autoRenewingPlan?: { autoRenewEnabled?: boolean; recurringPrice?: { currencyCode?: string } };
  offerDetails?: { basePlanId?: string; offerId?: string };
  deferredItemReplacement?: { productId?: string };
};
type AccountIds = { obfuscatedExternalAccountId?: string };
/** The parts of Google's SubscriptionPurchaseV2 this reads. */
export type SubscriptionPurchaseV2 = {
  subscriptionState?: string;
  regionCode?: string;
  lineItems?: LineItem[];
  linkedPurchaseToken?: string;
  acknowledgementState?: string;
  externalAccountIdentifiers?: AccountIds;
  outOfAppPurchaseContext?: { expiredExternalAccountIdentifiers?: AccountIds };
  testPurchase?: object;
};

/** Google's answer as a PlayPurchase. Throws on one it can't read, so nothing is changed on a guess. */
export function readPurchase(body: SubscriptionPurchaseV2): PlayPurchase {
  const state = STATES[body.subscriptionState ?? ''];
  if (!state) throw new PlayError(`Google Play gave an unknown subscription state: ${body.subscriptionState}`, 200);
  const time = (item: LineItem) => (item.expiryTime ? Date.parse(item.expiryTime) : NaN);
  // One plan is sold at a time, so there is one item; if a change of plan ever gives two, the one that
  // runs longest is the one in force (one still to start has no expiry yet).
  const [item] = [...(body.lineItems ?? [])].sort((a, b) => (time(b) || 0) - (time(a) || 0));
  if (!item?.productId) throw new PlayError('Google Play gave a purchase without a product.', 200);
  return {
    state,
    productId: item.productId,
    basePlanId: item.offerDetails?.basePlanId ?? null,
    offerId: item.offerDetails?.offerId ?? null,
    accountId:
      body.externalAccountIdentifiers?.obfuscatedExternalAccountId ??
      body.outOfAppPurchaseContext?.expiredExternalAccountIdentifiers?.obfuscatedExternalAccountId ??
      null,
    expiresAt: Number.isFinite(time(item)) ? new Date(time(item)) : null,
    autoRenewing: item.autoRenewingPlan?.autoRenewEnabled === true,
    orderId: item.latestSuccessfulOrderId ?? null,
    linkedPurchaseToken: body.linkedPurchaseToken ?? null,
    changesLater: item.deferredItemReplacement !== undefined,
    acknowledged: body.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
    testPurchase: body.testPurchase !== undefined,
    regionCode: body.regionCode ?? null,
    currency: item.autoRenewingPlan?.recurringPrice?.currencyCode ?? null,
  };
}

/** The Play Developer API, signed in as the service account. */
export function createPlayClient(config: Pick<PlayConfig, 'packageName' | 'serviceAccount'>, request: typeof fetch = fetch): PlayClient {
  const { clientEmail, privateKey } = config.serviceAccount;
  let access: { token: string; until: number } | null = null;

  async function call(url: string, init: RequestInit): Promise<Response> {
    try {
      return await request(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      throw new PlayError(`Could not reach Google: ${(error as Error).message}`, 0);
    }
  }

  async function accessToken(): Promise<string> {
    if (access && access.until > Date.now()) return access.token;
    const assertion = await new SignJWT({ scope: SCOPE })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(clientEmail)
      .setAudience(TOKEN_URL)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(await importPKCS8(privateKey, 'RS256'));
    const res = await call(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    });
    if (!res.ok) throw new PlayError(`Google refused the service account (${res.status}): ${(await res.text()).slice(0, 300)}`, res.status);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    access = { token: body.access_token, until: Date.now() + (body.expires_in - 60) * 1000 };
    return body.access_token;
  }

  async function api(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> {
    const res = await call(`${API}/${encodeURIComponent(config.packageName)}/purchases/${path}`, {
      method,
      headers: { Authorization: `Bearer ${await accessToken()}`, ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
    });
    if (res.status === 401) access = null; // ask for a new one next time
    return res;
  }

  const refused = async (what: string, res: Response) => new PlayError(`Google Play ${what} (${res.status}): ${(await res.text()).slice(0, 300)}`, res.status);

  return {
    async getPurchase(purchaseToken) {
      const res = await api('GET', `subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`);
      // 400: not a token of ours. 404: not found. 410: expired over 60 days ago, or its buyer is gone.
      if (res.status === 400 || res.status === 404 || res.status === 410) return null;
      if (!res.ok) throw await refused("couldn't give the purchase", res);
      return readPurchase((await res.json()) as SubscriptionPurchaseV2);
    },
    async acknowledge(productId, purchaseToken) {
      const res = await api('POST', `subscriptions/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`);
      if (!res.ok) throw await refused("didn't take the acknowledgement", res);
    },
    async stopRenewal(purchaseToken) {
      const res = await api('POST', `subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}:cancel`, {
        cancellationContext: { cancellationType: 'DEVELOPER_REQUESTED_STOP_PAYMENTS' },
      });
      if (!res.ok) throw await refused("didn't stop the renewal", res);
    },
  };
}

/** Whether a notification's Authorization header is from our Pub/Sub subscription. */
export type PushCheck = (authorization: string | undefined) => Promise<boolean>;

/**
 * Checks the token Pub/Sub signs each push with: signed by Google, for our audience, as the service account
 * the push subscription uses, and not expired. Anyone can call the address, so nothing is read before this.
 */
export function createPushCheck(
  { pushAudience, pushSender }: Pick<PlayConfig, 'pushAudience' | 'pushSender'>,
  keys: JWTVerifyGetKey = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
): PushCheck {
  return async (authorization) => {
    const token = /^Bearer ([^\s]+)$/.exec(authorization ?? '')?.[1];
    if (!token) return false;
    try {
      const { payload } = await jwtVerify(token, keys, {
        audience: pushAudience,
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
        algorithms: ['RS256'],
        requiredClaims: ['exp'],
      });
      return payload.email === pushSender && payload.email_verified === true;
    } catch {
      return false;
    }
  };
}
