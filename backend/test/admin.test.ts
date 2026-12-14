import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { paiseOf, planTermsFrom, rupeesInput, rupeesText, sameTerms, wholeOf } from '../src/admin/forms.ts';
import { formToken, isAdmin } from '../src/admin/pages.ts';
import { dayOf } from '../src/ai/usage.ts';
import { adminActions, aiRequests, aiUsage, mcpUsage, planVersions, playPurchases, subscriptions, user } from '../src/db/schema.ts';
import { readEnv } from '../src/env.ts';
import { LAUNCH_PLANS } from '../src/plans/catalog.ts';
import { addSubscription, currentPlan, planOf } from '../src/plans/service.ts';
import { createTestServer } from './helpers.ts';

// The admin pages (src/admin/): who may open them, publishing a plan's next version (running
// subscriptions keep theirs), giving someone a plan and ending it, and what admins did being kept.

type Server = Awaited<ReturnType<typeof createTestServer>>;

/** An admin's (or anyone's) browser: their session cookie on every request; forms posted as forms. */
function browser(server: Server, cookie = '') {
  const get = (path: string) => server.app.request(`http://localhost:4000${path}`, { headers: cookie ? { Cookie: cookie } : {} });
  const post = (path: string, fields: Record<string, string | string[]>) => {
    const body = new URLSearchParams();
    for (const [name, value] of Object.entries(fields)) for (const v of [value].flat()) body.append(name, v);
    return server.app.request(`http://localhost:4000${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://localhost:4000', ...(cookie ? { Cookie: cookie } : {}) },
      body,
    });
  };
  /** The form token on a page with a form that changes something (the same on every page of a session). */
  const token = async (path = '/admin/plans/plus') => /name="token" value="([^"]+)"/.exec(await (await get(path)).text())?.[1] ?? '';
  return { get, post, token };
}

async function signUpVerified(server: Server, email: string) {
  const { cookie, user: made } = await server.signUp(email);
  await server.db.update(user).set({ emailVerified: true }).where(eq(user.id, made.id));
  return { cookie, id: made.id };
}

/** The plan form's fields for these terms (as the page fills them in), changed by `change`. */
function planForm(terms: typeof LAUNCH_PLANS.plus, version: number, token: string, change: Record<string, string | string[]> = {}) {
  return {
    token,
    version: String(version),
    name: terms.name,
    monthly: rupeesInput(terms.monthlyPaise),
    annual: terms.annualPaise === null ? '' : rupeesInput(terms.annualPaise),
    dailyCredits: String(terms.dailyCredits),
    mcpWritesPerDay: terms.mcpWritesPerDay === null ? '' : String(terms.mcpWritesPerDay),
    storageMb: String(terms.storageMb),
    rolloverCap: String(terms.rolloverCap),
    ...(terms.ads ? { ads: 'on' } : {}),
    features: [...terms.features],
    note: 'Pilot change',
    confirm: 'on',
    ...change,
  };
}

describe('the admin pages', () => {
  let server: Server;
  let admin: ReturnType<typeof browser>;
  let adminId: string;

  beforeAll(async () => {
    // Written in another case, to check emails are compared without it.
    server = await createTestServer({ ADMIN_EMAILS: 'Boss@Example.com, second@example.com' });
    const made = await signUpVerified(server, 'boss@example.com');
    adminId = made.id;
    admin = browser(server, made.cookie);
  });
  afterAll(() => server.close());

  describe('who may open them', () => {
    it('sends someone signed out to sign in, and shows the sign-in page', async () => {
      const res = await browser(server).get('/admin');
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe('/admin/sign-in');

      const signIn = await browser(server).get('/admin/sign-in');
      expect(signIn.status).toBe(200);
      expect(await signIn.text()).toContain('Admin sign-in');
      // An admin who is signed in goes straight to the pages.
      expect((await admin.get('/admin/sign-in')).headers.get('Location')).toBe('/admin');
    });

    it("refuses an account that isn't an admin, or whose email isn't verified", async () => {
      const someone = await server.signUp('someone@example.com');
      const res = await browser(server, someone.cookie).get('/admin');
      expect(res.status).toBe(403);
      expect(await res.text()).toContain("someone@example.com can't open the admin pages");

      // The admin's own address, but not verified: anyone could have signed up with it.
      const unverified = await server.signUp('second@example.com');
      expect((await browser(server, unverified.cookie).get('/admin')).status).toBe(403);
      expect((await browser(server, unverified.cookie).get('/admin/plans/plus')).status).toBe(403);
    });

    it('lets an admin in, and is never cached, indexed or framed', async () => {
      const res = await admin.get('/admin');
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
      expect(res.headers.get('X-Frame-Options')).toBe('DENY');
      expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
      expect(await res.text()).toContain('Signed in as <strong>boss@example.com</strong>');
    });

    it('decides who is an admin by verified email, without case', () => {
      const env = readEnv({ NODE_ENV: 'test', FILES_DIR: '/tmp/x', ADMIN_EMAILS: ' A@x.com ,b@y.org,a@X.com ' });
      expect(env.admin.emails).toEqual(['a@x.com', 'b@y.org']);
      expect(isAdmin(env, { email: 'A@X.COM', emailVerified: true })).toBe(true);
      expect(isAdmin(env, { email: 'a@x.com', emailVerified: false })).toBe(false);
      expect(isAdmin(env, { email: 'c@x.com', emailVerified: true })).toBe(false);
      expect(readEnv({ NODE_ENV: 'test', FILES_DIR: '/tmp/x' }).admin.emails).toEqual([]);
      expect(() => readEnv({ NODE_ENV: 'test', FILES_DIR: '/tmp/x', ADMIN_EMAILS: 'boss@example.com, not-an-email' })).toThrow(/ADMIN_EMAILS/);
    });

    it('turns down a form without this session’s token, and changes nothing', async () => {
      const before = await currentPlan(server.db, 'plus');
      const form = planForm(LAUNCH_PLANS.plus, before.version, '', { dailyCredits: '99' });
      expect((await admin.post('/admin/plans/plus', form)).status).toBe(403);
      expect((await admin.post('/admin/plans/plus', { ...form, token: formToken('another-secret', 'some-session') })).status).toBe(403);
      // The same admin signed in again elsewhere: the first session's token isn't this one's.
      const again = await server.request('/api/auth/sign-in/email', {
        method: 'POST',
        body: JSON.stringify({ email: 'boss@example.com', password: 'correct-horse-battery' }),
      });
      expect(again.status).toBe(200);
      const elsewhere = browser(server, again.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '));
      expect(await elsewhere.token()).not.toBe(await admin.token());
      const refused = await elsewhere.post('/admin/plans/plus', { ...form, token: await admin.token() });
      expect(refused.status).toBe(403);
      expect(await refused.text()).toContain('This form has expired');
      expect((await currentPlan(server.db, 'plus')).version).toBe(before.version);
    });
  });

  describe('plans', () => {
    it("publishes a plan's next version: running subscriptions keep theirs, new ones get it", async () => {
      const { id: before } = await signUpVerified(server, 'plus-before@example.com');
      await addSubscription(server.db, { userId: before, plan: 'plus', source: 'grant', startsAt: new Date(Date.now() - 1000), endsAt: null });

      const current = await currentPlan(server.db, 'plus');
      const page = await (await admin.get('/admin/plans/plus')).text();
      expect(page).toContain(`Publish version ${current.version + 1}`);
      expect(page).toContain('Subscriptions already running keep the version they have.');

      const res = await admin.post('/admin/plans/plus', planForm(LAUNCH_PLANS.plus, current.version, await admin.token(), { dailyCredits: '20', annual: '' }));
      expect(res.status).toBe(303);
      expect(res.headers.get('Location')).toBe(`/admin/plans/plus?published=${current.version + 1}`);
      expect(await (await admin.get(res.headers.get('Location')!)).text()).toContain(`Version ${current.version + 1} published.`);

      const published = await currentPlan(server.db, 'plus');
      expect(published).toMatchObject({ version: current.version + 1, dailyCredits: 20, annualPaise: null, monthlyPaise: 15_900 });
      const [row] = await server.db.select().from(planVersions).where(eq(planVersions.id, published.versionId));
      expect(row).toMatchObject({ createdBy: 'boss@example.com', note: 'Pilot change' });

      // The one given before keeps 15 a day; a plan given now gets 20; the app's price list says 20.
      expect((await planOf(server.db, before)).plan).toMatchObject({ version: current.version, dailyCredits: 15 });
      const { id: after } = await signUpVerified(server, 'plus-after@example.com');
      await addSubscription(server.db, { userId: after, plan: 'plus', source: 'grant', startsAt: new Date(Date.now() - 1000), endsAt: null });
      expect((await planOf(server.db, after)).plan.dailyCredits).toBe(20);
      const list = (await (await server.request('/api/plans')).json()) as { plans: { id: string; dailyCredits: number }[] };
      expect(list.plans.find((p) => p.id === 'plus')?.dailyCredits).toBe(20);

      // Kept with what it was before, what it is now and why.
      const [logged] = await server.db.select().from(adminActions).where(eq(adminActions.action, 'publish_plan'));
      expect(logged).toMatchObject({ adminId, adminEmail: 'boss@example.com', userId: null });
      expect(logged.details).toMatchObject({ plan: 'plus', version: current.version + 1, note: 'Pilot change', from: { dailyCredits: 15 }, to: { dailyCredits: 20 } });
    });

    it('gives everyone on Free a new Free at once', async () => {
      const { id } = await signUpVerified(server, 'free-user@example.com');
      const free = await currentPlan(server.db, 'free');
      expect(await (await admin.get('/admin/plans/free')).text()).toContain('Everyone on Free gets the new terms as soon as you publish them.');
      const res = await admin.post('/admin/plans/free', planForm(LAUNCH_PLANS.free, free.version, await admin.token(), { dailyCredits: '5' }));
      expect(res.status).toBe(303);
      expect((await planOf(server.db, id)).plan).toMatchObject({ id: 'free', dailyCredits: 5, version: free.version + 1 });
    });

    it('turns down terms that are wrong, unchanged, unconfirmed or out of date, and publishes nothing', async () => {
      const current = await currentPlan(server.db, 'pro');
      const terms = { ...LAUNCH_PLANS.pro };
      const send = async (change: Record<string, string | string[]>, version = current.version) =>
        admin.post('/admin/plans/pro', planForm(terms, version, await admin.token(), change));
      const refused = async (change: Record<string, string | string[]>, message: string, status = 400, version?: number) => {
        const res = await send(change, version);
        expect({ status: res.status, says: (await res.text()).includes(message) }).toEqual({ status, says: true });
      };
      await refused({}, 'Nothing has changed: these are the terms it has now.');
      await refused({ monthly: '4.999', dailyCredits: '120' }, 'The monthly price must be an amount in rupees');
      await refused({ monthly: '0', dailyCredits: '120' }, 'The monthly price must be a whole number of paise, more than 0');
      await refused({ storageMb: 'lots' }, 'Storage must be a whole number of MB.');
      await refused({ dailyCredits: '120', features: ['advanced_ai', 'flying'] }, 'There is no feature called &#34;flying&#34;.');
      await refused({ dailyCredits: '120', note: ' ' }, 'Write a note: why this is being done.');
      await refused({ dailyCredits: '120', confirm: '' }, 'Tick the box to confirm who gets the new terms.');
      await refused({ dailyCredits: '120' }, `Someone published version ${current.version} meanwhile.`, 409, current.version - 1);
      // What was typed stays in the form.
      const res = await send({ dailyCredits: '120', note: '' });
      expect(await res.text()).toContain('name="dailyCredits" value="120"');

      const free = await currentPlan(server.db, 'free');
      const freeRes = await admin.post('/admin/plans/free', planForm(LAUNCH_PLANS.free, free.version, await admin.token(), { monthly: '10', dailyCredits: '4' }));
      expect(freeRes.status).toBe(400);
      expect(await freeRes.text()).toContain('Free has no price.');

      expect((await currentPlan(server.db, 'pro')).version).toBe(current.version);
      expect((await admin.get('/admin/plans/nope')).status).toBe(404);
    });
  });

  describe('accounts', () => {
    it('finds an account by email, gives it a plan and ends it early', async () => {
      const { id } = await signUpVerified(server, 'pilot@example.com');
      const found = await admin.get('/admin/users?email=PILOT@example.com');
      expect(found.status).toBe(302);
      expect(found.headers.get('Location')).toBe(`/admin/users/${id}`);
      expect((await admin.get('/admin/users?email=nobody@example.com')).status).toBe(404);

      const given = await admin.post(`/admin/users/${id}/grant`, { token: await admin.token(), plan: 'pro', days: '30', note: 'Pilot tester' });
      expect(given.status).toBe(303);
      expect(given.headers.get('Location')).toBe(`/admin/users/${id}?done=granted`);
      const mine = await planOf(server.db, id);
      expect(mine).toMatchObject({ source: 'grant', plan: { id: 'pro' } });
      expect(Date.parse(mine.endsAt!) - Date.now()).toBeGreaterThan(29.9 * 86_400_000);

      const page = await (await admin.get(`/admin/users/${id}?done=granted`)).text();
      expect(page).toContain('The plan was given.');
      expect(page).toContain('Now: Pro v1');
      expect(page).toContain('Given by an admin');
      expect(page).toContain('Gave Pro for 30 days — “Pilot tester”');

      const [sub] = await server.db.select().from(subscriptions).where(eq(subscriptions.userId, id));
      const ended = await admin.post(`/admin/subscriptions/${sub.id}/end`, { token: await admin.token(), note: 'Pilot over' });
      expect(ended.status).toBe(303);
      expect((await planOf(server.db, id)).source).toBe('free');
      const again = await admin.post(`/admin/subscriptions/${sub.id}/end`, { token: await admin.token(), note: 'Twice' });
      expect(again.status).toBe(409);
      expect(await again.text()).toContain('That subscription had already ended.');
      expect((await admin.post('/admin/subscriptions/nope/end', { token: await admin.token(), note: 'x' })).status).toBe(404);

      const kept = await server.db.select().from(adminActions).where(eq(adminActions.userId, id));
      expect(kept.map((a) => a.action).sort()).toEqual(['end_subscription', 'grant_plan']);
      expect(kept.find((a) => a.action === 'end_subscription')?.details).toMatchObject({ subscription: sub.id, source: 'grant', note: 'Pilot over' });
    });

    it("shows a plan paid for through Google Play, and leaves ending it to the Play Console", async () => {
      const { id } = await signUpVerified(server, 'payer@example.com');
      const until = new Date(Date.now() + 30 * 86_400_000);
      await addSubscription(server.db, { userId: id, plan: 'plus', source: 'play', startsAt: new Date(Date.now() - 1000), endsAt: until });
      const [sub] = await server.db.select().from(subscriptions).where(eq(subscriptions.userId, id));
      const purchase = { purchaseToken: 'a-token', userId: id, productId: 'plus', basePlanId: 'monthly', state: 'active', expiresAt: until.toISOString(), autoRenewing: true, subscriptionId: sub.id, checkedAt: new Date().toISOString() };
      await server.db.insert(playPurchases).values(purchase);

      const page = await (await admin.get(`/admin/users/${id}`)).text();
      expect(page).toContain('Paid through Google Play, renews');
      expect(page).toContain('Cancel or refund it in the Play Console.');
      expect(page).not.toContain('End now');
      // The purchase token opens the purchase at Google, so it isn't shown.
      expect(page).not.toContain('a-token');
      expect(await (await admin.get('/admin')).text()).toContain('1 paid');

      await server.db.update(playPurchases).set({ autoRenewing: false, testPurchase: true });
      expect(await (await admin.get(`/admin/users/${id}`)).text()).toContain('Paid through Google Play, doesn&#39;t renew (test purchase, no money paid)');

      const ended = await admin.post(`/admin/subscriptions/${sub.id}/end`, { token: await admin.token(), note: 'Refund' });
      expect(ended.status).toBe(409);
      expect(await ended.text()).toContain('Cancel or refund it in the Play Console, and it ends here by itself.');
      expect((await planOf(server.db, id)).source).toBe('play');
    });

    it('gives a plan until it is ended, and turns down a wrong one', async () => {
      const { id } = await signUpVerified(server, 'forever@example.com');
      const send = async (fields: Record<string, string>) => admin.post(`/admin/users/${id}/grant`, { token: await admin.token(), ...fields });
      for (const [fields, message] of [
        [{ plan: 'free', days: '5', note: 'x' }, 'Pick a plan to give'],
        [{ plan: 'pro', days: '0', note: 'x' }, 'Days must be a whole number from 1 to 3660'],
        [{ plan: 'pro', days: '9999', note: 'x' }, 'Days must be a whole number from 1 to 3660'],
        [{ plan: 'pro', days: '5' }, 'Write a note'],
      ] as const) {
        const res = await send(fields);
        expect({ status: res.status, says: (await res.text()).includes(message) }).toEqual({ status: 400, says: true });
      }
      expect((await planOf(server.db, id)).source).toBe('free');

      expect((await send({ plan: 'plus', days: '', note: 'Teacher' })).status).toBe(303);
      expect(await planOf(server.db, id)).toMatchObject({ source: 'grant', endsAt: null, plan: { id: 'plus' } });
      expect((await admin.post('/admin/users/nope/grant', { token: await admin.token(), plan: 'pro', days: '5', note: 'x' })).status).toBe(404);
    });

    it("shows an account's use today, and escapes what people typed", async () => {
      const { user: made } = await server.signUp('typed@example.com');
      await server.db.update(user).set({ name: '<script>alert(1)</script>' }).where(eq(user.id, made.id));
      const page = await (await admin.get(`/admin/users/${made.id}`)).text();
      expect(page).not.toContain('<script>alert(1)</script>');
      expect(page).toContain('&#60;script&#62;alert(1)&#60;/script&#62;');
      expect(page).toContain('not verified');
      expect(page).toContain('None: on Free.');
      // Free's credits a day (an earlier test changed them).
      expect(page).toMatch(/AI credits<\/td><td>0<\/td><td>\d+<\/td>/);
      expect((await admin.get('/admin/users/nope')).status).toBe(404);
    });
  });

  it('shows the plans, AI use, flagged days and what admins did', async () => {
    const { id } = await signUpVerified(server, 'busy@example.com');
    const today = dayOf();
    await server.db.insert(aiUsage).values({ userId: id, day: today, count: 4, credits: 9, microUsd: 12_345 });
    // What the requests really cost us, from the request log as the AI ceiling counts it: an answered one, and
    // a failed one the provider still charged for. ai_usage's own cost (answered only) is not what's shown.
    await server.db.insert(aiRequests).values([
      { userId: id, action: 'make_note', model: 'm', status: 'ok', cost: 0.012345 },
      { userId: id, action: 'make_note', model: 'm', status: 'error', cost: 0.002 },
    ]);
    // Yesterday, in India: only a profile-photo check, which no one is charged credits for.
    const yesterday = new Date(Date.now() - 86_400_000);
    await server.db
      .insert(aiRequests)
      .values({ userId: id, action: 'avatar-moderation', model: 'm', status: 'ok', cost: 0.001, createdAt: yesterday.toISOString() });
    await server.db.insert(mcpUsage).values({ userId: id, day: today, writes: 2_345, flaggedAt: new Date().toISOString() });
    // Not flagged, and flagged too long ago: neither is listed.
    const quiet = await signUpVerified(server, 'quiet@example.com');
    await server.db.insert(mcpUsage).values({ userId: quiet.id, day: today, writes: 40 });
    const longAgo = new Date(Date.now() - 40 * 86_400_000);
    await server.db.insert(mcpUsage).values({ userId: quiet.id, day: dayOf(longAgo), writes: 2_500, flaggedAt: longAgo.toISOString() });

    const page = await (await admin.get('/admin')).text();
    expect(page).toContain('<a href="/admin/plans/pro_max">Pro Max</a>');
    expect(page).toContain('₹1,999');
    expect(page).toContain('₹19,990');
    expect(page).toMatch(new RegExp(`<td>${today}</td><td>1</td><td>4</td><td>9</td><td>\\$0\\.0143</td><td>\\$0\\.0020</td>`));
    expect(page).toMatch(new RegExp(`<td>${dayOf(yesterday)}</td><td>0</td><td>0</td><td>0</td><td>\\$0\\.0010</td><td>\\$0\\.0000</td>`));
    // This month's days add up to the AI ceiling's spend at the top of the page.
    const thisMonth = today.slice(0, 7) === dayOf(yesterday).slice(0, 7) ? '$0.0153' : '$0.0143';
    expect(page).toContain(`AI this month (India time): ${thisMonth}`);
    expect(page).toMatch(new RegExp(`<td>${today}</td><td><a href="/admin/users/${id}">busy@example.com</a></td><td>2,345</td>`));
    expect(page).not.toContain('quiet@example.com');
    expect(page).toContain('Published plus version');
  });
});

describe('the admin pages, off', () => {
  it("don't exist without ADMIN_EMAILS", async () => {
    const server = await createTestServer();
    try {
      const { cookie, user: made } = await server.signUp('boss@example.com');
      await server.db.update(user).set({ emailVerified: true }).where(eq(user.id, made.id));
      expect((await browser(server, cookie).get('/admin')).status).toBe(404);
      expect((await browser(server).get('/admin/sign-in')).status).toBe(404);
    } finally {
      await server.close();
    }
  });
});

describe('the admin forms', () => {
  it('reads rupees and whole numbers as typed', () => {
    expect(paiseOf('79')).toBe(7_900);
    expect(paiseOf('₹1,999')).toBe(199_900);
    expect(paiseOf('79.5')).toBe(7_950);
    expect(paiseOf('79.05')).toBe(7_905);
    expect(paiseOf(' ')).toBeNull();
    expect(paiseOf('79.505')).toBeUndefined();
    expect(paiseOf('-5')).toBeUndefined();
    expect(paiseOf('ten')).toBeUndefined();
    expect(wholeOf('5,000')).toBe(5_000);
    expect(wholeOf('')).toBeNull();
    expect(wholeOf('2.5')).toBeUndefined();
    expect(rupeesInput(7_900)).toBe('79');
    expect(rupeesInput(7_950)).toBe('79.50');
    expect(rupeesText(1_999_000)).toBe('₹19,990');
    expect(rupeesText(10_000_000)).toBe('₹1,00,000');
    expect(rupeesText(7_950)).toBe('₹79.50');
  });

  it('reads a blank daily limit as none, and compares terms in any feature order', () => {
    const plus = LAUNCH_PLANS.plus;
    const checked = planTermsFrom(planForm(plus, 1, 't', { mcpWritesPerDay: '', storageMb: '400' }), 'plus', plus);
    expect(checked).toMatchObject({ ok: true, value: { terms: { mcpWritesPerDay: null, storageMb: 400 } } });
    expect(sameTerms(plus, { ...plus, features: [...plus.features].reverse() })).toBe(true);
    expect(sameTerms(plus, { ...plus, ads: !plus.ads })).toBe(false);
  });
});
