import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { indiaDayStart, offerFrom, type FormFields } from '../src/admin/forms.ts';
import type { PlayClient, PlayPurchase } from '../src/billing/google.ts';
import { recordPlayPurchase } from '../src/billing/play.ts';
import { playAccountId } from '../src/billing/products.ts';
import { offerClaims, offers, playPurchases, subscriptions, user } from '../src/db/schema.ts';
import { lastDayText } from '../src/offers/page.ts';
import { notShown, offerCode, shareSlot, type AccountFacts, type Offer } from '../src/offers/rules.ts';
import { createOffer, endOffer, offersFor, type NewOffer } from '../src/offers/service.ts';
import type { PlanId } from '../src/plans/catalog.ts';
import { addSubscription, planOf } from '../src/plans/service.ts';
import { createTestServer } from './helpers.ts';

// Offers (src/offers): a plan free for some days, or a Google Play offer that sells a plan for less, for the main
// accounts each is for: accounts that never bought a plan, those with its code, a share of accounts, between two
// dates, while places are left. Google is a fake here: nothing is bought.

type Server = Awaited<ReturnType<typeof createTestServer>>;
type Json = Record<string, any>;

const DAY = 86_400_000;
const IST_DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });

/** A new offer: 7 days of Plus for every account, from a minute ago until it is ended, unless `change` says otherwise. */
const newOffer = (change: Partial<NewOffer> = {}): NewOffer => ({
  title: 'Plus week',
  details: null,
  plan: 'plus',
  gives: 'days',
  days: 7,
  playBasePlan: null,
  playOfferId: null,
  newBuyersOnly: false,
  code: null,
  places: null,
  sharePercent: 100,
  startsAt: new Date(Date.now() - 60_000),
  endsAt: null,
  note: 'A test',
  ...change,
});

/** The Cookie header after a response: the cookies it sets replace those of the same name, as a browser keeps them. */
function keep(jar: string, res: Response): string {
  const cookies = new Map(jar.split('; ').filter(Boolean).map((c) => [c.slice(0, c.indexOf('=')), c] as const));
  for (const set of res.headers.getSetCookie()) {
    const pair = set.split(';')[0];
    const name = pair.slice(0, pair.indexOf('='));
    if (/max-age=0\b/i.test(set) || pair.endsWith('=')) cookies.delete(name);
    else cookies.set(name, pair);
  }
  return [...cookies.values()].join('; ');
}

/** The app's side of a test server: its requests, accounts and offers. */
function app(server: () => Server) {
  async function call(path: string, { method = 'GET', cookie = '', body }: { method?: string; cookie?: string; body?: unknown } = {}) {
    const res = await server().request(path, { method, headers: cookie ? { Cookie: cookie } : {}, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => null)) as Json | null };
  }
  let made = 0;
  /** A new account, signed in; on `plan` from a minute ago for `days` days (null: until ended), when given. */
  async function account(plan?: { plan: PlanId; source: 'trial' | 'grant'; days: number | null }) {
    const { cookie, user: u } = await server().signUp(`offers-${++made}-${Math.random().toString(36).slice(2, 8)}@example.com`);
    if (plan && plan.plan !== 'free') {
      const startsAt = new Date(Date.now() - 60_000);
      await addSubscription(server().db, { userId: u.id, plan: plan.plan, source: plan.source, startsAt, endsAt: plan.days === null ? null : new Date(startsAt.getTime() + plan.days * DAY) });
    }
    return { id: u.id, cookie };
  }
  type Account = { cookie: string };
  const make = (change?: Partial<NewOffer>) => createOffer(server().db, newOffer(change), { by: 'boss@example.com' });
  const list = async (who: Account) => (await call('/api/offers', { cookie: who.cookie })).json!.offers as Json[];
  const seen = async (who: Account) => (await list(who)).map((o) => o.title);
  const take = (who: Account, id: string) => call(`/api/offers/${id}/take`, { method: 'POST', cookie: who.cookie });
  const unlock = (who: Account, code: string) => call('/api/offers/unlock', { method: 'POST', cookie: who.cookie, body: { code } });
  const offerRow = async (id: string) => (await server().db.select().from(offers).where(eq(offers.id, id)))[0];
  return { call, account, make, list, seen, take, unlock, offerRow };
}

describe('who sees an offer (src/offers/rules.ts)', () => {
  const NOW = new Date('2026-12-17T06:00:00.000Z');
  const row = (change: Partial<Offer> = {}): Offer => ({
    id: 'offer-1',
    title: 'Plus week',
    details: null,
    plan: 'plus',
    gives: 'days',
    days: 7,
    playBasePlan: null,
    playOfferId: null,
    newBuyersOnly: false,
    code: null,
    places: null,
    taken: 0,
    sharePercent: 100,
    startsAt: '2026-12-01T00:00:00.000Z',
    endsAt: null,
    endedAt: null,
    createdBy: 'boss@example.com',
    note: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    ...change,
  });
  const nothing: AccountFacts = { claim: null, boughtBefore: false, running: [] };
  const why = (offer: Offer, facts: Partial<AccountFacts> = {}, { selling = false, unlocking = false } = {}) =>
    notShown(offer, 'user-1', { ...nothing, ...facts }, { now: NOW, selling, unlocking });
  const later = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

  it('shows an offer from its start until its end, while places are left', () => {
    expect(why(row())).toBeNull();
    expect(why(row({ startsAt: NOW.toISOString() }))).toBeNull();
    expect(why(row({ startsAt: later(1) }))).toBe('not_started');
    expect(why(row({ endsAt: later(1) }))).toBeNull();
    expect(why(row({ endsAt: NOW.toISOString() }))).toBe('ended');
    expect(why(row({ endedAt: later(-1) }))).toBe('ended');
    expect(why(row({ places: 3, taken: 2 }))).toBeNull();
    expect(why(row({ places: 3, taken: 3 }))).toBe('full');
    // Taken by this account: that, rather than full.
    expect(why(row({ places: 3, taken: 3 }), { claim: { unlockedAt: null, takenAt: later(-DAY) } })).toBe('taken');
  });

  it('shows an offer with a code once the account opened its link or typed it', () => {
    expect(why(row({ code: 'DIWALI' }))).toBe('locked');
    expect(why(row({ code: 'DIWALI' }), {}, { unlocking: true })).toBeNull();
    expect(why(row({ code: 'DIWALI' }), { claim: { unlockedAt: later(-DAY), takenAt: null } })).toBeNull();
  });

  it('shows an offer for a share of accounts to the accounts in that share', () => {
    const slot = shareSlot('offer-1', 'user-1');
    expect(why(row({ sharePercent: slot }))).toBe('not_in_share');
    if (slot < 99) expect(why(row({ sharePercent: slot + 1 }))).toBeNull();
  });

  it('puts the same account in the same place for an offer, and about the share asked for in it', () => {
    expect(shareSlot('offer-1', 'user-1')).toBe(shareSlot('offer-1', 'user-1'));
    const users = Array.from({ length: 4000 }, (_, i) => `user-${i}`);
    const inFifth = users.filter((u) => shareSlot('offer-1', u) < 20).length / users.length;
    expect(inFifth).toBeGreaterThan(0.17);
    expect(inFifth).toBeLessThan(0.23);
    // Another offer to a fifth of accounts goes to other accounts, not the same ones.
    const both = users.filter((u) => shareSlot('offer-1', u) < 20 && shareSlot('offer-2', u) < 20).length / users.length;
    expect(both).toBeLessThan(0.07);
    expect(users.every((u) => shareSlot('offer-3', u) >= 0 && shareSlot('offer-3', u) < 100)).toBe(true);
  });

  it('keeps an offer for a first purchase from accounts that bought a plan', () => {
    expect(why(row({ newBuyersOnly: true }), { boughtBefore: true })).toBe('bought_before');
    expect(why(row({ newBuyersOnly: true }))).toBeNull();
    expect(why(row(), { boughtBefore: true })).toBeNull();
  });

  it("doesn't show free days to an account that has the plan or a better one for as long", () => {
    const running = (plan: PlanId, source: string, endsAt: string | null) => ({ running: [{ plan, source, endsAt }] });
    expect(why(row(), running('pro', 'grant', null))).toBe('has_it');
    expect(why(row(), running('plus', 'grant', later(7 * DAY)))).toBe('has_it');
    expect(why(row(), running('plus', 'grant', later(3 * DAY)))).toBeNull();
    expect(why(row(), running('starter', 'trial', null))).toBeNull();
    expect(why(row(), running('pro', 'play', later(30 * DAY)))).toBe('has_it');
  });

  it('shows a Google Play offer only while plans can be bought, and not to an account that pays for as much', () => {
    const play = row({ gives: 'play', days: null, playBasePlan: 'yearly', playOfferId: 'half-year' });
    expect(why(play)).toBe('billing_off');
    expect(why(play, {}, { selling: true })).toBeNull();
    const running = (plan: PlanId, source: string) => ({ running: [{ plan, source, endsAt: later(30 * DAY) }] });
    expect(why(play, running('pro', 'play'), { selling: true })).toBe('has_it');
    expect(why(play, running('starter', 'play'), { selling: true })).toBeNull();
    // Given or on a trial, they may still want to buy it.
    expect(why(play, running('pro_max', 'grant'), { selling: true })).toBeNull();
  });

  it('reads codes as people type them', () => {
    expect(offerCode(' diwali ')).toBe('DIWALI');
    expect(offerCode('Exam-2027')).toBe('EXAM-2027');
    expect(offerCode('A'.repeat(32))).toBe('A'.repeat(32));
    for (const bad of ['', 'ab', '-abc', 'a b c', 'diwali!', 'A'.repeat(33), 'दिवाली']) expect(offerCode(bad)).toBeNull();
  });
});

describe('the new offer form (src/admin/forms.ts)', () => {
  const NOW = new Date('2026-12-17T06:00:00.000Z');
  const form = (change: Record<string, string> = {}): FormFields => ({ title: 'Diwali', plan: 'plus', gives: 'days', days: '30', note: 'Festival', ...change });
  const error = (change: Record<string, string>) => {
    const checked = offerFrom(form(change), NOW);
    return checked.ok ? null : checked.error;
  };

  it('makes an offer of free days for every account, from now until it is ended', () => {
    expect(offerFrom(form(), NOW)).toEqual({
      ok: true,
      value: {
        title: 'Diwali',
        details: null,
        plan: 'plus',
        gives: 'days',
        days: 30,
        playBasePlan: null,
        playOfferId: null,
        newBuyersOnly: false,
        code: null,
        places: null,
        sharePercent: 100,
        startsAt: NOW,
        endsAt: null,
        note: 'Festival',
      },
    });
  });

  it('reads who sees it, how many places, and its days in India time', () => {
    const checked = offerFrom(
      form({ code: 'diwali', places: '1,000', newBuyersOnly: 'on', startsOn: '2026-12-20', endsOn: '2026-12-31', details: 'A month of Plus' }),
      NOW,
    );
    expect(checked).toMatchObject({
      ok: true,
      value: {
        code: 'DIWALI',
        places: 1000,
        newBuyersOnly: true,
        details: 'A month of Plus',
        startsAt: new Date('2026-12-20T00:00:00+05:30'),
        // To the end of its last day.
        endsAt: new Date('2027-01-01T00:00:00+05:30'),
      },
    });
    expect(offerFrom(form({ sharePercent: '20%' }), NOW)).toMatchObject({ ok: true, value: { sharePercent: 20 } });
    // A start on a day gone by is now.
    expect(offerFrom(form({ startsOn: '2026-12-01' }), NOW)).toMatchObject({ ok: true, value: { startsAt: NOW } });
    // Ends today: until India's midnight.
    expect(offerFrom(form({ endsOn: '2026-12-17' }), NOW)).toMatchObject({ ok: true, value: { endsAt: new Date('2026-12-18T00:00:00+05:30') } });
  });

  it('makes a Google Play offer from its base plan and id', () => {
    expect(offerFrom(form({ gives: 'play', days: '', playBasePlan: 'yearly', playOfferId: 'half-year' }), NOW)).toMatchObject({
      ok: true,
      value: { gives: 'play', days: null, playBasePlan: 'yearly', playOfferId: 'half-year' },
    });
    expect(error({ gives: 'play', playBasePlan: 'weekly', playOfferId: 'half-year' })).toBe('Pick the base plan the Google Play offer is on: monthly or yearly.');
    expect(error({ gives: 'play', playBasePlan: 'monthly', playOfferId: 'Half Year' })).toMatch(/^Type the Google Play offer id exactly as in the Play Console/);
    expect(error({ gives: 'play', playBasePlan: 'monthly', playOfferId: '' })).toMatch(/^Type the Google Play offer id/);
  });

  it('says what is wrong', () => {
    expect(error({ title: '' })).toBe('Give the offer a name of 1 to 60 characters: students see it.');
    expect(error({ title: 'x'.repeat(61) })).toBe('Give the offer a name of 1 to 60 characters: students see it.');
    expect(error({ details: 'x'.repeat(201) })).toBe('Keep the line about it to 200 characters.');
    expect(error({ plan: 'free' })).toBe('Pick the plan it is for: Starter, Plus, Pro or Pro Max.');
    expect(error({ gives: 'money' })).toBe('Pick what the offer gives: days of the plan free, or a Google Play offer.');
    for (const days of ['', '0', '367', 'seven']) expect(error({ days })).toBe('Days free must be a whole number from 1 to 366.');
    expect(error({ code: 'd!' })).toBe('A code is 3 to 32 letters, digits and hyphens, starting with a letter or digit (DIWALI, EXAM-2027).');
    expect(error({ places: '0' })).toBe('Places must be a whole number from 1 to 10,00,000, or blank for no limit.');
    for (const share of ['0', '101', 'half']) expect(error({ sharePercent: share })).toBe('The share of accounts must be a whole number from 1 to 100, or blank for every account.');
    expect(error({ code: 'DIWALI', sharePercent: '20' })).toBe('An offer with a code is for whoever has the code: leave the share of accounts at 100.');
    expect(error({ startsOn: '20/12/2026' })).toBe('The start must be a day, or blank for now.');
    expect(error({ endsOn: '2026-02-30' })).toBe('The end must be a day, or blank for until it is ended.');
    expect(error({ endsOn: '2026-12-16' })).toBe('That end day has gone by.');
    expect(error({ startsOn: '2026-12-20', endsOn: '2026-12-19' })).toBe('The offer must end on or after the day it starts.');
    expect(error({ note: '' })).toBe('Write a note: why this is being done. It is kept with the change.');
  });

  it('reads a day as the moment it starts in India, and only a day that exists', () => {
    expect(indiaDayStart('2026-12-20')).toEqual(new Date('2026-12-19T18:30:00.000Z'));
    expect(indiaDayStart('')).toBeNull();
    for (const bad of ['2026-02-29', '2026-13-01', '2026-1-1', 'tomorrow']) expect(indiaDayStart(bad)).toBeUndefined();
    expect(indiaDayStart('2028-02-29')).toEqual(new Date('2028-02-28T18:30:00.000Z'));
  });
});

describe('offers in the app', () => {
  let server: Server;
  const { call, account, make, list, seen, take, unlock, offerRow } = app(() => server);
  beforeAll(async () => {
    server = await createTestServer();
  });
  afterAll(() => server.close());
  beforeEach(async () => {
    await server.db.delete(offerClaims);
    await server.db.delete(offers);
  });

  it('shows an offer of free days, gives its plan for those days once, and takes a place', async () => {
    const offer = await make({ title: 'Plus week', details: 'For exam season.' });
    const me = await account();
    expect(await call('/api/offers', { cookie: me.cookie })).toEqual({
      status: 200,
      json: { offers: [{ id: offer.id, title: 'Plus week', details: 'For exam season.', plan: { id: 'plus', name: 'Plus' }, gives: 'days', days: 7, endsAt: null, placesLeft: null }] },
    });
    const before = Date.now();
    const taken = await take(me, offer.id);
    expect(taken).toMatchObject({ status: 200, json: { plan: { id: 'plus' }, source: 'offer', sharedBy: null } });
    expect(Date.parse(taken.json!.endsAt)).toBeGreaterThanOrEqual(before + 7 * DAY);
    expect(Date.parse(taken.json!.endsAt)).toBeLessThanOrEqual(Date.now() + 7 * DAY);
    expect(await seen(me)).toEqual([]);
    expect(await take(me, offer.id)).toMatchObject({ status: 409, json: { code: 'taken', error: "You've already taken this offer." } });

    expect((await offerRow(offer.id)).taken).toBe(1);
    const [given] = await server.db.select().from(subscriptions).where(and(eq(subscriptions.userId, me.id), eq(subscriptions.source, 'offer')));
    const [claim] = await server.db.select().from(offerClaims).where(eq(offerClaims.userId, me.id));
    expect(claim).toMatchObject({ offerId: offer.id, subscriptionId: given.id, unlockedAt: null, purchaseToken: null });
    expect(Date.parse(claim.takenAt!)).toBeGreaterThanOrEqual(before);
    // An offer the account can't see says nothing about it.
    expect(await take(me, 'no-such-offer')).toMatchObject({ status: 404, json: { code: 'no_such_offer' } });
    expect((await call('/api/offers')).status).toBe(401);
  });

  it('closes when its places are taken, and never gives more than there are', async () => {
    const offer = await make({ places: 2 });
    const people = [await account(), await account(), await account(), await account()];
    expect((await list(people[0]))[0].placesLeft).toBe(2);
    expect((await take(people[0], offer.id)).status).toBe(200);
    expect((await list(people[1]))[0].placesLeft).toBe(1);
    // Three at once for the last place.
    const results = await Promise.all(people.slice(1).map((p) => take(p, offer.id)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 410, 410]);
    expect(results.filter((r) => r.status === 410).map((r) => r.json!.error)).toEqual(Array(2).fill('All the places on this offer have been taken.'));
    expect((await offerRow(offer.id)).taken).toBe(2);
    const given = await server.db.select().from(subscriptions).where(and(inArray(subscriptions.userId, people.map((p) => p.id)), eq(subscriptions.source, 'offer')));
    expect(given).toHaveLength(2);
    for (const p of people) expect(await seen(p)).toEqual([]);
  });

  it('shows an offer from its start until its end, the soonest to end first, and not once it was ended', async () => {
    const me = await account();
    const later = await make({ title: 'Later', startsAt: new Date(Date.now() + DAY) });
    const over = await make({ title: 'Over', startsAt: new Date(Date.now() - 2 * DAY), endsAt: new Date(Date.now() - DAY) });
    const ended = await make({ title: 'Ended' });
    await make({ title: 'Always' });
    const soon = await make({ title: 'Soon', endsAt: new Date(Date.now() + 3 * DAY) });
    expect(await endOffer(server.db, ended.id)).toMatchObject({ id: ended.id });
    expect(await endOffer(server.db, ended.id)).toBeNull();
    expect(await endOffer(server.db, over.id)).toBeNull();
    expect(await seen(me)).toEqual(['Soon', 'Always']);
    expect((await list(me))[0].endsAt).toBe(soon.endsAt && new Date(soon.endsAt).toISOString());

    expect(await take(me, later.id)).toMatchObject({ status: 409, json: { code: 'not_started', error: `This offer starts on ${IST_DAY.format(new Date(later.startsAt))}. Come back then.` } });
    expect(await take(me, over.id)).toMatchObject({ status: 410, json: { code: 'ended', error: 'This offer has ended.' } });
    expect(await take(me, ended.id)).toMatchObject({ status: 410, json: { code: 'ended' } });

    const titlesAt = async (at: number) => (await offersFor(server.db, me.id, { now: new Date(at), selling: false })).map((o) => o.title);
    expect(await titlesAt(Date.parse(later.startsAt))).toContain('Later');
    expect(await titlesAt(Date.parse(later.startsAt) - 1)).not.toContain('Later');
    expect(await titlesAt(Date.parse(soon.endsAt!) - 1)).toContain('Soon');
    expect(await titlesAt(Date.parse(soon.endsAt!))).not.toContain('Soon');
  });

  it('shows an offer with a code only to accounts that opened its link or typed it', async () => {
    const offer = await make({ title: 'Diwali', code: 'DIWALI' });
    const me = await account();
    expect(await seen(me)).toEqual([]);
    expect(await take(me, offer.id)).toMatchObject({ status: 404, json: { code: 'no_such_offer', error: "This offer isn't available to you." } });
    for (const code of ['NOPE', 'x', '']) {
      expect(await unlock(me, code)).toMatchObject({ status: 404, json: { code: 'no_such_code', error: 'No offer has this code. Check it and try again.' } });
    }
    expect((await call('/api/offers/unlock', { method: 'POST', cookie: me.cookie, body: {} })).status).toBe(400);

    const opened = await unlock(me, ' diwali ');
    expect(opened).toMatchObject({ status: 200, json: { offer: { id: offer.id, title: 'Diwali', gives: 'days', days: 7 } } });
    expect(await seen(me)).toEqual(['Diwali']);
    const [first] = await server.db.select().from(offerClaims).where(eq(offerClaims.userId, me.id));
    // Opening it again changes nothing.
    expect((await unlock(me, 'Diwali')).status).toBe(200);
    expect((await server.db.select().from(offerClaims).where(eq(offerClaims.userId, me.id)))[0].unlockedAt).toBe(first.unlockedAt);

    expect((await take(me, offer.id)).status).toBe(200);
    expect(await unlock(me, 'diwali')).toMatchObject({ status: 409, json: { code: 'taken' } });
    // Nobody else sees it until they open it too.
    expect(await seen(await account())).toEqual([]);
  });

  it('stops an account trying codes after 20 in an hour', async () => {
    const me = await account();
    for (let i = 0; i < 20; i++) expect((await unlock(me, `WRONG-${i}`)).status).toBe(404);
    expect(await unlock(me, 'WRONG-X')).toMatchObject({ status: 429, json: { error: 'Too many codes tried. Wait an hour, then try again.' } });
  });

  it('shows an offer for a share of accounts to the same accounts every time, and only them', async () => {
    const offer = await make({ title: 'Half', sharePercent: 50 });
    const people: Awaited<ReturnType<typeof account>>[] = [];
    // Until both kinds are there: almost always at once.
    while (people.length < 30 && !(people.some((p) => shareSlot(offer.id, p.id) < 50) && people.some((p) => shareSlot(offer.id, p.id) >= 50))) {
      people.push(await account());
    }
    for (const p of people) {
      const inShare = shareSlot(offer.id, p.id) < 50;
      expect(await seen(p)).toEqual(inShare ? ['Half'] : []);
      expect(await seen(p)).toEqual(inShare ? ['Half'] : []);
      if (!inShare) expect(await take(p, offer.id)).toMatchObject({ status: 404, json: { code: 'no_such_offer' } });
    }
  });

  it('keeps an offer for a first purchase from accounts that bought a plan before', async () => {
    const offer = await make({ title: 'First', newBuyersOnly: true });
    const buyer = await account();
    const fresh = await account();
    await server.db.insert(playPurchases).values({
      purchaseToken: `bought-${buyer.id}`,
      userId: buyer.id,
      productId: 'plus',
      basePlanId: 'monthly',
      state: 'expired',
      autoRenewing: false,
      checkedAt: new Date().toISOString(),
    });
    expect(await seen(buyer)).toEqual([]);
    expect(await take(buyer, offer.id)).toMatchObject({ status: 403, json: { code: 'bought_before', error: 'This offer is for accounts that have never bought a plan.' } });
    expect(await seen(fresh)).toEqual(['First']);
  });

  it("doesn't show free days that would give nothing, and gives the plan before back after them", async () => {
    const offer = await make({ title: 'Plus week' });
    const onPro = await account({ plan: 'pro', source: 'grant', days: null });
    const onTrial = await account({ plan: 'starter', source: 'trial', days: 10 });
    const plusSoon = await account({ plan: 'plus', source: 'grant', days: 3 });
    const plusLong = await account({ plan: 'plus', source: 'grant', days: 10 });
    expect(await seen(onPro)).toEqual([]);
    expect(await seen(onTrial)).toEqual(['Plus week']);
    expect(await seen(plusSoon)).toEqual(['Plus week']);
    expect(await seen(plusLong)).toEqual([]);
    expect(await take(onPro, offer.id)).toMatchObject({
      status: 409,
      json: { code: 'has_it', error: 'You already have this plan or a better one for at least as long as this offer gives.' },
    });
    expect(await take(onTrial, offer.id)).toMatchObject({ status: 200, json: { plan: { id: 'plus' }, source: 'offer' } });
    expect(await planOf(server.db, onTrial.id, new Date(Date.now() + 7 * DAY + 60_000))).toMatchObject({ plan: { id: 'starter' }, source: 'trial' });
  });

  it('lets only the main account take offers, for everyone on its plan', async () => {
    const main = await account({ plan: 'pro', source: 'grant', days: 30 });
    const offer = await make({ title: 'Pro Max week', plan: 'pro_max', code: 'MAXWEEK' });
    const added = await call('/api/members', { method: 'POST', cookie: main.cookie, body: { name: 'Alex' } });
    expect(added.status).toBe(201);
    const switched = await server.request('/api/auth/members/switch', { method: 'POST', headers: { Cookie: main.cookie }, body: JSON.stringify({ userId: added.json!.added }) });
    expect(switched.status).toBe(200);
    const alex = { cookie: keep(main.cookie, switched) };
    expect(await call('/api/offers', { cookie: alex.cookie })).toEqual({ status: 200, json: { offers: [] } });
    const onlyMain = { code: 'added_user', error: 'Only the main account can take offers: they are for its plan. Switch to it first.' };
    expect(await unlock(alex, 'MAXWEEK')).toMatchObject({ status: 403, json: onlyMain });
    expect(await take(alex, offer.id)).toMatchObject({ status: 403, json: onlyMain });

    expect((await unlock(main, 'maxweek')).status).toBe(200);
    expect((await take(main, offer.id)).status).toBe(200);
    expect(await call('/api/plans/mine', { cookie: alex.cookie })).toMatchObject({ status: 200, json: { plan: { id: 'pro_max' }, source: 'offer', sharedBy: { id: main.id } } });
  });

  it("opens an offer's link page, in the app on Android, and says when it can no longer be taken", async () => {
    const endsAt = new Date(Date.now() + 10 * DAY);
    const offer = await make({ title: 'Diwali <b>deal</b>', details: 'A week of Plus.', code: 'DIWALI', places: 100, newBuyersOnly: true, endsAt });
    const res = await server.request('/offer/diwali');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    const html = await res.text();
    expect(html).toContain('<h1>Diwali &#60;b&#62;deal&#60;/b&#62;</h1>');
    expect(html).toContain('<meta property="og:title" content="Diwali &#60;b&#62;deal&#60;/b&#62;">');
    expect(html).toContain('<p class="gives">7 days of Plus, free.</p><p>A week of Plus.</p>');
    expect(html).toContain(
      `<ul><li>For accounts that have never bought a plan.</li><li>Until ${lastDayText(endsAt.toISOString())}, India time.</li><li>100 places left.</li></ul>`,
    );
    expect(html).toContain('<a class="button" href="http://localhost:8081/offer/DIWALI">Open in StudyMeAI</a>');
    expect(html).toContain('type the code <code>DIWALI</code>');
    expect(html).not.toContain('<script');
    const android = await (await server.request('/offer/DIWALI', { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14)' } })).text();
    expect(android).toContain('href="intent://offer/DIWALI#Intent;scheme=studyme;S.browser_fallback_url=http%3A%2F%2Flocalhost%3A8081%2Foffer%2FDIWALI;end"');
    expect(android).toContain('href="studyme://offer/DIWALI"');

    expect((await server.request('/offer/NOPE')).status).toBe(404);
    const strange = await server.request('/offer/%3Cscript%3E');
    expect(strange.status).toBe(404);
    expect(await strange.text()).not.toContain('<script>');
    const later = await make({ title: 'Later', code: 'LATER', startsAt: new Date(Date.now() + DAY) });
    expect(await (await server.request('/offer/LATER')).text()).toContain(`<li>It starts on ${IST_DAY.format(new Date(later.startsAt))}.</li>`);

    await endOffer(server.db, offer.id);
    const ended = await server.request('/offer/DIWALI');
    expect(ended.status).toBe(410);
    expect(await ended.text()).toContain('<h1>This offer has ended</h1>');
    await make({ title: 'One place', code: 'ONE', places: 1 });
    const me = await account();
    expect((await unlock(me, 'ONE')).status).toBe(200);
    expect((await take(me, (await list(me))[0].id)).status).toBe(200);
    const full = await server.request('/offer/ONE');
    expect(full.status).toBe(410);
    expect(await full.text()).toContain('<h1>All the places have been taken</h1>');
  });
});

describe('Google Play offers', () => {
  const google = new Map<string, PlayPurchase>();
  const client: PlayClient = {
    getPurchase: async (token) => google.get(token) ?? null,
    acknowledge: async () => {},
    stopRenewal: async () => {},
  };
  let selling: Server;
  let off: Server;
  const sold = app(() => selling);
  const notSold = app(() => off);
  beforeAll(async () => {
    selling = await createTestServer({}, { play: { client, isFromGoogle: async () => false, packageName: 'com.example.studyme' } });
    off = await createTestServer();
  });
  afterAll(async () => {
    await selling.close();
    await off.close();
  });

  /** Google has a purchase of Plus, yearly, by `userId`, with the Play offer `offerId`. */
  const bought = (token: string, userId: string, offerId: string | null) =>
    google.set(token, {
      state: 'active',
      productId: 'plus',
      basePlanId: 'yearly',
      offerId,
      accountId: playAccountId(userId),
      expiresAt: new Date(Date.now() + 365 * DAY),
      autoRenewing: true,
      orderId: `GPA.${token}`,
      linkedPurchaseToken: null,
      changesLater: false,
      acknowledged: false,
      testPurchase: false,
      regionCode: 'IN',
      currency: 'INR',
    });

  it('shows one while plans can be bought, and a purchase made with it takes a place once', async () => {
    const offer = await sold.make({ title: 'Half price year', gives: 'play', days: null, playBasePlan: 'yearly', playOfferId: 'half-year', newBuyersOnly: true });
    const me = await sold.account();
    expect(await sold.list(me)).toEqual([
      {
        id: offer.id,
        title: 'Half price year',
        details: null,
        plan: { id: 'plus', name: 'Plus' },
        gives: 'play',
        play: { productId: 'plus', basePlanId: 'yearly', offerId: 'half-year' },
        endsAt: null,
        placesLeft: null,
      },
    ]);
    expect(await sold.take(me, offer.id)).toMatchObject({ status: 409, json: { code: 'buy_it', error: 'This offer is taken by buying the plan with it.' } });

    bought('half-1', me.id, 'half-year');
    expect(await recordPlayPurchase(selling.db, client, me.id, 'half-1')).toMatchObject({ ok: true });
    // Sent again (the app, then Google's notification): still one place.
    expect(await recordPlayPurchase(selling.db, client, me.id, 'half-1')).toMatchObject({ ok: true });
    expect((await sold.offerRow(offer.id)).taken).toBe(1);
    const claims = await selling.db.select().from(offerClaims).where(eq(offerClaims.userId, me.id));
    expect(claims).toEqual([expect.objectContaining({ offerId: offer.id, purchaseToken: 'half-1', subscriptionId: null })]);
    expect(claims[0].takenAt).not.toBeNull();
    expect(await sold.list(me)).toEqual([]);

    // A Google Play offer that isn't one of ours takes no place.
    const other = await sold.account();
    bought('other-1', other.id, 'someone-elses');
    expect(await recordPlayPurchase(selling.db, client, other.id, 'other-1')).toMatchObject({ ok: true });
    expect(await selling.db.select().from(offerClaims).where(eq(offerClaims.userId, other.id))).toEqual([]);
    expect((await sold.offerRow(offer.id)).taken).toBe(1);
  });

  it('counts a purchase on the offer the buyer opened by its code', async () => {
    const open = await sold.make({ title: 'Open', gives: 'play', days: null, playBasePlan: 'yearly', playOfferId: 'shared-offer' });
    const coded = await sold.make({ title: 'Coded', gives: 'play', days: null, playBasePlan: 'yearly', playOfferId: 'shared-offer', code: 'SHARED' });
    const me = await sold.account();
    expect((await sold.unlock(me, 'shared')).status).toBe(200);
    bought('shared-1', me.id, 'shared-offer');
    expect(await recordPlayPurchase(selling.db, client, me.id, 'shared-1')).toMatchObject({ ok: true });
    expect([(await sold.offerRow(coded.id)).taken, (await sold.offerRow(open.id)).taken]).toEqual([1, 0]);
  });

  it("shows none while plans can't be bought, and its code says why", async () => {
    await notSold.make({ title: 'Half', gives: 'play', days: null, playBasePlan: 'monthly', playOfferId: 'half', code: 'HALF' });
    const me = await notSold.account();
    expect(await notSold.list(me)).toEqual([]);
    expect(await notSold.unlock(me, 'half')).toMatchObject({ status: 409, json: { code: 'billing_off', error: "This offer is for buying a plan, which can't be done in the app yet." } });
  });
});

describe('offers on the admin pages', () => {
  let server: Server;
  let cookie = '';
  let token = '';
  const { account, unlock, take } = app(() => server);
  const get = async (path: string) => server.app.request(`http://localhost:4000${path}`, { headers: { Cookie: cookie } });
  const post = (path: string, fields: Record<string, string>) =>
    server.app.request(`http://localhost:4000${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://localhost:4000', Cookie: cookie },
      body: new URLSearchParams({ token, ...fields }).toString(),
    });
  /** The cells after the first, as text, of the table row whose first cell's text starts with `first`. */
  const cells = (html: string, first: string) => {
    const text = (cell: string) => cell.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const rows = [...html.matchAll(/<tr>(.*?)<\/tr>/gs)].map((m) => [...m[1].matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((c) => text(c[1])));
    const found = rows.find((r) => r[0]?.startsWith(first));
    if (!found) throw new Error(`No row for "${first}".`);
    return found.slice(1);
  };

  beforeAll(async () => {
    server = await createTestServer({ ADMIN_EMAILS: 'boss@example.com' });
    const made = await server.signUp('boss@example.com');
    await server.db.update(user).set({ emailVerified: true }).where(eq(user.id, made.user.id));
    cookie = made.cookie;
    token = /name="token" value="([^"]+)"/.exec(await (await get('/admin/offers')).text())?.[1] ?? '';
  });
  afterAll(() => server.close());

  it('makes an offer, lists it with its link and places, and ends it early', async () => {
    const empty = await (await get('/admin/offers')).text();
    expect(empty).toContain('<a href="/admin/offers" aria-current="page">');
    expect(empty).toContain('No offers yet.');
    expect(empty).toContain('Google Play billing is off (BILLING_PLAY)');

    const fields = { title: 'Diwali', details: 'A month of Plus', plan: 'plus', gives: 'days', days: '30', code: 'diwali', places: '100', note: 'Festival' };
    const refused = await post('/admin/offers', { ...fields, sharePercent: '20' });
    expect(refused.status).toBe(400);
    const again = await refused.text();
    expect(again).toContain('An offer with a code is for whoever has the code: leave the share of accounts at 100.');
    // What was typed stays.
    expect(again).toContain('name="title" value="Diwali"');

    const made = await post('/admin/offers', fields);
    expect(made.status).toBe(303);
    expect(made.headers.get('Location')).toBe('/admin/offers?done=made');
    const [offer] = await server.db.select().from(offers);
    expect(offer).toMatchObject({ title: 'Diwali', code: 'DIWALI', places: 100, days: 30, createdBy: 'boss@example.com', note: 'Festival' });
    const twice = await post('/admin/offers', { ...fields, title: 'Diwali again' });
    expect(twice.status).toBe(409);
    expect(await twice.text()).toContain('Another offer has the code DIWALI. A code is never used twice: pick another.');

    // Someone opens its link and takes it.
    const student = await account();
    expect((await unlock(student, 'DIWALI')).status).toBe(200);
    expect((await take(student, offer.id)).status).toBe(200);

    const page = await (await get('/admin/offers?done=made')).text();
    expect(page).toContain('The offer was made.');
    const today = IST_DAY.format(new Date(offer.startsAt));
    expect(cells(page, 'Diwali')).toEqual([
      '30 days of Plus, free.',
      'Code DIWALI: 1 account opened it',
      `From ${today} until ended`,
      '1 of 100',
      'Running',
      'End now',
    ]);
    expect(page).toContain('Link: <code>http://localhost:4000/offer/DIWALI</code>');
    const accountPage = await (await get(`/admin/users/${student.id}`)).text();
    expect(accountPage).toContain('From the offer “Diwali”');

    expect((await post(`/admin/offers/${offer.id}/end`, { note: '' })).status).toBe(400);
    const ended = await post(`/admin/offers/${offer.id}/end`, { note: 'Enough for now' });
    expect(ended.status).toBe(303);
    expect(ended.headers.get('Location')).toBe('/admin/offers?done=ended');
    expect(cells(await (await get('/admin/offers')).text(), 'Diwali').slice(4)).toEqual([expect.stringMatching(/^Ended early /), '']);
    expect((await post(`/admin/offers/${offer.id}/end`, { note: 'Again' })).status).toBe(409);
    // What it gave stays.
    expect(await planOf(server.db, student.id)).toMatchObject({ plan: { id: 'plus' }, source: 'offer' });

    const overview = await (await get('/admin')).text();
    expect(overview).toContain('Made the offer “Diwali” — “Festival”');
    expect(overview).toContain('Ended the offer “Diwali” early — “Enough for now”');
  });

  it('makes a Google Play offer, and says it is shown to nobody while billing is off', async () => {
    const made = await post('/admin/offers', {
      title: 'Half price year',
      plan: 'pro',
      gives: 'play',
      days: '7',
      playBasePlan: 'yearly',
      playOfferId: 'half-year',
      newBuyersOnly: 'on',
      sharePercent: '20',
      note: 'Trying a lower price',
    });
    expect(made.status).toBe(303);
    const page = await (await get('/admin/offers')).text();
    expect(cells(page, 'Half price year').slice(0, 4)).toEqual([
      'Pro for less: Google Play offer half-year on the yearly base plan',
      'Accounts that never bought a plan; 20% of accounts',
      expect.stringMatching(/^From .+ until ended$/),
      '0 taken, no limit',
    ]);
    const [row] = await server.db.select().from(offers).where(eq(offers.title, 'Half price year'));
    expect(row).toMatchObject({ gives: 'play', days: null, playBasePlan: 'yearly', playOfferId: 'half-year', newBuyersOnly: true, sharePercent: 20 });
  });
});
