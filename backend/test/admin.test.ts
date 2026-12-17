import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ticks } from '../src/admin/charts.ts';
import { paiseOf, planTermsFrom, rupeesInput, rupeesText, sameTerms, wholeOf } from '../src/admin/forms.ts';
import { formToken, isAdmin } from '../src/admin/pages.ts';
import { ServerTiming } from '../src/admin/timing.ts';
import {
  accountList,
  accountUse,
  activity,
  activityByDay,
  adRewardDays,
  extraFiles,
  indiaMidnight,
  paidPlans,
  trials,
  useByPlan,
  windows,
  type PlanKind,
} from '../src/admin/stats.ts';
import { spentSince } from '../src/ai/log.ts';
import { addDays, dayOf } from '../src/ai/usage.ts';
import {
  adminActions,
  adRewards,
  aiRequests,
  aiUsage,
  files,
  mcpAuditLog,
  mcpUsage,
  oauthClient,
  oauthConsent,
  planVersions,
  playPurchases,
  session,
  storageOverages,
  subscriptions,
  syncedRows,
  user,
} from '../src/db/schema.ts';
import { readEnv } from '../src/env.ts';
import { MB } from '../src/files/quota.ts';
import { LAUNCH_PLANS, PLAN_IDS, type PlanId } from '../src/plans/catalog.ts';
import { addSubscription, currentPlan, endSubscription, planOf, publishPlanVersion } from '../src/plans/service.ts';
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

/** A card of a page: from its heading to the next one. */
function section(page: string, heading: string): string {
  const start = page.indexOf(`<h2>${heading}</h2>`);
  if (start < 0) throw new Error(`No "${heading}" on the page.`);
  const end = page.indexOf('<h2>', start + 1);
  return page.slice(start, end < 0 ? undefined : end);
}

/** A cell's text: tags dropped, spaces closed up. */
const cellText = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/** The cells after the first one, as text, of the row whose first cell reads `first` (an account's: "email name"). */
function cells(html: string, first: string): string[] {
  const rows = [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((c) => cellText(c[1])));
  const found = rows.find((r) => r[0] === first);
  if (!found) throw new Error(`No row for "${first}".`);
  return found.slice(1);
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
    maxUsers: String(terms.maxUsers),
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

    it('marks the page it is on in the menu, and takes nothing from elsewhere', async () => {
      const pages = [
        ['/admin', '/admin'],
        ['/admin/users?q=boss', '/admin/users'],
        [`/admin/users/${adminId}`, '/admin/users'],
        ['/admin/plans/pro_max', '/admin/plans/pro_max'],
      ];
      for (const [path, here] of pages) {
        const page = await (await admin.get(path)).text();
        expect([...page.matchAll(/<a href="([^"]+)" aria-current="page">/g)].map((m) => m[1])).toEqual([here]);
        // Their policy lets nothing in from anywhere else: the style, the logo and the icons are all in the page.
        expect(page).not.toMatch(/\ssrc=|url\(|@import|<link\b/);
      }
    });

    it("tells an admin's browser where each page's time went on the server, and nobody else", async () => {
      /** Each part's milliseconds, by name. */
      const parts = (header: string) => Object.fromEntries(header.split(', ').map((entry) => [entry.split(';')[0], Number(/;dur=([\d.]+)/.exec(entry)?.[1])]));
      for (const path of ['/admin', '/admin/users', `/admin/users/${adminId}`, '/admin/plans/plus']) {
        const res = await admin.get(path);
        expect(res.status).toBe(200);
        const header = res.headers.get('Server-Timing') ?? '';
        expect(header).toMatch(
          /^session;dur=[\d.]+;desc="Signed-in check", ceiling;dur=[\d.]+;desc="AI spend this month", data;dur=[\d.]+;desc="The page's database queries", page;dur=[\d.]+;desc="Building the page", total;dur=[\d.]+;desc="On the server, in all"$/,
        );
        // The parts add up to the whole, each rounded to a tenth of a millisecond.
        const t = parts(header);
        expect(Math.abs(t.session + t.ceiling + t.data + t.page - t.total)).toBeLessThan(0.3);
      }
      // Not for someone signed out, nor on the sign-in page, nor for an account that isn't an admin's.
      expect((await browser(server).get('/admin')).headers.get('Server-Timing')).toBeNull();
      expect((await browser(server).get('/admin/sign-in')).headers.get('Server-Timing')).toBeNull();
      const nosy = await server.signUp('nosy@example.com');
      const refused = await browser(server, nosy.cookie).get('/admin');
      expect(refused.status).toBe(403);
      expect(refused.headers.get('Server-Timing')).toBeNull();
      // Nor on what a form gets back: the page it leads to has its own.
      const expired = await admin.post('/admin/plans/plus', { note: 'no token' });
      expect(expired.status).toBe(403);
      expect(expired.headers.get('Server-Timing')).toBeNull();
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
      expect(page).toContain('<p>Paid through Google Play, until ');
      expect(page).toContain('Cancel or refund it in the Play Console.');
      expect(page).not.toContain('End now');
      // The purchase token opens the purchase at Google, so it isn't shown.
      expect(page).not.toContain('a-token');
      // The overview counts it as paying, on Plus.
      const paying = /<span class="label">Paying<\/span><span class="value">(\d+)<\/span>/;
      const paidOnPlus = (page: string) => cells(section(page, 'Accounts on each plan'), 'Plus')[5];
      const overview = await (await admin.get('/admin')).text();
      expect(overview).toMatch(paying);
      expect(paidOnPlus(overview)).toBe('1');

      await server.db.update(playPurchases).set({ autoRenewing: false, testPurchase: true });
      const tested = await (await admin.get(`/admin/users/${id}`)).text();
      expect(tested).toContain('Paid through Google Play, doesn&#39;t renew (test purchase, no money paid)');
      expect(tested).toContain('<p>Test purchase on Google Play (no money paid), until ');
      // A licence tester's purchase pays nothing: no longer counted as paying.
      const after = await (await admin.get('/admin')).text();
      expect(Number(paying.exec(after)?.[1])).toBe(Number(paying.exec(overview)?.[1]) - 1);
      expect(paidOnPlus(after)).toBe('0 + 1 test');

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

      // Credits from a rewarded ad today show next to the plan's.
      await server.db.insert(adRewards).values({ transactionId: `typed-${made.id}`, userId: made.id, day: dayOf(), credits: 2 });
      const after = await (await admin.get(`/admin/users/${made.id}`)).text();
      expect(after).toMatch(/AI credits<\/td><td>0<\/td><td>\d+ \(\+ 2 from ads\)<\/td>/);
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

describe("the admin pages' Server-Timing", () => {
  it('adds up a part measured more than once, and counts a part whose work fails', async () => {
    const timing = new ServerTiming();
    const wait = (ms: number) => () => new Promise((done) => setTimeout(done, ms));
    await timing.measure('data', wait(15));
    await timing.measure('data', wait(15));
    await expect(timing.measure('session', () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    const header = timing.header();
    expect(header.match(/data;/g)).toHaveLength(1);
    expect(Number(/data;dur=([\d.]+)/.exec(header)?.[1])).toBeGreaterThanOrEqual(25);
    expect(header).toMatch(/^data;dur=[\d.]+;desc="The page's database queries", session;dur=[\d.]+;desc="Signed-in check", page;dur=/);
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

  it('reads how many people a plan is for, the main account included', () => {
    const pro = LAUNCH_PLANS.pro;
    expect(planTermsFrom(planForm(pro, 1, 't', { maxUsers: '4' }), 'pro', pro)).toMatchObject({ ok: true, value: { terms: { maxUsers: 4 } } });
    for (const users of ['', 'two', '2.5']) {
      expect(planTermsFrom(planForm(pro, 1, 't', { maxUsers: users }), 'pro', pro)).toEqual({
        ok: false,
        error: 'Users must be a whole number (1: the main account only).',
      });
    }
    expect(sameTerms(pro, { ...pro, maxUsers: pro.maxUsers + 1 })).toBe(false);
  });
});

describe('the dashboard', () => {
  // A database made here, so every number is known: 11 accounts on Free, Starter (trials), Plus (one paid, one a
  // tester's purchase) and Pro (one given, one paid yearly), with AI use, AI apps' changes, files and sign-ups on
  // known India days.
  let server: Server;
  let admin: ReturnType<typeof browser>;
  let now: Date;
  let today: string;
  const DAY = 86_400_000;
  const at = (ms: number) => new Date(now.getTime() + ms);
  /** 10:00 in India, `n` days before today. */
  const daysAgo = (n: number) => new Date(indiaMidnight(addDays(today, -n)).getTime() + 10 * 3_600_000);
  const IST_DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
  const ids: Record<string, string> = {};
  const NAMES = ['free1', 'free2', 'trial1', 'trial2', 'given', 'payer', 'tester', 'ended-free', 'ended-paid', 'old-trial'] as const;

  beforeAll(async () => {
    now = new Date();
    today = windows(now).today;
    server = await createTestServer({ ADMIN_EMAILS: 'boss@example.com' });
    const boss = await signUpVerified(server, 'boss@example.com');
    admin = browser(server, boss.cookie);
    ids.boss = boss.id;
    for (const name of NAMES) ids[name] = (await server.signUp(`${name}@example.com`)).user.id;
    const db = server.db;

    // Plans: two trials running (one ends in 2 days), Pro given, Plus paid monthly, Plus on a tester's purchase, two
    // trials that ended in the last 30 days (one ended early by an admin; the other account then paid for Pro yearly,
    // not renewing), one 40 days ago.
    await addSubscription(db, { userId: ids.trial1, plan: 'starter', source: 'trial', startsAt: at(-DAY), endsAt: at(2 * DAY) });
    await addSubscription(db, { userId: ids.trial2, plan: 'starter', source: 'trial', startsAt: at(-2 * DAY), endsAt: at(5 * DAY) });
    await addSubscription(db, { userId: ids.given, plan: 'pro', source: 'grant', startsAt: at(-DAY), endsAt: null });
    const paid = await addSubscription(db, { userId: ids.payer, plan: 'plus', source: 'play', startsAt: at(-DAY), endsAt: at(29 * DAY) });
    const tested = await addSubscription(db, { userId: ids.tester, plan: 'plus', source: 'play', startsAt: at(-DAY), endsAt: at(364 * DAY) });
    const cut = await addSubscription(db, { userId: ids['ended-free'], plan: 'starter', source: 'trial', startsAt: at(-10 * DAY), endsAt: at(4 * DAY) });
    await endSubscription(db, cut.id, at(-3 * DAY));
    await addSubscription(db, { userId: ids['ended-paid'], plan: 'starter', source: 'trial', startsAt: at(-12 * DAY), endsAt: at(-5 * DAY) });
    const yearly = await addSubscription(db, { userId: ids['ended-paid'], plan: 'pro', source: 'play', startsAt: at(-5 * DAY), endsAt: at(360 * DAY) });
    await addSubscription(db, { userId: ids['old-trial'], plan: 'starter', source: 'trial', startsAt: at(-47 * DAY), endsAt: at(-40 * DAY) });
    const purchase = (token: string, name: string, productId: string, basePlanId: string, subscriptionId: string) => ({
      purchaseToken: token,
      userId: ids[name],
      productId,
      basePlanId,
      state: 'active',
      autoRenewing: true,
      subscriptionId,
      checkedAt: now.toISOString(),
    });
    await db.insert(playPurchases).values([
      purchase('token-paid', 'payer', 'plus', 'monthly', paid.id),
      { ...purchase('token-test', 'tester', 'plus', 'yearly', tested.id), testPurchase: true },
      { ...purchase('token-yearly', 'ended-paid', 'pro', 'yearly', yearly.id), state: 'canceled', autoRenewing: false },
    ]);

    // Joined: today, apart from four.
    for (const [name, n] of [['given', 20], ['ended-free', 10], ['ended-paid', 12], ['old-trial', 45]] as const) {
      await db.update(user).set({ createdAt: daysAgo(n) }).where(eq(user.id, ids[name]));
    }
    // Seen: signing up made a session now. Six have none, given's was last used 10 days ago, payer's was made 20 days
    // ago and last used 2 days ago, and trial2 is seen through an AI app. free1 is seen both ways (an AI app worked in
    // its account yesterday) and has an old sign-in that has expired.
    for (const name of ['free2', 'trial2', 'tester', 'ended-free', 'ended-paid', 'old-trial']) await db.delete(session).where(eq(session.userId, ids[name]));
    await db.update(session).set({ createdAt: daysAgo(10), updatedAt: daysAgo(10) }).where(eq(session.userId, ids.given));
    await db.update(session).set({ createdAt: daysAgo(20), updatedAt: daysAgo(2) }).where(eq(session.userId, ids.payer));
    await db.insert(session).values({ id: 'expired', token: 'expired', userId: ids.free1, createdAt: daysAgo(40), updatedAt: daysAgo(40), expiresAt: daysAgo(33) });
    await db.insert(mcpAuditLog).values([
      { userId: ids.free1, tool: 'search_notes', status: 'ok', createdAt: daysAgo(1).toISOString() },
      { userId: ids.trial2, tool: 'search_notes', status: 'ok' },
    ]);
    // Found by name as well as by email.
    await db.update(user).set({ name: 'Asha Devi' }).where(eq(user.id, ids.trial1));

    // Use: AI today and on earlier days (given's 40 days ago is too old to count), AI apps' changes, files.
    await db.insert(aiUsage).values([
      { userId: ids.free1, day: today, count: 3, credits: 3 },
      { userId: ids.free1, day: addDays(today, -10), count: 2, credits: 2 },
      { userId: ids.trial1, day: today, count: 2, credits: 4 },
      { userId: ids.trial2, day: addDays(today, -8), count: 5, credits: 5 },
      { userId: ids.given, day: addDays(today, -40), count: 50, credits: 50 },
      { userId: ids.payer, day: today, count: 15, credits: 15 },
    ]);
    await db.insert(aiRequests).values([
      { userId: ids.trial1, action: 'make_note', model: 'm', status: 'ok', cost: 0.002 },
      { userId: ids.trial1, action: 'make_note', model: 'm', status: 'error', cost: 0.001 },
    ]);
    await db.insert(mcpUsage).values([
      { userId: ids.free1, day: addDays(today, -5), writes: 4 },
      { userId: ids.given, day: today, writes: 12 },
    ]);
    await db.insert(files).values([
      { key: 'f1', userId: ids.free1, size: 80 * MB, mimeType: 'image/png' },
      { key: 'f2', userId: ids.free2, size: 150 * MB, mimeType: 'application/pdf' },
    ]);
    await db.insert(storageOverages).values({ userId: ids.free2, overSince: at(-DAY).toISOString(), deleteAfter: at(30 * DAY).toISOString() });
    // What free1 keeps: a note (another deleted) and three cards; and ChatGPT connected.
    const kept = (table: string, rowId: string, data: Record<string, unknown>, rev: number) => ({
      userId: ids.free1,
      table,
      rowId,
      data,
      modifiedAt: now.toISOString(),
      rev,
    });
    await db.insert(syncedRows).values([
      kept('notes', 'n1', { title: 'Mitochondria', deleted_at: null }, 1),
      kept('notes', 'n2', { title: 'Old', deleted_at: now.toISOString() }, 2),
      kept('cards', 'c1', { deleted_at: null }, 3),
      kept('cards', 'c2', {}, 4),
      kept('cards', 'c3', { front: 'x' }, 5),
    ]);
    await db.insert(oauthClient).values({ id: 'client', clientId: 'chatgpt', redirectUris: ['https://chatgpt.com/callback'] });
    await db.insert(oauthConsent).values({ id: 'consent', clientId: 'chatgpt', userId: ids.free1, scopes: ['openid'], createdAt: now, updatedAt: now });
  });
  afterAll(() => server.close());

  it('counts the accounts, the new ones, the active ones and today’s AI', async () => {
    expect(await activity(server.db, now)).toEqual({
      accounts: 11,
      new7: 7,
      // boss, free1, trial1 and payer (sessions; payer's last used 2 days ago) and trial2 (an AI app); given 10 days ago.
      active7: 5,
      active30: 6,
      aiToday: { accounts: 3, requests: 20, credits: 22 },
    });
  });

  it("counts each plan's accounts once, and adds up their use", async () => {
    const plans = await useByPlan(server.db, server.env.ai.prices, now);
    expect(plans.map((p) => p.plan)).toEqual([...PLAN_IDS]);
    const by = Object.fromEntries(plans.map((p) => [p.plan, p]));
    const kinds = (some: Partial<Record<PlanKind, number>>) => ({ trial: 0, grant: 0, offer: 0, play: 0, test: 0, free: 0, ...some });
    expect(by.free).toEqual({
      plan: 'free',
      accounts: 5,
      kinds: kinds({ free: 5 }),
      active7: 2,
      aiAccounts7: 1,
      // 5 accounts × Free's 3 a day; free1 used all 3.
      creditsToday: 3,
      allowanceToday: 15,
      outToday: 1,
      credits30: 5,
      requests30: 5,
      costMicroUsd30: 0,
      changes30: 4,
      storedBytes: 230 * MB,
      allowedBytes: 500 * MB,
      // free1 at exactly 80% of its 100 MB, free2 over it.
      nearlyFull: 2,
      overStorage: 1,
    });
    expect(by.starter).toEqual({
      plan: 'starter',
      accounts: 2,
      kinds: kinds({ trial: 2 }),
      active7: 2,
      // trial2's AI was 8 days ago: in the last 30 days, not the last 7.
      aiAccounts7: 1,
      creditsToday: 4,
      allowanceToday: 20,
      outToday: 0,
      credits30: 9,
      requests30: 7,
      // An answered request and a failed one, both paid for.
      costMicroUsd30: 3_000,
      changes30: 0,
      storedBytes: 0,
      allowedBytes: 400 * MB,
      nearlyFull: 0,
      overStorage: 0,
    });
    expect(by.plus).toMatchObject({ accounts: 2, kinds: kinds({ play: 1, test: 1 }), active7: 1, creditsToday: 15, allowanceToday: 30, outToday: 1 });
    expect(by.pro).toMatchObject({ accounts: 2, kinds: kinds({ grant: 1, play: 1 }), active7: 0, credits30: 0, changes30: 12, allowanceToday: 200 });
    expect(by.pro_max).toMatchObject({ accounts: 0, allowanceToday: 0, storedBytes: 0, allowedBytes: 0 });
    // Every account once, and the AI cost is the AI ceiling's spend for the same days (no account was deleted).
    expect(plans.reduce((n, p) => n + p.accounts, 0)).toBe(11);
    const since = indiaMidnight(windows(now).from30);
    expect(plans.reduce((n, p) => n + p.costMicroUsd30, 0)).toBe(await spentSince(server.db, since, server.env.ai.prices));
  });

  it('gives each of the last 30 India days, today last', async () => {
    const days = await activityByDay(server.db, now);
    expect(days).toHaveLength(30);
    expect([days[0].day, days[29].day]).toEqual([addDays(today, -29), today]);
    const on = (n: number) => days.find((d) => d.day === addDays(today, -n));
    expect(on(0)).toEqual({ day: today, signUps: 7, aiAccounts: 3, aiRequests: 20, aiCredits: 22, changes: 12 });
    expect(on(5)).toMatchObject({ signUps: 0, aiAccounts: 0, changes: 4 });
    expect(on(8)).toMatchObject({ aiAccounts: 1, aiRequests: 5, aiCredits: 5 });
    expect(on(10)).toMatchObject({ signUps: 1, aiAccounts: 1, aiCredits: 2 });
    expect([on(12)?.signUps, on(20)?.signUps]).toEqual([1, 1]);
    // old-trial joined 45 days ago.
    expect(days.reduce((n, d) => n + d.signUps, 0)).toBe(10);
  });

  it('follows the free trials, and the plans paid through Google Play', async () => {
    expect(await trials(server.db, now)).toEqual({ running: 2, endingSoon: 1, ended: 2, endedNow: { paid: 1, given: 0, offer: 0, test: 0, free: 1 } });
    expect(await paidPlans(server.db, now)).toEqual({
      accounts: 2,
      monthly: 1,
      yearly: 1,
      renewing: 1,
      ending: 1,
      tests: 1,
      monthlyValuePaise: Math.round(LAUNCH_PLANS.plus.monthlyPaise + LAUNCH_PLANS.pro.annualPaise! / 12),
    });
    expect(await extraFiles(server.db)).toEqual({ accounts: 1, firstDeleteAfter: at(30 * DAY).toISOString() });
  });

  it('lists accounts with their plan and use: found, filtered, sorted and in pages', async () => {
    const all = await accountList(server.db, {}, now);
    expect([all.total, all.rows.length]).toEqual([11, 11]);
    // Newest first: tester signed up last of those who joined today; old-trial joined 45 days ago.
    expect([all.rows[0].email, all.rows.at(-1)?.email]).toEqual(['tester@example.com', 'old-trial@example.com']);
    const row = (name: string) => all.rows.find((r) => r.email === `${name}@example.com`)!;
    expect(row('free1')).toMatchObject({
      plan: 'free',
      kind: 'free',
      planName: 'Free',
      planVersion: 1,
      endsAt: null,
      dailyCredits: 3,
      storageMb: 100,
      creditsToday: 3,
      credits30: 5,
      requests30: 5,
      changes30: 4,
      storedBytes: 80 * MB,
    });
    expect(Date.parse(row('free1').seenAt!)).toBeGreaterThanOrEqual(now.getTime());
    expect(row('given')).toMatchObject({ plan: 'pro', kind: 'grant', endsAt: null, joinedAt: daysAgo(20).toISOString(), seenAt: daysAgo(10).toISOString() });
    expect(row('payer')).toMatchObject({ plan: 'plus', kind: 'play', endsAt: at(29 * DAY).toISOString() });
    expect(row('tester').kind).toBe('test');
    expect(row('trial2').seenAt).not.toBeNull();
    expect(row('free2').seenAt).toBeNull();

    const emails = async (filter: Parameters<typeof accountList>[1]) => (await accountList(server.db, filter, now)).rows.map((r) => r.email.split('@')[0]);
    expect((await emails({ sort: 'ai' })).slice(0, 4)).toEqual(['payer', 'trial2', 'free1', 'trial1']);
    expect((await emails({ sort: 'storage' })).slice(0, 2)).toEqual(['free2', 'free1']);
    expect((await emails({ sort: 'changes' })).slice(0, 2)).toEqual(['given', 'free1']);
    const seen = await emails({ sort: 'seen' });
    expect(seen.slice(0, 6)).toEqual(['trial2', 'trial1', 'free1', 'boss', 'payer', 'given']);
    expect(seen.slice(6).sort()).toEqual(['ended-free', 'ended-paid', 'free2', 'old-trial', 'tester']);
    expect((await emails({ plan: 'plus' })).sort()).toEqual(['payer', 'tester']);
    expect(await emails({ kind: 'test' })).toEqual(['tester']);
    expect(await emails({ plan: 'pro', kind: 'play' })).toEqual(['ended-paid']);
    expect(await emails({ q: ' TRIAL', sort: 'storage' })).toEqual(['trial2', 'trial1', 'old-trial']);
    expect(await emails({ q: 'asha' })).toEqual(['trial1']);
    const second = await accountList(server.db, { limit: 4, offset: 4 }, now);
    expect(second.total).toBe(11);
    expect(second.rows.map((r) => r.email)).toEqual(all.rows.slice(4, 8).map((r) => r.email));
  });

  it("gives an account's use: counts, never what it wrote", async () => {
    expect(await accountUse(server.db, server.env.ai.prices, ids.free1, now)).toEqual({
      seenAt: expect.any(String),
      signedIn: 1,
      aiApps: 1,
      credits30: 5,
      requests30: 5,
      failed30: 0,
      costMicroUsd30: 0,
      changes30: 4,
      files: 1,
      storedBytes: 80 * MB,
      imports: 0,
      kept: { notes: 1, folders: 0, decks: 0, cards: 3, quizzes: 0, learning_paths: 0, reminders: 0, ai_chats: 0 },
      days: [
        { day: today, credits: 3, requests: 3, changes: 0 },
        { day: addDays(today, -5), credits: 0, requests: 0, changes: 4 },
        { day: addDays(today, -10), credits: 2, requests: 2, changes: 0 },
      ],
    });
    expect(await accountUse(server.db, server.env.ai.prices, ids.trial1, now)).toMatchObject({ requests30: 2, failed30: 1, costMicroUsd30: 3_000, signedIn: 1, aiApps: 0 });
    expect(await accountUse(server.db, server.env.ai.prices, ids.free2, now)).toMatchObject({ seenAt: null, signedIn: 0, days: [] });
  });

  it('shows it all on the overview', async () => {
    const page = await (await admin.get('/admin')).text();
    const tileOf = (label: string) =>
      new RegExp(`<span class="label">${label}</span><span class="value">([^<]*)</span>(?:<span class="sub">([^<]*)</span>)?`).exec(page)?.slice(1);
    expect(tileOf('Accounts')).toEqual(['11', '7 new in the last 7 days']);
    expect(tileOf('Active in the last 7 days')).toEqual(['5', '6 in the last 30 days']);
    expect(tileOf('Paying')).toEqual(['2', 'Payments are off (BILLING_PLAY)']);
    expect(tileOf('On a free trial')).toEqual(['2', '1 trial ends in the next 3 days']);
    expect(tileOf('Given a plan')).toEqual(['1', 'by an admin']);
    expect(tileOf('From an offer')).toEqual(['0', 'free days taken']);
    expect(tileOf('On Free')).toEqual(['5', 'no plan now']);
    expect(tileOf('AI credits used today')).toEqual(['22', '3 accounts, 20 answered requests']);

    const mix = section(page, 'Accounts on each plan');
    expect(cells(mix, 'Free')).toEqual(['5', '45%', '—', '—', '—', '—', '2']);
    expect(cells(mix, 'Starter')).toEqual(['2', '18%', '2', '0', '0', '0', '2']);
    expect(cells(mix, 'Plus')).toEqual(['2', '18%', '0', '0', '0', '1 + 1 test', '1']);
    expect(cells(mix, 'Pro')).toEqual(['2', '18%', '0', '1', '0', '1', '0']);
    expect(cells(mix, 'Pro Max')).toEqual(['0', '0%', '0', '0', '0', '0', '0']);
    // The bars: 5 of 11 accounts.
    expect(mix).toContain('<span class="fill" style="width:45.5%"></span>');

    const use = section(page, 'How much each plan uses');
    expect(cells(use, 'Free')).toEqual(['3 of 15', '1', '1', '5', '5', '$0.0000', '4', '230 MB of 500 MB', '2 (1 over)']);
    expect(cells(use, 'Starter')).toEqual(['4 of 20', '0', '1', '9', '7', '$0.0030', '0', '0 KB of 400 MB', '0']);
    expect(use).toContain(
      `1 account on Free still keeps more than Free's storage after a paid plan: the first of their extra files can go from ${IST_DAY.format(at(30 * DAY))}, after three warning emails.`,
    );

    const last30 = section(page, 'The last 30 days');
    const todayLabel = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(`${today}T00:00:00Z`));
    expect(last30).toContain(`data-label="${todayLabel}" data-value="7 new accounts"`);
    expect(last30).toContain('data-value="1 new account"');
    expect(last30).toContain('10 in the last 30 days.');
    expect(last30).toContain('At most 3 in a day; 29 AI credits in the last 30 days.');
    // Every value is in the table under the chart too.
    expect(last30).toContain(`<td>${today}</td><td class="num">7</td>`);
    expect(last30).toContain(`<td>${today}</td><td class="num">3</td><td class="num">20</td><td class="num">22</td><td class="num">12</td>`);

    expect(cells(section(page, 'Free trials'), '2')).toEqual(['1', '2', '1 (50%)', '0', '0', '0', '1']);
    expect(cells(section(page, 'Paid through Google Play'), '2')).toEqual(['1', '1', '1', '1', '1', rupeesText(Math.round(15_900 + 499_000 / 12))]);
    const busiest = [...section(page, 'Most AI use, last 30 days').matchAll(/<a href="\/admin\/users\/[^"]+">([^<]+)<\/a>/g)].map((m) => m[1]);
    expect(busiest).toEqual(['payer@example.com', 'trial2@example.com', 'free1@example.com', 'trial1@example.com']);
  });

  it('counts the ads watched for AI credits, a day each for the last 7 days', async () => {
    const yesterday = addDays(today, -1);
    await server.db.insert(adRewards).values([
      { transactionId: 'admin-ad-1', userId: ids.free1, day: yesterday, credits: 1 },
      { transactionId: 'admin-ad-2', userId: ids.free1, day: yesterday, credits: 1 },
      { transactionId: 'admin-ad-3', userId: ids.free2, day: yesterday, credits: 2 },
      // Too long ago to count.
      { transactionId: 'admin-ad-4', userId: ids.free2, day: addDays(today, -7), credits: 1 },
    ]);
    try {
      const week = await adRewardDays(server.db, now, 7);
      expect(week.map((d) => d.day)).toEqual(Array.from({ length: 7 }, (_, i) => addDays(today, -i)));
      expect(week[1]).toEqual({ day: yesterday, ads: 3, accounts: 2, credits: 4 });
      expect(week.filter((d) => d.day !== yesterday).every((d) => d.ads === 0 && d.credits === 0)).toBe(true);

      const card = section(await (await admin.get('/admin')).text(), 'Ads for AI credits, last 7 days');
      expect(cells(card, yesterday)).toEqual(['3', '2', '4']);
      expect(cells(card, today)).toEqual(['0', '0', '0']);
      expect(card).toContain('1 AI credit each, at most 3 a day per account (ADS_REWARDS_PER_DAY). Break ads show at most every 120 minutes');
    } finally {
      await server.db.delete(adRewards);
    }
  });

  it('lists, finds and filters accounts on their page, and escapes what people typed', async () => {
    await server.db.update(user).set({ name: '<b>"Free 2"</b>' }).where(eq(user.id, ids.free2));
    let page = await (await admin.get('/admin/users')).text();
    expect(page).toContain('1–11 of 11 accounts');
    expect(cells(page, 'free1@example.com free1')).toEqual([IST_DAY.format(now), 'Free v1 No subscription', IST_DAY.format(now), '3 of 3', '5', '5', '4', '80 MB of 100 MB']);
    expect(cells(page, 'given@example.com given')).toEqual([IST_DAY.format(daysAgo(20)), 'Pro v1 Given by an admin', IST_DAY.format(daysAgo(10)), '0 of 100', '0', '0', '12', '0 KB of 1 GB']);
    expect(cells(page, 'payer@example.com payer')[1]).toBe(`Plus v1 Paying, until ${IST_DAY.format(at(29 * DAY))}`);
    expect(page).not.toContain('<b>"Free 2"</b>');
    expect(page).toContain('&#60;b&#62;&#34;Free 2&#34;&#60;/b&#62;');

    page = await (await admin.get('/admin/users?plan=plus&kind=test')).text();
    expect(page).toContain('1–1 of 1 account.');
    expect(page).toContain('tester@example.com');
    expect(page).not.toContain('payer@example.com');
    expect(page).toContain('<option value="plus" selected>');
    expect(page).toContain('<option value="test" selected>');

    page = await (await admin.get('/admin/users?q=%3Cscript%3E')).text();
    expect(page).toContain('No accounts match.');
    expect(page).toContain('value="&#60;script&#62;"');
    // What it doesn't know is left out, not refused.
    page = await (await admin.get('/admin/users?plan=gold&kind=nope&sort=hacked&page=-3')).text();
    expect(page).toContain('1–11 of 11 accounts');
    expect(page).toContain('<option value="joined" selected>');
    // An exact email still goes straight to the account.
    expect((await admin.get('/admin/users?email=FREE1@example.com')).headers.get('Location')).toBe(`/admin/users/${ids.free1}`);
    // So does a whole email typed into the search; part of one lists the matches.
    expect((await admin.get('/admin/users?q=free1%40EXAMPLE.com')).headers.get('Location')).toBe(`/admin/users/${ids.free1}`);
    expect(await (await admin.get('/admin/users?q=%40example.com')).text()).toContain('1–11 of 11 accounts.');
  });

  it("shows an account's use on its page", async () => {
    const page = section(await (await admin.get(`/admin/users/${ids.free1}`)).text(), 'Use');
    expect(page).toContain('signed in on 1 device or browser · 1 AI app (ChatGPT, Claude) connected');
    expect(page).toContain('Notes 1 · Folders 0 · Decks 0 · Cards 3 · Quizzes 0 · Learning paths 0 · Reminders and exams 0 · AI chats 0 · Handwriting imports 0');
    expect(page).toContain('<span class="label">AI credits, last 30 days</span><span class="value">5</span><span class="sub">5 answered requests, 0 failed</span>');
    expect(page).toContain('<span class="value">80 MB</span><span class="sub">1 file</span>');
    expect(page).toContain('(3 days with use)');
    expect(cells(page, today)).toEqual(['3', '3', '0']);
    // Counts only: not the note's title.
    expect(page).not.toContain('Mitochondria');
    const unseen = section(await (await admin.get(`/admin/users/${ids.free2}`)).text(), 'Use');
    expect(unseen).toContain('Not seen lately · signed in on 0 devices or browsers');
    expect(unseen).toContain('No AI or AI app use in the last 30 days.');
  });
});

describe('which plan the dashboard counts each account on', () => {
  let server: Server;
  let admin: ReturnType<typeof browser>;
  beforeAll(async () => {
    server = await createTestServer({ ADMIN_EMAILS: 'boss@example.com' });
    admin = browser(server, (await signUpVerified(server, 'boss@example.com')).cookie);
  });
  afterAll(() => server.close());

  it('is the plan planOf gives, for every account at once', async () => {
    const db = server.db;
    const now = new Date();
    const DAY = 86_400_000;
    const at = (ms: number) => new Date(now.getTime() + ms);
    const made: Record<string, string> = {};
    for (const name of ['none', 'trial', 'trial-and-pro', 'longest', 'revoked', 'expired', 'future', 'paid', 'tester', 'paid-and-given', 'newest', 'offered']) {
      made[name] = (await server.signUp(`${name}@example.com`)).user.id;
    }
    const add = (name: string, plan: Exclude<PlanId, 'free'>, source: 'trial' | 'grant' | 'offer' | 'play', from: number, until: number | null) =>
      addSubscription(db, { userId: made[name], plan, source, startsAt: at(from), endsAt: until === null ? null : at(until) });
    await add('trial', 'starter', 'trial', -DAY, 6 * DAY);
    // Free days from an offer (src/offers), over the account's trial.
    await add('offered', 'starter', 'trial', -DAY, 6 * DAY);
    await add('offered', 'plus', 'offer', -60_000, 7 * DAY);
    // The highest plan wins, though it ends first.
    await add('trial-and-pro', 'starter', 'trial', -DAY, 6 * DAY);
    await add('trial-and-pro', 'pro', 'grant', -DAY, 3 * DAY);
    const revoked = await add('revoked', 'pro', 'grant', -DAY, null);
    await endSubscription(db, revoked.id, at(-60_000));
    await add('revoked', 'starter', 'trial', -DAY, 6 * DAY);
    await add('expired', 'pro', 'grant', -10 * DAY, -DAY);
    await add('future', 'pro', 'grant', DAY, 30 * DAY);
    const paid = await add('paid', 'plus', 'play', -DAY, 29 * DAY);
    const tested = await add('tester', 'plus', 'play', -DAY, 29 * DAY);
    const below = await add('paid-and-given', 'starter', 'play', -DAY, 29 * DAY);
    await add('paid-and-given', 'pro_max', 'grant', -DAY, 10 * DAY);
    const bought = (name: string, productId: string, subscriptionId: string, testPurchase: boolean) => ({
      purchaseToken: `token-${name}`,
      userId: made[name],
      productId,
      basePlanId: 'monthly',
      state: 'active',
      autoRenewing: true,
      subscriptionId,
      checkedAt: now.toISOString(),
      testPurchase,
    });
    await db.insert(playPurchases).values([bought('paid', 'plus', paid.id, false), bought('tester', 'plus', tested.id, true), bought('paid-and-given', 'starter', below.id, false)]);
    // Of two Plus subscriptions, the one that runs longest (until it is ended), though made first, on version 1.
    await add('longest', 'plus', 'grant', -DAY, null);
    await publishPlanVersion(db, 'plus', { ...LAUNCH_PLANS.plus, dailyCredits: 20 }, { by: 'test' });
    await add('longest', 'plus', 'grant', -DAY, 5 * DAY);
    // Two the same but for when they were made: the newer, on version 2.
    await add('newest', 'pro', 'grant', -2 * DAY, 10 * DAY);
    await publishPlanVersion(db, 'pro', { ...LAUNCH_PLANS.pro, dailyCredits: 120 }, { by: 'test' });
    await add('newest', 'pro', 'grant', -DAY, 10 * DAY);

    // Free's next version: accounts with no subscription are on it at once.
    await publishPlanVersion(db, 'free', { ...LAUNCH_PLANS.free, dailyCredits: 4 }, { by: 'test' });

    const { rows, total } = await accountList(db, { limit: 100 }, now);
    expect(total).toBe(13);
    for (const row of rows) {
      const mine = await planOf(db, row.id, now);
      const kind = mine.source === 'play' && mine.subscriptionId === tested.id ? 'test' : mine.source;
      expect({ email: row.email, plan: row.plan, version: row.planVersion, kind: row.kind, endsAt: row.endsAt, credits: row.dailyCredits }).toEqual({
        email: row.email,
        plan: mine.plan.id,
        version: mine.plan.version,
        kind,
        endsAt: mine.endsAt,
        credits: mine.plan.dailyCredits,
      });
    }
    const plans = Object.fromEntries(rows.map((r) => [r.email.split('@')[0], `${r.plan} v${r.planVersion} ${r.kind}`]));
    expect(plans).toEqual({
      boss: 'free v2 free',
      none: 'free v2 free',
      trial: 'starter v1 trial',
      'trial-and-pro': 'pro v1 grant',
      longest: 'plus v1 grant',
      revoked: 'starter v1 trial',
      expired: 'free v2 free',
      future: 'free v2 free',
      paid: 'plus v1 play',
      tester: 'plus v1 test',
      'paid-and-given': 'pro_max v1 grant',
      newest: 'pro v2 grant',
      offered: 'plus v1 offer',
    });
    // The overview's plan counts follow the same rule.
    const uses = await useByPlan(db, server.env.ai.prices, now);
    expect(Object.fromEntries(uses.map((p) => [p.plan, p.accounts]))).toEqual({ free: 4, starter: 2, plus: 4, pro: 2, pro_max: 1 });
    expect(uses.find((p) => p.plan === 'plus')?.kinds).toMatchObject({ grant: 1, offer: 1, play: 1, test: 1 });
  });

  it('puts an account on the India day it joined', async () => {
    const now = new Date();
    const { today } = windows(now);
    const midnight = indiaMidnight(addDays(today, -3)).getTime();
    for (const [name, ms] of [['before-midnight', midnight - 60_000], ['after-midnight', midnight + 60_000]] as const) {
      const { user: made } = await server.signUp(`${name}@example.com`);
      await server.db.update(user).set({ createdAt: new Date(ms) }).where(eq(user.id, made.id));
    }
    const days = await activityByDay(server.db, now);
    expect(days.find((d) => d.day === addDays(today, -4))?.signUps).toBe(1);
    expect(days.find((d) => d.day === addDays(today, -3))?.signUps).toBe(1);
    const joined = (await accountList(server.db, { q: 'midnight' }, now)).rows.map((r) => r.joinedAt).sort();
    expect(joined).toEqual([new Date(midnight - 60_000).toISOString(), new Date(midnight + 60_000).toISOString()]);
  });

  it('pages the list of accounts, 50 a page, keeping the filters in the links', async () => {
    const now = Date.now();
    await server.db.insert(user).values(
      Array.from({ length: 50 }, (_, i) => ({
        id: `bulk-${i}`,
        name: `Bulk ${i}`,
        email: `bulk${i}@example.com`,
        emailVerified: false,
        createdAt: new Date(now - 60 * 86_400_000 + i * 1000),
        updatedAt: new Date(now),
      })),
    );
    const first = await (await admin.get('/admin/users')).text();
    expect(first).toContain('1–50 of 65 accounts');
    expect(first).toContain('<a href="/admin/users?page=2">Next</a>');
    expect(first).not.toContain('>Previous<');
    const second = await (await admin.get('/admin/users?page=2')).text();
    expect(second).toContain('51–65 of 65 accounts');
    expect(second).toContain('<a href="/admin/users">Previous</a>');
    expect(second).not.toContain('>Next<');
    const filtered = await (await admin.get('/admin/users?q=example&sort=ai')).text();
    expect(filtered).toContain('<a href="/admin/users?q=example&#38;sort=ai&#38;page=2">Next</a>');
    const past = await (await admin.get('/admin/users?page=9')).text();
    expect(past).toContain('Nothing on page 9.');
    expect(past).toContain('<a href="/admin/users">First page</a>');
    // Nobody here used AI: the chart says so instead of drawing nothing.
    expect(await (await admin.get('/admin')).text()).toContain('No AI use in the last 30 days.');
  });

  it("gives the same days and times whatever the database's own time zone", async () => {
    // Better Auth keeps its times without a time zone, in UTC: read as the database's local time, they would move.
    const now = new Date();
    const midnight = indiaMidnight(windows(now).from7).getTime();
    for (const [name, ms] of [['week-before', midnight - 60_000], ['week-after', midnight + 60_000]] as const) {
      const { user: made } = await server.signUp(`${name}@example.com`);
      await server.db.update(user).set({ createdAt: new Date(ms) }).where(eq(user.id, made.id));
    }
    const look = async () => ({
      activity: await activity(server.db, now),
      days: await activityByDay(server.db, now),
      rows: (await accountList(server.db, { q: 'week-' }, now)).rows.map((r) => [r.email, r.joinedAt, r.seenAt]),
    });
    const inUtc = await look();
    expect(inUtc.rows.map((r) => r[1])).toEqual([new Date(midnight + 60_000).toISOString(), new Date(midnight - 60_000).toISOString()]);
    await server.db.execute(sql`set time zone 'Asia/Kolkata'`);
    try {
      expect(await look()).toEqual(inUtc);
    } finally {
      await server.db.execute(sql`set time zone 'UTC'`);
    }
  });
});

describe('the admin charts', () => {
  it('puts round numbers on the axis', () => {
    expect(ticks(0)).toEqual([0, 1]);
    expect(ticks(1)).toEqual([0, 1]);
    expect(ticks(3)).toEqual([0, 1, 2, 3]);
    expect(ticks(7)).toEqual([0, 2, 4, 6, 8]);
    expect(ticks(10)).toEqual([0, 5, 10]);
    expect(ticks(130)).toEqual([0, 50, 100, 150]);
    expect(ticks(12_000)).toEqual([0, 5_000, 10_000, 15_000]);
  });
});

describe('users added to a plan, on the admin pages', () => {
  // src/members: a main account on Pro added Alex, who has no email and uses the main account's plan.
  let server: Server;
  let admin: ReturnType<typeof browser>;
  let main: { id: string; cookie: string };
  let alex: string;
  beforeAll(async () => {
    server = await createTestServer({ ADMIN_EMAILS: 'boss@example.com' });
    admin = browser(server, (await signUpVerified(server, 'boss@example.com')).cookie);
    main = await signUpVerified(server, 'family@example.com');
    await addSubscription(server.db, { userId: main.id, plan: 'pro', source: 'grant', startsAt: new Date(Date.now() - 60_000), endsAt: null });
    const added = await server.request('/api/members', { method: 'POST', headers: { Cookie: main.cookie }, body: JSON.stringify({ name: 'Alex' }) });
    alex = ((await added.json()) as { added: string }).added;
  });
  afterAll(() => server.close());

  it('show who added a user, and the users a main account added', async () => {
    const page = await (await admin.get(`/admin/users/${alex}`)).text();
    expect(page).toContain(`Added by <a href="/admin/users/${main.id}">family@example.com</a>`);
    expect(page).not.toContain(`action="/admin/users/${alex}/grant"`);
    expect(section(page, 'Give a plan')).toContain(`Give a plan to <a href="/admin/users/${main.id}">family@example.com</a> instead.`);
    const mainPage = await (await admin.get(`/admin/users/${main.id}`)).text();
    expect(mainPage).toContain(`Users added to this plan: <a href="/admin/users/${alex}">Alex</a>.`);
    expect(mainPage).toContain(`action="/admin/users/${main.id}/grant"`);
  });

  it("won't give an added user a plan: it has the main account's", async () => {
    const res = await admin.post(`/admin/users/${alex}/grant`, { token: await admin.token(), plan: 'pro_max', days: '30', note: 'x' });
    expect(res.status).toBe(409);
    expect(await res.text()).toContain('give the plan to that account');
    expect(await server.db.select().from(subscriptions).where(eq(subscriptions.userId, alex))).toHaveLength(0);
  });

  it("count main accounts only, each with its users' use", async () => {
    await server.db.insert(files).values({ key: `u/${alex}/a`, userId: alex, size: 2 * MB, mimeType: 'image/png', uploadedAt: new Date().toISOString() });
    // What Alex's AI requests cost us is the main account's, as Alex's AI credits are.
    await server.db.insert(aiRequests).values({ userId: alex, action: 'make_note', model: 'm', status: 'ok', cost: 0.004 });
    // Alex uses the app on the main account's device: a session of Alex's own.
    const switched = await server.request('/api/auth/members/switch', { method: 'POST', headers: { Cookie: main.cookie }, body: JSON.stringify({ userId: alex }) });
    expect(switched.status).toBe(200);
    expect(await server.db.select().from(session).where(eq(session.userId, alex))).toHaveLength(1);

    const now = new Date();
    expect(await activity(server.db, now)).toMatchObject({ accounts: 2, new7: 2, active7: 2, active30: 2 });
    expect((await activityByDay(server.db, now)).at(-1)!.signUps).toBe(2);
    const list = await accountList(server.db, {}, now);
    expect(list.total).toBe(2);
    expect(list.rows.map((r) => r.email).sort()).toEqual(['boss@example.com', 'family@example.com']);
    expect(list.rows.find((r) => r.id === main.id)).toMatchObject({ plan: 'pro', storedBytes: 2 * MB });
    expect((await accountList(server.db, { q: 'alex' }, now)).total).toBe(0);
    const pro = (await useByPlan(server.db, server.env.ai.prices, now)).find((p) => p.plan === 'pro')!;
    expect(pro).toMatchObject({ accounts: 1, active7: 1, storedBytes: 2 * MB, costMicroUsd30: 4_000 });
  });
});
