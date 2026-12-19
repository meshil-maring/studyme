import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { planVersions, subscriptions } from '../src/db/schema.ts';
import { LAUNCH_PLANS, PLAN_IDS, termsProblem, type PlanId, type PlanTerms } from '../src/plans/catalog.ts';
import { openDatabase } from '../src/db/client.ts';
import { addSubscription, currentPlans, planOf, plansForReport, PlanTermsError, publishPlanVersion } from '../src/plans/service.ts';
import { createTestServer } from './helpers.ts';

// Plans (src/plans): the price list in the database, in the code and from GET /api/plans; which plan
// each user has; and new versions of a plan, which leave running subscriptions on the terms they have.

/**
 * The price list, typed out from the plan configuration rather than read from the code, so a change on
 * either side shows here. Prices in paise (₹1 = 100); annualPaise null = no yearly price;
 * mcpWritesPerDay null = unlimited; storage in MB (1 GB = 1,024 MB); maxUsers: the people a plan is for, the main
 * account included (src/members).
 */
const PRICE_LIST = [
  { id: 'free', name: 'Free', monthlyPaise: 0, annualPaise: null, dailyCredits: 3, mcpWritesPerDay: 10, storageMb: 100, rolloverCap: 0, ads: true, maxUsers: 1, features: [] },
  // ₹79 a month, ₹490 a year; themes, study music and background sounds from here up (0026)
  {
    id: 'starter',
    name: 'Starter',
    monthlyPaise: 7_900,
    annualPaise: 49_000,
    dailyCredits: 10,
    mcpWritesPerDay: 50,
    storageMb: 200,
    rolloverCap: 0,
    ads: false,
    maxUsers: 1,
    features: ['themes', 'study_music', 'background_sounds'],
  },
  // ₹159, ₹1,590
  {
    id: 'plus',
    name: 'Plus',
    monthlyPaise: 15_900,
    annualPaise: 159_000,
    dailyCredits: 15,
    mcpWritesPerDay: null,
    storageMb: 300,
    rolloverCap: 0,
    ads: false,
    maxUsers: 1,
    features: ['learning_paths', 'memories', 'advanced_reminders', 'themes', 'study_music', 'background_sounds'],
  },
  // ₹499, ₹4,990; 1 GB; 3 people
  {
    id: 'pro',
    name: 'Pro',
    monthlyPaise: 49_900,
    annualPaise: 499_000,
    dailyCredits: 100,
    mcpWritesPerDay: null,
    storageMb: 1_024,
    rolloverCap: 0,
    ads: false,
    maxUsers: 3,
    features: ['learning_paths', 'memories', 'advanced_reminders', 'advanced_ai', 'themes', 'study_music', 'background_sounds'],
  },
  // ₹1,999, ₹19,990; 10 GB; up to 5,000 credits carry over; 5 people
  {
    id: 'pro_max',
    name: 'Pro Max',
    monthlyPaise: 199_900,
    annualPaise: 1_999_000,
    dailyCredits: 500,
    mcpWritesPerDay: null,
    storageMb: 10_240,
    rolloverCap: 5_000,
    ads: false,
    maxUsers: 5,
    features: ['learning_paths', 'memories', 'advanced_reminders', 'advanced_ai', 'themes', 'study_music', 'background_sounds'],
  },
];

const DAY = 86_400_000;

type Server = Awaited<ReturnType<typeof createTestServer>>;
type VersionRow = typeof planVersions.$inferSelect;

/** A version row as a price-list entry. */
const asListed = (row: VersionRow) => ({
  id: row.plan,
  name: row.name,
  monthlyPaise: row.monthlyPaise,
  annualPaise: row.annualPaise,
  dailyCredits: row.dailyCredits,
  mcpWritesPerDay: row.mcpWritesPerDay,
  storageMb: row.storageMb,
  rolloverCap: row.rolloverCap,
  ads: row.ads,
  maxUsers: row.maxUsers,
  features: row.features,
});

let made = 0;
/** Signs up a new account: its id and session cookie. */
async function newUser(server: Server) {
  const { cookie, user } = await server.signUp(`plans-${++made}@example.com`);
  return { id: user.id, cookie };
}

describe('the price list', () => {
  let server: Server;
  beforeAll(async () => {
    server = await createTestServer();
  });
  afterAll(async () => {
    await server.close();
  });

  it('is in the database as version 1 of each plan, exactly', async () => {
    const rows = await server.db.select().from(planVersions).orderBy(planVersions.id);
    expect(rows.map((r) => [r.plan, r.version, r.createdBy])).toEqual(PLAN_IDS.map((id) => [id, 1, 'launch']));
    expect(rows.map(asListed)).toEqual(PRICE_LIST);
  });

  it('is the same in the code, in the same order', () => {
    expect([...PLAN_IDS]).toEqual(PRICE_LIST.map((p) => p.id));
    for (const { id, ...terms } of PRICE_LIST) expect(LAUNCH_PLANS[id as PlanId]).toEqual(terms);
  });

  it('passes the checks a new version must pass', () => {
    for (const id of PLAN_IDS) expect(termsProblem(id, LAUNCH_PLANS[id])).toBeNull();
  });

  it('is what GET /api/plans sends to anyone, signed in or not, cheapest first', async () => {
    const res = await server.request('/api/plans');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { currency: string; plans: ({ version: number } & Record<string, unknown>)[] };
    expect(body.currency).toBe('INR');
    expect(body.plans.map((p) => p.version)).toEqual([1, 1, 1, 1, 1]);
    expect(body.plans.map(({ version: _, ...plan }) => plan)).toEqual(PRICE_LIST);
  });

  it('is what the plan service gives', async () => {
    const plans = await currentPlans(server.db);
    expect(plans.map((p) => [p.id, p.rank, p.version])).toEqual(PLAN_IDS.map((id, rank) => [id, rank, 1]));
    expect(plans.map(({ rank: _r, version: _v, versionId: _i, ...terms }) => terms)).toEqual(PRICE_LIST);
  });

  it("is read for reports from the database, or, before plans are in it, from the launch plans", async () => {
    const report = await plansForReport(server.db);
    expect(report.fromDatabase).toBe(true);
    expect(report.plans.map((p) => [p.id, p.dailyCredits])).toEqual(PRICE_LIST.map((p) => [p.id, p.dailyCredits]));

    // A database from before migration 0013, like production until this deploys: no plan_versions table.
    const before = await openDatabase('memory://', { migrate: false });
    try {
      const launch = await plansForReport(before.db);
      expect(launch.fromDatabase).toBe(false);
      expect(launch.plans).toEqual(PRICE_LIST);
    } finally {
      await before.close();
    }
  });

  it('does not hide other database errors behind the launch plans', async () => {
    const closed = await openDatabase('memory://', { migrate: false });
    await closed.close();
    await expect(plansForReport(closed.db)).rejects.toThrow();
  });
});

describe('the plan a user has', () => {
  let server: Server;
  beforeAll(async () => {
    server = await createTestServer();
  });
  afterAll(async () => {
    await server.close();
  });

  it('is Free for a new account', async () => {
    const user = await newUser(server);
    const res = await server.request('/api/plans/mine', { headers: { Cookie: user.cookie } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { plan: Record<string, unknown>; source: string; endsAt: string | null };
    expect(body.source).toBe('free');
    expect(body.endsAt).toBeNull();
    expect(body.plan).toEqual({ ...PRICE_LIST[0], version: 1 });
  });

  it('needs a signed-in user to look up', async () => {
    const res = await server.request('/api/plans/mine');
    expect(res.status).toBe(401);
  });

  it('follows a subscription while it runs, then is Free again', async () => {
    const user = await newUser(server);
    const now = Date.now();
    const endsAt = new Date(now + 6 * DAY);
    const { id } = await addSubscription(server.db, { userId: user.id, plan: 'starter', source: 'trial', startsAt: new Date(now - DAY), endsAt });

    const during = await planOf(server.db, user.id, new Date(now));
    expect([during.plan.id, during.source, during.subscriptionId, during.endsAt]).toEqual(['starter', 'trial', id, endsAt.toISOString()]);
    expect((await planOf(server.db, user.id, new Date(endsAt.getTime() - 1))).plan.id).toBe('starter');
    const after = await planOf(server.db, user.id, endsAt);
    expect([after.plan.id, after.source, after.subscriptionId, after.endsAt]).toEqual(['free', 'free', null, null]);

    const res = await server.request('/api/plans/mine', { headers: { Cookie: user.cookie } });
    const body = (await res.json()) as { plan: { id: string; dailyCredits: number; storageMb: number }; source: string; endsAt: string };
    expect([body.plan.id, body.plan.dailyCredits, body.plan.storageMb, body.source, body.endsAt]).toEqual(['starter', 10, 200, 'trial', endsAt.toISOString()]);
  });

  it('does not count a subscription before it starts', async () => {
    const user = await newUser(server);
    const now = Date.now();
    await addSubscription(server.db, { userId: user.id, plan: 'plus', source: 'grant', startsAt: new Date(now + DAY), endsAt: null });
    expect((await planOf(server.db, user.id, new Date(now))).plan.id).toBe('free');
    expect((await planOf(server.db, user.id, new Date(now + DAY))).plan.id).toBe('plus');
  });

  it('stops counting a revoked subscription at once', async () => {
    const user = await newUser(server);
    const { id } = await addSubscription(server.db, { userId: user.id, plan: 'pro', source: 'grant', startsAt: new Date(Date.now() - DAY), endsAt: null });
    const given = await planOf(server.db, user.id);
    expect([given.plan.id, given.source, given.endsAt]).toEqual(['pro', 'grant', null]);

    await server.db.update(subscriptions).set({ revokedAt: new Date().toISOString() }).where(eq(subscriptions.id, id));
    expect((await planOf(server.db, user.id)).plan.id).toBe('free');
  });

  it('is the highest plan in force, and of the same plan the one that runs longest', async () => {
    const user = await newUser(server);
    const now = Date.now();
    const at = (days: number) => new Date(now + days * DAY);
    await addSubscription(server.db, { userId: user.id, plan: 'starter', source: 'trial', startsAt: at(-1), endsAt: at(7) });
    await addSubscription(server.db, { userId: user.id, plan: 'pro', source: 'grant', startsAt: at(-1), endsAt: at(2) });
    expect((await planOf(server.db, user.id, at(0))).plan.id).toBe('pro');
    expect((await planOf(server.db, user.id, at(3))).plan.id).toBe('starter');

    const longer = await addSubscription(server.db, { userId: user.id, plan: 'starter', source: 'grant', startsAt: at(-1), endsAt: at(30) });
    const mine = await planOf(server.db, user.id, at(3));
    expect([mine.plan.id, mine.subscriptionId, mine.endsAt]).toEqual(['starter', longer.id, at(30).toISOString()]);
  });

  it("is each user's own", async () => {
    const paying = await newUser(server);
    const other = await newUser(server);
    await addSubscription(server.db, { userId: paying.id, plan: 'pro_max', source: 'grant', startsAt: new Date(Date.now() - DAY), endsAt: null });
    expect((await planOf(server.db, paying.id)).plan.id).toBe('pro_max');
    expect((await planOf(server.db, other.id)).plan.id).toBe('free');
  });

  it('refuses a subscription to Free, or one that ends before it starts', async () => {
    const user = await newUser(server);
    const now = new Date();
    await expect(addSubscription(server.db, { userId: user.id, plan: 'free', source: 'grant', startsAt: now, endsAt: null })).rejects.toThrow(/Free/);
    await expect(addSubscription(server.db, { userId: user.id, plan: 'plus', source: 'grant', startsAt: now, endsAt: now })).rejects.toThrow(/end after it starts/);
    expect(await server.db.select().from(subscriptions).where(eq(subscriptions.userId, user.id))).toEqual([]);
  });
});

describe('a new version of a plan', () => {
  let server: Server;
  beforeAll(async () => {
    server = await createTestServer();
  });
  afterAll(async () => {
    await server.close();
  });

  it('is for new subscriptions and for Free, while running subscriptions keep the terms they have', async () => {
    const before = await newUser(server);
    await addSubscription(server.db, { userId: before.id, plan: 'pro', source: 'grant', startsAt: new Date(Date.now() - DAY), endsAt: null });

    const pro = await publishPlanVersion(server.db, 'pro', { ...LAUNCH_PLANS.pro, monthlyPaise: 59_900, dailyCredits: 120 }, { by: 'test', note: 'Price rise' });
    expect([pro.id, pro.version, pro.monthlyPaise, pro.dailyCredits]).toEqual(['pro', 2, 59_900, 120]);

    // Running: still version 1's ₹499 and 100 credits a day.
    const kept = (await planOf(server.db, before.id)).plan;
    expect([kept.version, kept.monthlyPaise, kept.dailyCredits]).toEqual([1, 49_900, 100]);

    // New: version 2.
    const after = await newUser(server);
    await addSubscription(server.db, { userId: after.id, plan: 'pro', source: 'grant', startsAt: new Date(Date.now() - DAY), endsAt: null });
    const fresh = (await planOf(server.db, after.id)).plan;
    expect([fresh.version, fresh.monthlyPaise, fresh.dailyCredits]).toEqual([2, 59_900, 120]);

    // Free has no period to keep: everyone on it gets its newest version.
    const free = await newUser(server);
    await publishPlanVersion(server.db, 'free', { ...LAUNCH_PLANS.free, dailyCredits: 5 }, { by: 'test' });
    const freePlan = (await planOf(server.db, free.id)).plan;
    expect([freePlan.id, freePlan.version, freePlan.dailyCredits]).toEqual(['free', 2, 5]);

    // The price list shows the newest versions; the first versions are still there as they were.
    const res = await server.request('/api/plans');
    const { plans } = (await res.json()) as { plans: { id: string; version: number; monthlyPaise: number; dailyCredits: number }[] };
    expect(plans.map((p) => [p.id, p.version])).toEqual([['free', 2], ['starter', 1], ['plus', 1], ['pro', 2], ['pro_max', 1]]);
    expect(plans.find((p) => p.id === 'pro')).toMatchObject({ monthlyPaise: 59_900, dailyCredits: 120 });
    const firsts = await server.db.select().from(planVersions).where(eq(planVersions.version, 1)).orderBy(planVersions.id);
    expect(firsts.map(asListed)).toEqual(PRICE_LIST);
    const [second] = await server.db.select().from(planVersions).where(eq(planVersions.id, pro.versionId));
    expect([second.createdBy, second.note]).toEqual(['test', 'Price rise']);
  });

  it('counts up for each plan on its own', async () => {
    const a = await publishPlanVersion(server.db, 'starter', { ...LAUNCH_PLANS.starter, storageMb: 250 }, { by: 'test' });
    const b = await publishPlanVersion(server.db, 'starter', { ...LAUNCH_PLANS.starter, storageMb: 300 }, { by: 'test' });
    expect([a.version, b.version]).toEqual([2, 3]);
    const plans = await currentPlans(server.db);
    expect(plans.find((p) => p.id === 'starter')).toMatchObject({ version: 3, storageMb: 300 });
    expect(plans.find((p) => p.id === 'plus')).toMatchObject({ version: 1 });
  });

  it('is refused when its terms cannot be sold, and nothing is added', async () => {
    const bad: [PlanId, Partial<PlanTerms>, RegExp][] = [
      ['free', { monthlyPaise: 100 }, /Free has no price/],
      ['free', { annualPaise: 1_000 }, /Free has no price/],
      ['starter', { monthlyPaise: 0 }, /monthly price/],
      ['starter', { monthlyPaise: 79.5 }, /monthly price/],
      ['starter', { annualPaise: 0 }, /yearly price/],
      ['plus', { dailyCredits: -1 }, /AI credits/],
      ['plus', { mcpWritesPerDay: 2.5 }, /MCP changes/],
      ['plus', { storageMb: 0 }, /Storage/],
      ['pro', { storageMb: 1.5 }, /Storage/],
      ['pro', { rolloverCap: -5 }, /Rollover/],
      ['pro', { name: '  ' }, /name/],
      ['pro_max', { features: ['memories', 'memories'] }, /twice/],
      ['pro_max', { features: ['teleport' as never] }, /Features can only be/],
      ['pro_max', { monthlyPaise: 100_000_000 }, /monthly price/],
    ];
    const count = async () => (await server.db.select().from(planVersions)).length;
    const rows = await count();
    for (const [id, change, message] of bad) {
      const terms = { ...LAUNCH_PLANS[id], ...change };
      expect(termsProblem(id, terms)).toMatch(message);
      await expect(publishPlanVersion(server.db, id, terms, { by: 'test' })).rejects.toThrow(PlanTermsError);
    }
    expect(await count()).toBe(rows);
  });
});
