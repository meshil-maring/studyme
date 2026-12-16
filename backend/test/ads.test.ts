import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { adsOf, claimBreak, grantReward } from '../src/ads/service.ts';
import { googleRewardKeys, parseVerifierKeys, readRewardCallback, VERIFIER_KEYS_URL, type RewardKeys } from '../src/ads/verify.ts';
import { balanceOf, charge } from '../src/ai/credits.ts';
import { adBreaks, adRewards, user as users } from '../src/db/schema.ts';
import { readEnv } from '../src/env.ts';
import { addSubscription } from '../src/plans/service.ts';
import { createTestServer } from './helpers.ts';

// Ads (src/ads): break ads at most every ADS_BREAK_MINUTES, and rewarded ads whose AdMob callback, signed by
// Google, adds AI credits to the day. Google is a key pair made here: its public half is the only key the
// server knows, so only callbacks signed with the private half count.

type Server = Awaited<ReturnType<typeof createTestServer>>;

const MINUTE = 60_000;
const google = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const someoneElse = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const KEY_ID = '3335741209';
const keys: RewardKeys = async (id) => (id === KEY_ID ? google.publicKey : null);

/** A reward callback's query string as AdMob sends it: parameters in order, then signature and key_id. */
function callbackQuery(params: Record<string, string>, { key = google.privateKey, keyId = KEY_ID }: { key?: KeyObject; keyId?: string } = {}) {
  const content = Object.entries(params)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join('&');
  return `${content}&signature=${sign('sha256', Buffer.from(content), key).toString('base64url')}&key_id=${keyId}`;
}

let views = 0;
/** What AdMob says when `userId` has watched a rewarded ad to the end. */
const watched = (userId: string, transactionId = `view-${++views}`) => ({
  ad_network: '5450213213286189855',
  ad_unit: '1234567890',
  reward_amount: '1',
  reward_item: 'credit',
  timestamp: String(Date.now()),
  transaction_id: transactionId,
  user_id: userId,
});

let server: Server;
beforeAll(async () => {
  server = await createTestServer({}, { adKeys: keys });
});
afterAll(async () => {
  await server.close();
});

let made = 0;
async function newUser() {
  const { cookie, user } = await server.signUp(`ads-${++made}@example.com`);
  return { id: user.id, cookie };
}
const givePlus = (userId: string) => addSubscription(server.db, { userId, plan: 'plus', source: 'grant', startsAt: new Date(Date.now() - 1000), endsAt: null });
const sendCallback = (query: string) => server.request(`/api/ads/reward?${query}`);

describe('reward callbacks', () => {
  it('reads a callback signed with Google’s key', async () => {
    const read = await readRewardCallback(callbackQuery(watched('user-1', 'view-a')), keys);
    expect(read).toEqual({ ok: true, callback: { transactionId: 'view-a', userId: 'user-1', adUnit: '1234567890' } });
  });

  it('refuses one changed after it was signed, signed by someone else, or not signed', async () => {
    const changed = callbackQuery(watched('user-1')).replace('user_id=user-1', 'user_id=user-2');
    expect(await readRewardCallback(changed, keys)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(await readRewardCallback(callbackQuery(watched('user-1'), { key: someoneElse.privateKey }), keys)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(await readRewardCallback(callbackQuery(watched('user-1'), { keyId: '99' }), keys)).toEqual({ ok: false, reason: 'unknown_key' });
    expect(await readRewardCallback('transaction_id=x&user_id=user-1', keys)).toEqual({ ok: false, reason: 'unsigned' });
    expect(await readRewardCallback(`${callbackQuery(watched('user-1'))}`.replace(/signature=[^&]+/, 'signature=AAAA'), keys)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('says when a signed callback names no view or account', async () => {
    expect(await readRewardCallback(callbackQuery({ ad_unit: '1', timestamp: '1' }), keys)).toEqual({ ok: false, reason: 'incomplete' });
  });

  it("reads Google's keys file, loads it again after a day, and for a new key at most every 5 minutes", async () => {
    const base64 = google.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    expect(parseVerifierKeys({ keys: [{ keyId: Number(KEY_ID), pem: 'unused', base64 }] }).get(KEY_ID)?.asymmetricKeyType).toBe('ec');
    expect(() => parseVerifierKeys({})).toThrow();

    let now = 0;
    const asked: string[] = [];
    const fetcher = (async (url: string) => {
      asked.push(url);
      return Response.json({ keys: [{ keyId: Number(KEY_ID), base64 }] });
    }) as typeof fetch;
    const googleKeys = googleRewardKeys(fetcher, () => now);
    const query = callbackQuery(watched('user-1'));
    expect((await readRewardCallback(query, googleKeys)).ok).toBe(true);
    expect(asked).toEqual([VERIFIER_KEYS_URL]);
    now += 23 * 60 * MINUTE;
    expect((await readRewardCallback(query, googleKeys)).ok).toBe(true);
    expect(asked).toHaveLength(1);
    expect(await googleKeys('99')).toBeNull();
    expect(asked).toHaveLength(2);
    expect(await googleKeys('99')).toBeNull();
    expect(asked).toHaveLength(2);
    // A day after the last load.
    now += 24 * 60 * MINUTE - 1;
    await googleKeys(KEY_ID);
    expect(asked).toHaveLength(2);
    now += 2;
    await googleKeys(KEY_ID);
    expect(asked).toHaveLength(3);
  });

  it('gives Free 1 AI credit per ad watched, on top of the day, and once per view', async () => {
    const { id } = await newUser();
    const before = await balanceOf(server.db, id);
    expect(before.bonus).toBe(0);

    const query = callbackQuery(watched(id, `once-${id}`));
    const res = await sendCallback(query);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, result: 'granted' });
    // Google sends it again: nothing more.
    expect(await (await sendCallback(query)).json()).toEqual({ ok: true, result: 'repeated' });

    const after = await balanceOf(server.db, id);
    expect(after.bonus).toBe(1);
    expect(after.left).toBe(before.left + 1);
    expect(after.plan.dailyCredits).toBe(before.plan.dailyCredits);
  });

  it('stops at ADS_REWARDS_PER_DAY a day', async () => {
    const { id } = await newUser();
    for (let i = 0; i < 3; i++) expect(await (await sendCallback(callbackQuery(watched(id)))).json()).toEqual({ ok: true, result: 'granted' });
    expect(await (await sendCallback(callbackQuery(watched(id)))).json()).toEqual({ ok: true, result: 'limit' });
    expect((await balanceOf(server.db, id)).bonus).toBe(3);
  });

  it('refuses a callback not signed by Google, and gives nothing', async () => {
    const { id } = await newUser();
    const res = await sendCallback(callbackQuery(watched(id), { key: someoneElse.privateKey }));
    expect(res.status).toBe(403);
    expect((await balanceOf(server.db, id)).bonus).toBe(0);
    expect(await server.db.select().from(adRewards).where(eq(adRewards.userId, id))).toEqual([]);
  });

  it('answers 200 to a signed callback for no account, so AdMob’s check of the URL passes', async () => {
    expect(await (await sendCallback(callbackQuery({ ad_unit: '1', timestamp: '1' }))).json()).toEqual({ ok: true, result: 'not_eligible' });
    expect(await (await sendCallback(callbackQuery(watched('no-such-account')))).json()).toEqual({ ok: true, result: 'not_eligible' });
  });

  it('gives nothing on a plan without ads', async () => {
    const { id } = await newUser();
    await givePlus(id);
    expect(await (await sendCallback(callbackQuery(watched(id)))).json()).toEqual({ ok: true, result: 'not_eligible' });
    expect((await balanceOf(server.db, id)).bonus).toBe(0);
  });

  it('lets the credits be spent that day, and only that day', async () => {
    const { id } = await newUser();
    const now = new Date();
    await grantReward(server.db, server.env.ads, { transactionId: `spend-${id}`, userId: id, adUnit: null }, now);
    const { dailyCredits } = (await balanceOf(server.db, id, now)).plan;
    const charged = await charge(server.db, { userId: id, action: 'test', model: 'fast-model', credits: dailyCredits + 1 }, now);
    expect(charged.kind).toBe('charged');
    if (charged.kind === 'charged') expect(charged.balance.left).toBe(0);
    const tomorrow = await balanceOf(server.db, id, new Date(now.getTime() + 24 * 60 * MINUTE));
    expect(tomorrow.bonus).toBe(0);
    expect(tomorrow.left).toBe(dailyCredits);
  });

  it('shows the credits from ads in the AI usage', async () => {
    const { id, cookie } = await newUser();
    await sendCallback(callbackQuery(watched(id)));
    const body = (await (await server.request('/api/ai', { headers: { Cookie: cookie } })).json()) as { usage: { left: number; limit: number; bonus: number } };
    expect(body.usage.bonus).toBe(1);
    expect(body.usage.left).toBe(body.usage.limit + 1);
  });

  it('goes with the account', async () => {
    const { id } = await newUser();
    await sendCallback(callbackQuery(watched(id)));
    await server.db.delete(users).where(eq(users.id, id));
    expect(await server.db.select().from(adRewards).where(eq(adRewards.userId, id))).toEqual([]);
    expect(await server.db.select().from(adBreaks).where(eq(adBreaks.userId, id))).toEqual([]);
  });
});

describe('break ads', () => {
  it('on Free: the first a whole interval after the app first asks, then one per interval', async () => {
    const { id } = await newUser();
    const t0 = new Date('2026-12-16T05:00:00.000Z');
    const at = (minutes: number) => new Date(t0.getTime() + minutes * MINUTE);
    const view = await adsOf(server.db, server.env.ads, id, t0);
    expect(view).toEqual({
      ads: true,
      breaks: { everyMinutes: 120, nextAt: at(120).toISOString() },
      rewards: { perDay: 3, today: 0, left: 3, credits: 1 },
    });
    expect(await claimBreak(server.db, server.env.ads, id, at(30))).toEqual({ show: false, nextAt: at(120).toISOString() });
    expect(await claimBreak(server.db, server.env.ads, id, at(119))).toEqual({ show: false, nextAt: at(120).toISOString() });
    expect(await claimBreak(server.db, server.env.ads, id, at(121))).toEqual({ show: true, nextAt: at(241).toISOString() });
    expect((await claimBreak(server.db, server.env.ads, id, at(122))).show).toBe(false);
  });

  it('gives one yes to two asking at once', async () => {
    const { id } = await newUser();
    const t0 = new Date('2026-12-16T05:00:00.000Z');
    await adsOf(server.db, server.env.ads, id, t0);
    const later = new Date(t0.getTime() + 200 * MINUTE);
    const answers = await Promise.all([1, 2, 3].map(() => claimBreak(server.db, server.env.ads, id, later)));
    expect(answers.filter((a) => a.show)).toHaveLength(1);
  });

  it('waits a whole interval after a rewarded ad', async () => {
    const { id } = await newUser();
    const t0 = new Date('2026-12-16T05:00:00.000Z');
    await adsOf(server.db, server.env.ads, id, t0);
    const rewardedAt = new Date(t0.getTime() + 150 * MINUTE);
    expect(await grantReward(server.db, server.env.ads, { transactionId: `break-${id}`, userId: id, adUnit: null }, rewardedAt)).toBe('granted');
    expect((await claimBreak(server.db, server.env.ads, id, new Date(rewardedAt.getTime() + 60 * MINUTE))).show).toBe(false);
    expect((await claimBreak(server.db, server.env.ads, id, new Date(rewardedAt.getTime() + 120 * MINUTE))).show).toBe(true);
  });

  it('none on a plan without ads', async () => {
    const { id, cookie } = await newUser();
    await givePlus(id);
    expect(await (await server.request('/api/ads', { headers: { Cookie: cookie } })).json()).toEqual({ ads: false });
    const res = await server.request('/api/ads/break', { method: 'POST', headers: { Cookie: cookie } });
    expect(await res.json()).toEqual({ show: false, nextAt: null });
  });

  it('needs a sign-in', async () => {
    expect((await server.request('/api/ads')).status).toBe(401);
    expect((await server.request('/api/ads/break', { method: 'POST' })).status).toBe(401);
  });

  it('through the API, on Free', async () => {
    const { cookie } = await newUser();
    const view = (await (await server.request('/api/ads', { headers: { Cookie: cookie } })).json()) as { ads: boolean; breaks: { nextAt: string } };
    expect(view.ads).toBe(true);
    expect(Date.parse(view.breaks.nextAt) - Date.now()).toBeGreaterThan(119 * MINUTE);
    expect(await (await server.request('/api/ads/break', { method: 'POST', headers: { Cookie: cookie } })).json()).toEqual({ show: false, nextAt: view.breaks.nextAt });
  });
});

describe('settings', () => {
  it('defaults to a break ad every 2 hours and 3 rewarded ads a day of 1 credit', () => {
    expect(readEnv({ NODE_ENV: 'test' }).ads).toEqual({ breakMinutes: 120, rewardsPerDay: 3, rewardCredits: 1 });
    expect(readEnv({ NODE_ENV: 'test', ADS_BREAK_MINUTES: '180', ADS_REWARDS_PER_DAY: '0', ADS_REWARD_CREDITS: '2' }).ads).toEqual({
      breakMinutes: 180,
      rewardsPerDay: 0,
      rewardCredits: 2,
    });
  });

  it('refuses a break ad more often than every 30 minutes, and other odd values', () => {
    expect(() => readEnv({ NODE_ENV: 'test', ADS_BREAK_MINUTES: '5' })).toThrow(/ADS_BREAK_MINUTES/);
    expect(() => readEnv({ NODE_ENV: 'test', ADS_REWARDS_PER_DAY: '1.5' })).toThrow(/ADS_REWARDS_PER_DAY/);
    expect(() => readEnv({ NODE_ENV: 'test', ADS_REWARD_CREDITS: '0' })).toThrow(/ADS_REWARD_CREDITS/);
  });

  it('gives nothing when rewarded ads are off', async () => {
    const { id } = await newUser();
    expect(await grantReward(server.db, { ...server.env.ads, rewardsPerDay: 0 }, { transactionId: `off-${id}`, userId: id, adUnit: null })).toBe('not_eligible');
  });
});
