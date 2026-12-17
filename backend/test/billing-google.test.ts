import { generateKeyPairSync } from 'node:crypto';

import { createLocalJWKSet, decodeJwt, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';

import { createPlayClient, createPushCheck, readPurchase } from '../src/billing/google.ts';
import { BASE_PLANS, PLAY_PRODUCTS, planOfProduct, playAccountId } from '../src/billing/products.ts';
import { readEnv } from '../src/env.ts';
import { PLAN_IDS } from '../src/plans/catalog.ts';

// What the server asks of Google Play and how it reads the answers (src/billing/google.ts), the check on
// notifications, and the settings. `fetch` is a fake, and the keys are made here: nothing reaches Google.

const PACKAGE = 'com.example.studyme';

describe('what Google is asked', () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const config = { packageName: PACKAGE, serviceAccount: { clientEmail: 'play@example.iam.gserviceaccount.com', privateKey } };
  /** A SubscriptionPurchaseV2, with the fields Google's reference gives it. */
  const ANSWER = {
    kind: 'androidpublisher#subscriptionPurchaseV2',
    subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
    acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
    regionCode: 'IN',
    startTime: '2026-12-14T06:00:00.000Z',
    externalAccountIdentifiers: { obfuscatedExternalAccountId: 'abc' },
    lineItems: [
      {
        productId: 'pro_max',
        expiryTime: '2027-01-14T06:00:00.123Z',
        latestSuccessfulOrderId: 'GPA.1234',
        autoRenewingPlan: { autoRenewEnabled: true, recurringPrice: { currencyCode: 'INR', units: '1999' } },
        offerDetails: { basePlanId: 'monthly' },
      },
    ],
  };

  function fakeFetch(answer: () => Response) {
    const calls: { url: string; method: string; headers: Record<string, string>; body: string }[] = [];
    const request = (async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: String(init.body ?? '') });
      if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'access', expires_in: 3600, token_type: 'Bearer' });
      return answer();
    }) as typeof fetch;
    return { calls, request };
  }

  it('signs in once as the service account and reads the purchase', async () => {
    const { calls, request } = fakeFetch(() => Response.json(ANSWER));
    const play = createPlayClient(config, request);
    expect(await play.getPurchase('to/ken')).toEqual({
      state: 'active',
      productId: 'pro_max',
      basePlanId: 'monthly',
      offerId: null,
      accountId: 'abc',
      expiresAt: new Date('2027-01-14T06:00:00.123Z'),
      autoRenewing: true,
      orderId: 'GPA.1234',
      linkedPurchaseToken: null,
      changesLater: false,
      acknowledged: false,
      testPurchase: false,
      regionCode: 'IN',
      currency: 'INR',
    });
    await play.acknowledge('pro_max', 'token');
    await play.stopRenewal('token');
    const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}/purchases`;
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST https://oauth2.googleapis.com/token',
      `GET ${base}/subscriptionsv2/tokens/to%2Fken`,
      `POST ${base}/subscriptions/pro_max/tokens/token:acknowledge`,
      `POST ${base}/subscriptionsv2/tokens/token:cancel`,
    ]);
    expect(calls[1].headers.Authorization).toBe('Bearer access');
    expect(JSON.parse(calls[3].body)).toEqual({ cancellationContext: { cancellationType: 'DEVELOPER_REQUESTED_STOP_PAYMENTS' } });
    const signIn = new URLSearchParams(calls[0].body);
    expect(signIn.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const claims = decodeJwt(signIn.get('assertion')!);
    expect(claims).toMatchObject({
      iss: config.serviceAccount.clientEmail,
      scope: 'https://www.googleapis.com/auth/androidpublisher',
      aud: 'https://oauth2.googleapis.com/token',
    });
    expect(claims.exp! - claims.iat!).toBe(3600);
  });

  it("tells a purchase Google doesn't know from Google being down", async () => {
    for (const status of [400, 404, 410]) {
      expect(await createPlayClient(config, fakeFetch(() => new Response('{}', { status })).request).getPurchase('t')).toBeNull();
    }
    for (const status of [401, 403, 429, 500]) {
      await expect(createPlayClient(config, fakeFetch(() => new Response('no', { status })).request).getPurchase('t')).rejects.toMatchObject({ status });
    }
    const offline = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    await expect(createPlayClient(config, offline).getPurchase('t')).rejects.toMatchObject({ status: 0 });
  });

  it("reads every state, a tester's purchase, a plan change still to come and one made on Play's own pages", () => {
    const state = (subscriptionState: string) => readPurchase({ ...ANSWER, subscriptionState }).state;
    const names = ['PENDING', 'ACTIVE', 'IN_GRACE_PERIOD', 'ON_HOLD', 'PAUSED', 'CANCELED', 'EXPIRED', 'PENDING_PURCHASE_CANCELED'];
    expect(names.map((name) => state(`SUBSCRIPTION_STATE_${name}`))).toEqual(['pending', 'active', 'grace', 'on_hold', 'paused', 'canceled', 'expired', 'expired']);
    expect(() => state('SUBSCRIPTION_STATE_UNSPECIFIED')).toThrow(/unknown subscription state/);
    expect(() => readPurchase({ ...ANSWER, lineItems: [] })).toThrow(/without a product/);
    expect(readPurchase({ ...ANSWER, testPurchase: {} }).testPurchase).toBe(true);
    expect(readPurchase({ ...ANSWER, acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED' }).acknowledged).toBe(true);

    const [item] = ANSWER.lineItems;
    const later = readPurchase({ ...ANSWER, lineItems: [{ productId: 'starter' }, { ...item, deferredItemReplacement: { productId: 'starter' } }] });
    expect([later.productId, later.changesLater]).toEqual(['pro_max', true]);
    const outside = readPurchase({
      ...ANSWER,
      externalAccountIdentifiers: undefined,
      outOfAppPurchaseContext: { expiredExternalAccountIdentifiers: { obfuscatedExternalAccountId: 'before' } },
    });
    expect(outside.accountId).toBe('before');
    // Bought with a Play Console offer (src/offers): its id, beside the base plan's.
    const offered = readPurchase({ ...ANSWER, lineItems: [{ ...item, offerDetails: { basePlanId: 'yearly', offerId: 'diwali-half' } }] });
    expect([offered.basePlanId, offered.offerId]).toEqual(['yearly', 'diwali-half']);
  });
});

describe("checking a notification's signature", () => {
  const AUDIENCE = 'https://api.example.com/api/billing/play/notifications';
  const SENDER = 'push@example.iam.gserviceaccount.com';
  let keys: { publicKey: CryptoKey; privateKey: CryptoKey };
  let strangers: { publicKey: CryptoKey; privateKey: CryptoKey };
  let fromGoogle: (header: string | undefined) => Promise<boolean>;
  beforeAll(async () => {
    keys = await generateKeyPair('RS256');
    strangers = await generateKeyPair('RS256');
    const published = createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256' }] });
    fromGoogle = createPushCheck({ pushAudience: AUDIENCE, pushSender: SENDER }, published);
  });
  const token = (claims: Record<string, unknown> = {}, { key = keys.privateKey, expires = '1h' as string | number } = {}) =>
    new SignJWT({ email: SENDER, email_verified: true, aud: AUDIENCE, iss: 'https://accounts.google.com', ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuedAt()
      .setExpirationTime(expires)
      .sign(key);

  it('takes only one Google signed, for this address, as our push subscription', async () => {
    const good = await token();
    expect(await fromGoogle(`Bearer ${good}`)).toBe(true);
    const bad: Record<string, string | undefined> = {
      'no header': undefined,
      'no token': 'Bearer ',
      'not a token': 'Bearer abc',
      'another scheme': `Basic ${good}`,
      "someone else's key": `Bearer ${await token({}, { key: strangers.privateKey })}`,
      'another audience': `Bearer ${await token({ aud: 'https://elsewhere.example' })}`,
      'another issuer': `Bearer ${await token({ iss: 'https://evil.example' })}`,
      'another sender': `Bearer ${await token({ email: 'other@example.com' })}`,
      'an unverified sender': `Bearer ${await token({ email_verified: false })}`,
      expired: `Bearer ${await token({}, { expires: Math.floor(Date.now() / 1000) - 60 })}`,
      'no signature': `Bearer ${good.split('.').slice(0, 2).join('.')}.`,
    };
    for (const [why, header] of Object.entries(bad)) expect(await fromGoogle(header), why).toBe(false);
  });
});

describe('the settings', () => {
  const full = {
    NODE_ENV: 'test',
    BILLING_PLAY: 'on',
    GOOGLE_PLAY_PACKAGE_NAME: PACKAGE,
    GOOGLE_PLAY_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'a@b.example', private_key: 'SECRET-KEY' }),
    GOOGLE_PLAY_PUBSUB_AUDIENCE: 'https://api.example.com',
    GOOGLE_PLAY_PUBSUB_SENDER: 'push@example.com',
  };

  it('leave billing off unless it is switched on with everything it needs', () => {
    for (const off of [undefined, '', 'off', '0', 'false']) expect(readEnv({ ...full, BILLING_PLAY: off }).billing.play).toBeNull();
    expect(readEnv(full).billing.play).toEqual({
      packageName: PACKAGE,
      serviceAccount: { clientEmail: 'a@b.example', privateKey: 'SECRET-KEY' },
      pushAudience: 'https://api.example.com',
      pushSender: 'push@example.com',
    });
    expect(() => readEnv({ ...full, GOOGLE_PLAY_PACKAGE_NAME: '', GOOGLE_PLAY_PUBSUB_SENDER: ' ' })).toThrow('set GOOGLE_PLAY_PACKAGE_NAME, GOOGLE_PLAY_PUBSUB_SENDER too');
    expect(() => readEnv({ ...full, BILLING_PLAY: 'maybe' })).toThrow(/BILLING_PLAY must be on or off/);
  });

  it('never repeat the key in an error', () => {
    for (const value of ['SECRET-KEY', '{"private_key":"SECRET-KEY"}', '["SECRET-KEY"]']) {
      let message = '';
      try {
        readEnv({ ...full, GOOGLE_PLAY_SERVICE_ACCOUNT: value });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/GOOGLE_PLAY_SERVICE_ACCOUNT must be the whole JSON key file/);
      expect(message).not.toContain('SECRET-KEY');
    }
  });

  it('name products and base plans the Play Console takes, one product per paid plan', () => {
    expect(Object.keys(PLAY_PRODUCTS)).toEqual(PLAN_IDS.filter((id) => id !== 'free'));
    for (const id of Object.values(PLAY_PRODUCTS)) expect(id).toMatch(/^[a-z0-9][a-z0-9_.]{0,39}$/);
    for (const id of Object.values(BASE_PLANS)) expect(id).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    for (const [plan, product] of Object.entries(PLAY_PRODUCTS)) expect(planOfProduct(product)).toBe(plan);
    expect(planOfProduct('free')).toBeNull();
    expect(playAccountId('some-user')).toMatch(/^[0-9a-f]{64}$/);
  });
});
