import { count, eq, like } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { creditRace } from '../src/ai/credit-race.ts';
import { openDatabase, type Database } from '../src/db/client.ts';
import { aiUsage, creditBalances, creditLedger, subscriptions, user } from '../src/db/schema.ts';
import { LAUNCH_PLANS } from '../src/plans/catalog.ts';
import { publishPlanVersion } from '../src/plans/service.ts';

// The check behind `npm run credits:race` (src/ai/credit-race.ts). Its point is real Postgres, where the
// charges truly happen at once; PGlite has one connection, so here they take turns. This checks the
// races' rules, the report, and that every throwaway account goes, without touching anyone else.

describe('the AI credits race check', () => {
  let database: Database;
  const NOON = new Date('2026-12-09T06:30:00Z');

  beforeEach(async () => {
    database = await openDatabase('memory://');
  });
  afterEach(() => database.close());

  const rowsOf = async (db: Database['db']) => ({
    users: (await db.select({ n: count() }).from(user))[0].n,
    subscriptions: (await db.select({ n: count() }).from(subscriptions))[0].n,
    ledger: (await db.select({ n: count() }).from(creditLedger))[0].n,
    balances: (await db.select({ n: count() }).from(creditBalances))[0].n,
    usage: (await db.select({ n: count() }).from(aiUsage))[0].n,
  });

  it('passes every race on Free, and deletes its accounts with all their rows', async () => {
    const { db } = database;
    await db.insert(user).values({ id: 'someone', name: 'Someone', email: 'someone@example.com' });
    const before = await rowsOf(db);

    const report = await creditRace(db, { now: () => NOON });

    expect(report).toMatchObject({ requests: 8, plan: 'Free', dailyCredits: 3, leftOver: [] });
    expect(report.checks.map((c) => [c.name, c.ok])).toEqual([
      ['8 charges of 1 credit at once, with 3 credits a day', true],
      ['8 charges of all 3 credits at once', true],
      ['8 copies of one request with the same Idempotency-Key, at once', true],
      ['8 refunds of one charge at once', true],
    ]);
    expect(report.checks[0].detail).toBe('3 taken and 5 refused (expected 3 and 5); 3 credits used (expected 3)');
    expect(await rowsOf(db)).toEqual(before);
    expect(await db.select().from(user).where(like(user.id, 'credit-race-%'))).toEqual([]);
    expect(await db.select().from(user).where(eq(user.id, 'someone'))).toHaveLength(1);
  });

  it('uses the cheapest plan with AI credits when Free gives none', async () => {
    const { db } = database;
    await publishPlanVersion(db, 'free', { ...LAUNCH_PLANS.free, dailyCredits: 0 }, { by: 'test', note: 'test' });

    const report = await creditRace(db, { requests: 4, now: () => NOON });

    expect(report).toMatchObject({ requests: 4, plan: 'Starter', dailyCredits: 10, leftOver: [] });
    expect(report.checks.every((c) => c.ok)).toBe(true);
    // 10 credits a day: charges of 4, so 2 fit.
    expect(report.checks[0]).toMatchObject({ name: '4 charges of 4 credits at once, with 10 credits a day', detail: expect.stringContaining('2 taken and 2 refused') });
    expect(await db.select().from(user).where(like(user.id, 'credit-race-%'))).toEqual([]);
  });

  it('says to run again when midnight India time passes during a race', async () => {
    let calls = 0;
    // Just before midnight IST while the first race makes its account and notes its day, just after it from then on.
    const report = await creditRace(database.db, { now: () => (calls++ < 2 ? new Date('2026-12-09T18:29:59Z') : new Date('2026-12-09T18:30:01Z')) });
    expect(report.checks[0]).toMatchObject({ ok: false, detail: expect.stringContaining('Run it again') });
    expect(report.leftOver).toEqual([]);
  });

  it('takes 2 to 9 requests at once', async () => {
    for (const requests of [1, 10, 2.5]) await expect(creditRace(database.db, { requests })).rejects.toThrow('2 to 9');
  });
});
