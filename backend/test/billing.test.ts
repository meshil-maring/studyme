import { createHash } from 'node:crypto';

import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { deleteAccount, deletionSummary } from '../src/account/deletion.ts';
import { PlayError, type PlayClient, type PlayPurchase } from '../src/billing/google.ts';
import { recordPlayPurchase, refreshPlayPurchase, sweepPlayPurchases } from '../src/billing/play.ts';
import { playAccountId } from '../src/billing/products.ts';
import { playPurchases, subscriptions, user as users } from '../src/db/schema.ts';
import { LAUNCH_PLANS, PLAN_IDS } from '../src/plans/catalog.ts';
import { addSubscription, planOf, publishPlanVersion } from '../src/plans/service.ts';
import { createTestServer } from './helpers.ts';

// Plans bought through Google Play (src/billing/play.ts and routes.ts). Google is always a fake here:
// nothing in these tests reaches it, and nothing is bought. The fake holds each purchase as Google would
// describe it, and the tests change that description, then send a notification or run the hourly check.
// What is really asked of Google, and the check on its notifications, are in test/billing-google.test.ts.

type Server = Awaited<ReturnType<typeof createTestServer>>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date('2026-12-14T06:00:00.000Z');
const at = (ms: number) => new Date(NOW.getTime() + ms);
const iso = (date: Date | string | null) => (date === null ? null : new Date(date).toISOString());

/** Google Play, as far as the server can tell. */
const google = {
  purchases: new Map<string, PlayPurchase>(),
  acknowledged: [] as string[],
  stopped: [] as string[],
  asked: [] as string[],
  fail: null as ((what: string, token: string) => Error | null) | null,
};
const check = (what: string, token: string) => {
  const error = google.fail?.(what, token);
  if (error) throw error;
};
const client: PlayClient = {
  async getPurchase(token) {
    google.asked.push(token);
    check('get', token);
    const found = google.purchases.get(token);
    return found ? { ...found } : null;
  },
  async acknowledge(productId, token) {
    check('acknowledge', token);
    google.acknowledged.push(`${productId}/${token}`);
    google.purchases.get(token)!.acknowledged = true;
  },
  async stopRenewal(token) {
    check('stop', token);
    google.stopped.push(token);
    Object.assign(google.purchases.get(token)!, { autoRenewing: false, state: 'canceled' });
  },
};

const PACKAGE = 'com.example.studyme';
let server: Server;
beforeAll(async () => {
  server = await createTestServer({}, { play: { client, isFromGoogle: async (header) => header === 'Bearer from-google', packageName: PACKAGE } });
});
afterAll(async () => {
  await server.close();
});
beforeEach(async () => {
  google.purchases.clear();
  google.acknowledged = [];
  google.stopped = [];
  google.asked = [];
  google.fail = null;
  await server.db.delete(playPurchases);
});

let made = 0;
async function newUser() {
  const { cookie, user } = await server.signUp(`billing-${++made}@example.com`);
  return { id: user.id, cookie };
}
type User = Awaited<ReturnType<typeof newUser>>;

let tokens = 0;
/** Google has a new purchase by `user`: Plus, monthly, paid until 30 days after NOW, unless told otherwise. */
function bought(user: User | null, change: Partial<PlayPurchase> = {}): string {
  const token = `token-${++tokens}`;
  google.purchases.set(token, {
    state: 'active',
    productId: 'plus',
    basePlanId: 'monthly',
    offerId: null,
    accountId: user && playAccountId(user.id),
    expiresAt: at(30 * DAY),
    autoRenewing: true,
    orderId: `GPA.${tokens}`,
    linkedPurchaseToken: null,
    changesLater: false,
    acknowledged: false,
    testPurchase: false,
    regionCode: 'IN',
    currency: 'INR',
    ...change,
  });
  return token;
}
const change = (token: string, to: Partial<PlayPurchase>) => Object.assign(google.purchases.get(token)!, to);

const record = (user: User, token: string, now = NOW) => recordPlayPurchase(server.db, client, user.id, token, now);
const refresh = (token: string, now: Date) => refreshPlayPurchase(server.db, client, token, now);
const planNow = async (user: User, now: Date) => {
  const { plan, source } = await planOf(server.db, user.id, now);
  return [plan.id, source];
};
/** The user's paid subscriptions, oldest first: [start, end, revoked]. */
const paid = async (user: User) =>
  (await server.db.select().from(subscriptions).where(eq(subscriptions.userId, user.id)).orderBy(asc(subscriptions.startsAt), asc(subscriptions.createdAt)))
    .filter((s) => s.source === 'play')
    .map((s) => [iso(s.startsAt), iso(s.endsAt), s.revokedAt]);
const purchase = async (token: string) => (await server.db.select().from(playPurchases).where(eq(playPurchases.purchaseToken, token)))[0] ?? null;

const send = (user: User, purchaseToken: unknown) =>
  server.request('/api/billing/play/purchases', { method: 'POST', headers: { Cookie: user.cookie }, body: JSON.stringify({ purchaseToken }) });
const notify = (data: unknown, authorization = 'Bearer from-google') =>
  server.request('/api/billing/play/notifications', {
    method: 'POST',
    headers: { Authorization: authorization },
    body: JSON.stringify({ message: { data: Buffer.from(JSON.stringify(data)).toString('base64'), messageId: '1' }, subscription: 's' }),
  });
const about = (purchaseToken: string, notificationType = 2) => ({
  version: '1.0',
  packageName: PACKAGE,
  eventTimeMillis: '1',
  subscriptionNotification: { version: '1.0', notificationType, purchaseToken },
});

describe('buying a plan', () => {
  it('gives the plan until the paid period ends, and tells Google it was received', async () => {
    const user = await newUser();
    const token = bought(user);
    expect(await record(user, token)).toMatchObject({ ok: true, plan: { plan: { id: 'plus' }, source: 'play', endsAt: iso(at(30 * DAY)) } });
    expect(google.acknowledged).toEqual([`plus/${token}`]);
    expect(await planNow(user, at(30 * DAY - 1))).toEqual(['plus', 'play']);
    expect(await planNow(user, at(30 * DAY))).toEqual(['free', 'free']);
    expect(await purchase(token)).toMatchObject({
      userId: user.id,
      productId: 'plus',
      basePlanId: 'monthly',
      state: 'active',
      autoRenewing: true,
      orderId: google.purchases.get(token)!.orderId,
      regionCode: 'IN',
      currency: 'INR',
      testPurchase: false,
    });
    expect(iso((await purchase(token))!.acknowledgedAt)).toBe(iso(NOW));
  });

  it('changes nothing when the same purchase is sent again, or at the same moment by a notification', async () => {
    const user = await newUser();
    const token = bought(user);
    await Promise.all([record(user, token), refresh(token, NOW), record(user, token)]);
    await record(user, token, at(HOUR));
    expect(await paid(user)).toEqual([[iso(NOW), iso(at(30 * DAY)), null]]);
    expect(await server.db.select().from(playPurchases)).toHaveLength(1);
  });

  it('keeps the plan when Google cannot be told, and tells it on the next hourly check', async () => {
    const user = await newUser();
    const token = bought(user);
    google.fail = (what) => (what === 'acknowledge' ? new PlayError('down', 503) : null);
    expect(await record(user, token)).toMatchObject({ ok: true });
    expect((await purchase(token))!.acknowledgedAt).toBeNull();
    google.fail = null;
    expect(await sweepPlayPurchases(server.db, client, { now: at(HOUR) })).toEqual({ checked: 1, stopped: 0, failed: 0 });
    expect(google.acknowledged).toEqual([`plus/${token}`]);
    // Told once: the next check leaves it alone.
    google.asked = [];
    await sweepPlayPurchases(server.db, client, { now: at(2 * HOUR) });
    expect(google.asked).toEqual([]);
  });

  it("refuses another student's purchase, an unpaid or ended one, one Google doesn't know and a product that isn't a plan", async () => {
    const [buyer, other] = [await newUser(), await newUser()];
    const theirs = bought(buyer);
    expect(await record(other, theirs)).toEqual({ ok: false, code: 'purchase_other_account' });
    await record(buyer, theirs);
    expect(await record(other, theirs)).toEqual({ ok: false, code: 'purchase_other_account' });
    // Bought on Google Play's own pages, so it names no account: whoever sent it first has it.
    const unnamed = bought(null);
    expect(await record(buyer, unnamed)).toMatchObject({ ok: true });
    expect(await record(other, unnamed)).toEqual({ ok: false, code: 'purchase_other_account' });

    google.acknowledged = [];
    expect(await record(other, bought(other, { state: 'pending' }))).toEqual({ ok: false, code: 'purchase_not_active' });
    expect(await record(other, bought(other, { state: 'expired', expiresAt: at(-DAY) }))).toEqual({ ok: false, code: 'purchase_not_active' });
    expect(await record(other, bought(other, { state: 'canceled', expiresAt: at(-1) }))).toEqual({ ok: false, code: 'purchase_not_active' });
    expect(await record(other, 'made-up')).toEqual({ ok: false, code: 'purchase_not_active' });
    expect(await record(other, bought(other, { productId: 'coins' }))).toEqual({ ok: false, code: 'unknown_product' });
    expect(await planNow(other, NOW)).toEqual(['free', 'free']);
    expect(google.acknowledged).toEqual([]);
  });

  it('records one the app never sent (closed too early), from the notification', async () => {
    const user = await newUser();
    const token = bought(user);
    await refresh(token, NOW);
    expect(await planNow(user, at(1))).toEqual(['plus', 'play']);
    expect(google.acknowledged).toEqual([`plus/${token}`]);
    // One for an account nobody has is left alone, so Google refunds it.
    const nobody = bought(null, { accountId: playAccountId('gone') });
    await refresh(nobody, NOW);
    expect(await purchase(nobody)).toBeNull();
    expect(google.acknowledged).toHaveLength(1);
  });
});

describe("following Google's states", () => {
  it('renews without a gap, even when the renewal is only seen late', async () => {
    const user = await newUser();
    const token = bought(user);
    await record(user, token);
    change(token, { expiresAt: at(60 * DAY) });
    await refresh(token, at(30 * DAY - HOUR));
    expect(await paid(user)).toEqual([[iso(NOW), iso(at(60 * DAY)), null]]);
    change(token, { expiresAt: at(90 * DAY) });
    await refresh(token, at(62 * DAY));
    expect(await paid(user)).toEqual([[iso(NOW), iso(at(90 * DAY)), null]]);
  });

  it('keeps a cancelled plan until the paid period ends', async () => {
    const user = await newUser();
    const token = bought(user);
    await record(user, token);
    change(token, { state: 'canceled', autoRenewing: false });
    await refresh(token, at(5 * DAY));
    expect(await planNow(user, at(29 * DAY))).toEqual(['plus', 'play']);
    change(token, { state: 'expired' });
    await refresh(token, at(30 * DAY + HOUR));
    expect(await planNow(user, at(30 * DAY + HOUR))).toEqual(['free', 'free']);
    // It ended when it was paid until, not when we heard.
    expect(await paid(user)).toEqual([[iso(NOW), iso(at(30 * DAY)), null]]);
  });

  it('keeps the plan while a failed payment is tried again, takes it away on hold, and gives it back on the same terms', async () => {
    const user = await newUser();
    const token = bought(user);
    await record(user, token);
    const [first] = await server.db.select().from(subscriptions).where(eq(subscriptions.userId, user.id));

    // Google goes on trying for a day before it says so: still active, its end gone by.
    const quiet = at(30 * DAY + HOUR / 2);
    await refresh(token, quiet);
    expect(await planNow(user, new Date(quiet.getTime() + 1.9 * HOUR))).toEqual(['plus', 'play']);
    change(token, { state: 'grace', expiresAt: at(33 * DAY) });
    await refresh(token, at(31 * DAY));
    expect(await planNow(user, at(32 * DAY))).toEqual(['plus', 'play']);

    change(token, { state: 'on_hold', expiresAt: at(32.5 * DAY) });
    await refresh(token, at(32.5 * DAY));
    expect(await planNow(user, at(32.5 * DAY))).toEqual(['free', 'free']);

    // A dearer version comes out meanwhile; this student bought the one before.
    await publishPlanVersion(server.db, 'plus', { ...LAUNCH_PLANS.plus, monthlyPaise: 99_900 }, { by: 'test' });
    change(token, { state: 'active', expiresAt: at(70 * DAY) });
    await refresh(token, at(40 * DAY));
    expect(await paid(user)).toEqual([
      [iso(NOW), iso(at(32.5 * DAY)), null],
      [iso(at(40 * DAY)), iso(at(70 * DAY)), null],
    ]);
    const all = await server.db.select().from(subscriptions).where(eq(subscriptions.userId, user.id));
    expect(all.map((s) => s.planVersionId)).toEqual([first.planVersionId, first.planVersionId]);
  });

  it.each(['paused', 'expired'] as const)('takes the plan away at once when it is %s before its end (a pause or a refund)', async (state) => {
    const user = await newUser();
    const token = bought(user);
    await record(user, token);
    change(token, { state });
    await refresh(token, at(3 * DAY));
    expect(await planNow(user, at(3 * DAY))).toEqual(['free', 'free']);
    // What they had until then stays in their history.
    expect(await paid(user)).toEqual([[iso(NOW), iso(at(3 * DAY)), null]]);
  });

  it('gives the better plan at once on an upgrade, ends the old one, and ignores what Google says about the old purchase later', async () => {
    const user = await newUser();
    const old = bought(user);
    await record(user, old);
    const token = bought(user, { productId: 'pro_max', basePlanId: 'yearly', linkedPurchaseToken: old, expiresAt: at(375 * DAY) });
    await record(user, token, at(10 * DAY));
    expect(await planNow(user, at(10 * DAY))).toEqual(['pro_max', 'play']);
    expect(await paid(user)).toEqual([
      [iso(NOW), iso(at(10 * DAY)), null],
      [iso(at(10 * DAY)), iso(at(375 * DAY)), null],
    ]);
    expect((await purchase(old))!.state).toBe('replaced');
    await refresh(old, at(11 * DAY));
    expect(await record(user, old, at(11 * DAY))).toMatchObject({ ok: true, plan: { plan: { id: 'pro_max' } } });
    expect(await paid(user)).toHaveLength(2);
  });

  it('waits for the renewal on a downgrade', async () => {
    const user = await newUser();
    const old = bought(user, { productId: 'pro_max' });
    await record(user, old);
    const token = bought(user, { productId: 'pro_max', linkedPurchaseToken: old, changesLater: true });
    await record(user, token, at(10 * DAY));
    expect(await planNow(user, at(29 * DAY))).toEqual(['pro_max', 'play']);
    change(token, { productId: 'starter', changesLater: false, expiresAt: at(60 * DAY) });
    await refresh(token, at(30 * DAY));
    expect(await planNow(user, at(30 * DAY))).toEqual(['starter', 'play']);
    expect((await paid(user)).at(-1)).toEqual([iso(at(30 * DAY)), iso(at(60 * DAY)), null]);
  });

  it('gives a plan bought from another StudyMe account on the same phone to the account it names', async () => {
    const [first, second] = [await newUser(), await newUser()];
    const old = bought(first);
    await record(first, old);
    // Google changes the one subscription it has; the student was signed in to the second account.
    const token = bought(second, { productId: 'pro', linkedPurchaseToken: old });
    expect(await record(second, token, at(DAY))).toMatchObject({ ok: true });
    expect([await planNow(first, at(DAY)), await planNow(second, at(DAY))]).toEqual([['free', 'free'], ['pro', 'play']]);
    // Without a name on it, the change belongs to whoever had the plan.
    const unnamed = bought(null, { productId: 'pro_max', linkedPurchaseToken: token });
    expect(await record(first, unnamed, at(2 * DAY))).toEqual({ ok: false, code: 'purchase_other_account' });
    await refresh(unnamed, at(2 * DAY));
    expect(await planNow(second, at(2 * DAY))).toEqual(['pro_max', 'play']);
  });

  it('never goes back to an older answer', async () => {
    const user = await newUser();
    const token = bought(user);
    await record(user, token);
    change(token, { state: 'expired' });
    await refresh(token, at(2 * DAY));
    // Asked earlier, but only saved now.
    change(token, { state: 'active' });
    await refresh(token, at(DAY));
    expect(await planNow(user, at(2 * DAY))).toEqual(['free', 'free']);
  });

  it('leaves a better plan given by hand in charge, and the trial behind', async () => {
    const user = await newUser();
    await addSubscription(server.db, { userId: user.id, plan: 'starter', source: 'trial', startsAt: at(-DAY), endsAt: at(6 * DAY) });
    await record(user, bought(user));
    expect(await planNow(user, at(DAY))).toEqual(['plus', 'play']);
    await addSubscription(server.db, { userId: user.id, plan: 'pro', source: 'grant', startsAt: at(DAY), endsAt: null });
    expect(await planNow(user, at(DAY))).toEqual(['pro', 'grant']);
  });
});

describe('the hourly check', () => {
  it('finds a renewal and an ending whose notifications were lost, and asks about every other purchase once a day', async () => {
    const [renewed, refunded] = [await newUser(), await newUser()];
    const [a, b] = [bought(renewed), bought(refunded, { expiresAt: at(365 * DAY) })];
    await record(renewed, a);
    await record(refunded, b);
    google.asked = [];
    await sweepPlayPurchases(server.db, client, { now: at(23 * HOUR) });
    expect(google.asked).toEqual([]);
    change(b, { state: 'expired' });
    expect(await sweepPlayPurchases(server.db, client, { now: at(25 * HOUR) })).toMatchObject({ checked: 2 });
    expect(await planNow(refunded, at(25 * HOUR))).toEqual(['free', 'free']);

    await refresh(a, at(30 * DAY - 3 * HOUR));
    change(a, { expiresAt: at(60 * DAY) });
    expect(await sweepPlayPurchases(server.db, client, { now: at(30 * DAY - HOUR) })).toMatchObject({ checked: 1 });
    expect(await planNow(renewed, at(31 * DAY))).toEqual(['plus', 'play']);
  });

  it('stops while Google is down, and is not held up by one bad purchase', async () => {
    const [one, two] = [await newUser(), await newUser()];
    const [bad, good] = [bought(one), bought(two)];
    await record(one, bad);
    await record(two, good, at(1));
    change(good, { expiresAt: at(300 * DAY) });

    google.fail = () => new PlayError('down', 503);
    google.asked = [];
    expect(await sweepPlayPurchases(server.db, client, { now: at(2 * DAY) })).toMatchObject({ checked: 0, failed: 1, error: expect.any(PlayError) });
    expect(google.asked).toEqual([bad]);

    google.fail = (_, token) => (token === bad ? new PlayError('unknown state', 200) : null);
    expect(await sweepPlayPurchases(server.db, client, { now: at(2 * DAY) })).toEqual({ checked: 1, stopped: 0, failed: 1 });
    expect(await planNow(two, at(200 * DAY))).toEqual(['plus', 'play']);
  });

  it('closes a purchase Google has forgotten, once it has ended', async () => {
    const user = await newUser();
    const token = bought(user);
    await record(user, token);
    google.purchases.clear();
    await refresh(token, at(5 * DAY));
    expect([(await purchase(token))!.state, (await planNow(user, at(5 * DAY)))[0]]).toEqual(['active', 'plus']);
    await refresh(token, at(95 * DAY));
    expect((await purchase(token))!.state).toBe('expired');
  });
});

describe('deleting the account', () => {
  const remove = (user: User) =>
    deleteAccount({ db: server.db, auth: server.auth, storage: server.storage, env: server.env, mailer: { send: async () => undefined }, play: client }, user.id);
  const summary = async (user: User) =>
    ((await (await server.request('/api/account/security', { headers: { Cookie: user.cookie } })).json()) as { deletionSummary: string[] }).deletionSummary;

  it('stops Google charging, and keeps the sale without saying whose it was', async () => {
    const user = await newUser();
    const token = bought(user);
    await record(user, token);
    expect((await summary(user)).at(-1)).toBe("Your Google Play subscription: we stop it, so Google doesn't charge you again");
    await remove(user);
    expect(google.stopped).toEqual([token]);
    const row = (await purchase(token))!;
    expect(row).toMatchObject({ userId: null, subscriptionId: null, autoRenewing: false, productId: 'plus' });
    expect(JSON.stringify(row)).not.toContain(user.id);
    // Nobody can pick the purchase up afterwards, and a late notification changes nothing.
    const other = await newUser();
    expect(await record(other, token, at(DAY))).toEqual({ ok: false, code: 'purchase_other_account' });
    await refresh(token, at(DAY));
    expect(await planNow(other, at(DAY))).toEqual(['free', 'free']);
  });

  it('deletes it all the same when Google is down, and stops the charging on the next hourly check', async () => {
    const user = await newUser();
    const token = bought(user);
    await record(user, token);
    google.fail = () => new PlayError('down', 503);
    await remove(user);
    expect(await server.db.select().from(users).where(eq(users.id, user.id))).toEqual([]);
    expect(google.stopped).toEqual([]);
    google.fail = null;
    expect((await sweepPlayPurchases(server.db, client, { now: at(HOUR) })).stopped).toBe(1);
    expect((await sweepPlayPurchases(server.db, client, { now: at(2 * HOUR) })).stopped).toBe(0);
    expect(google.stopped).toEqual([token]);
  });

  it('asks the student to cancel it themselves once billing is switched off again', async () => {
    const user = await newUser();
    await record(user, bought(user));
    expect((await deletionSummary({ db: server.db }, user.id)).at(-1)).toContain('cancel it in Google Play first');
  });

  it('says nothing about Google Play to a student who never bought anything', async () => {
    const user = await newUser();
    expect((await summary(user)).join(' ')).not.toContain('Google Play');
    await remove(user);
    expect(google.asked).toEqual([]);
  });
});

describe('the addresses', () => {
  const soon = () => new Date(Date.now() + 30 * DAY);

  it('take a purchase from the app and answer with the plan', async () => {
    const user = await newUser();
    const token = bought(user, { expiresAt: soon() });
    const res = await send(user, token);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ plan: { id: 'plus' }, source: 'play', renews: true, period: 'monthly', usage: { storage: { limitBytes: 300 * 1024 * 1024 } } });
    const mine = await (await server.request('/api/plans/mine', { headers: { Cookie: user.cookie } })).json();
    expect(mine).toMatchObject({ source: 'play', renews: true, period: 'monthly', playAccountId: createHash('sha256').update(user.id).digest('hex') });
  });

  it('say why a purchase is refused, and that the plan comes later when Google is down', async () => {
    const [buyer, other] = [await newUser(), await newUser()];
    const token = bought(buyer, { expiresAt: soon() });
    const answer = async (user: User, purchaseToken: unknown) => {
      const res = await send(user, purchaseToken);
      return [res.status, ((await res.json()) as { code?: string }).code];
    };
    expect(await answer(other, token)).toEqual([409, 'purchase_other_account']);
    expect(await answer(other, bought(other, { state: 'pending' }))).toEqual([422, 'purchase_not_active']);
    expect(await answer(other, bought(other, { productId: 'coins' }))).toEqual([422, 'unknown_product']);
    expect(await answer(other, '')).toEqual([400, undefined]);
    google.fail = () => new PlayError('down', 0);
    expect(await answer(buyer, token)).toEqual([502, 'play_unreachable']);
    const signedOut = await server.request('/api/billing/play/purchases', { method: 'POST', body: JSON.stringify({ purchaseToken: token }) });
    expect(signedOut.status).toBe(401);
  });

  it('take notifications only from Google, and look the purchase up rather than believe them', async () => {
    const user = await newUser();
    const token = bought(user, { expiresAt: soon() });
    expect((await notify(about(token), 'Bearer someone-else')).status).toBe(401);
    expect(google.asked).toEqual([]);
    expect((await notify(about(token, 4))).status).toBe(204);
    expect((await planOf(server.db, user.id)).plan.id).toBe('plus');
    // It says "expired", but Google says the purchase is active.
    expect((await notify(about(token, 13))).status).toBe(204);
    expect((await planOf(server.db, user.id)).plan.id).toBe('plus');
    // A refund, as the voided purchase notification.
    change(token, { state: 'expired' });
    const refund = { packageName: PACKAGE, voidedPurchaseNotification: { purchaseToken: token, orderId: 'GPA.1', productType: 1, refundType: 1 } };
    expect((await notify(refund)).status).toBe(204);
    expect((await planOf(server.db, user.id)).plan.id).toBe('free');
  });

  it('take one they cannot use as received, and ask for it again when Google is down', async () => {
    const token = bought(await newUser());
    expect((await notify({ ...about(token), packageName: 'com.someone.else' })).status).toBe(204);
    expect((await notify({ packageName: PACKAGE, testNotification: { version: '1.0' } })).status).toBe(204);
    expect((await notify('nonsense')).status).toBe(204);
    expect(google.asked).toEqual([]);
    google.fail = () => new PlayError('down', 503);
    expect((await notify(about(token))).status).toBe(500);
  });

  it('sell each paid plan with its product, and nothing while billing is off', async () => {
    type List = { plans: { id: string; play?: unknown }[] };
    const list = async (from: Server) => ((await (await from.request('/api/plans')).json()) as List).plans.map((p) => [p.id, p.play]);
    expect(await list(server)).toEqual(PLAN_IDS.map((id) => [id, id === 'free' ? undefined : { productId: id, monthly: 'monthly', yearly: 'yearly' }]));

    const off = await createTestServer();
    try {
      expect(await list(off)).toEqual(PLAN_IDS.map((id) => [id, undefined]));
      const { cookie } = await off.signUp('off@example.com');
      const mine = (await (await off.request('/api/plans/mine', { headers: { Cookie: cookie } })).json()) as object;
      expect(mine).not.toHaveProperty('playAccountId');
      const sent = await off.request('/api/billing/play/purchases', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify({ purchaseToken: 't' }) });
      expect([sent.status, ((await sent.json()) as { code: string }).code]).toEqual([503, 'billing_off']);
      expect((await off.request('/api/billing/play/notifications', { method: 'POST', body: '{}' })).status).toBe(503);
    } finally {
      await off.close();
    }
  });
});
