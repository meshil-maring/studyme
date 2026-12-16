import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { launchChecks, type JournalEntry, type LaunchCheck } from '../src/admin/launch-check.ts';
import { logRequest } from '../src/ai/log.ts';
import { CUT_OFF_MESSAGE } from '../src/ai/model.ts';
import { dayOf } from '../src/ai/usage.ts';
import { openDatabase } from '../src/db/client.ts';
import { creditLedger, subscriptionEmails } from '../src/db/schema.ts';
import { TRIAL_PLAN } from '../src/plans/catalog.ts';
import { addSubscription } from '../src/plans/service.ts';
import { createTestServer } from './helpers.ts';

// npm run launch:check (src/admin/launch-check.ts): what it says about a database, from one with
// every migration and some use, to one before any migration. No AI is asked and no email is sent.

type Server = Awaited<ReturnType<typeof createTestServer>>;

const JOURNAL = (JSON.parse(readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8')) as { entries: JournalEntry[] }).entries;
const NOW = new Date();
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const named = (checks: LaunchCheck[], name: string) => checks.find((c) => c.name === name);

let server: Server;
beforeAll(async () => {
  server = await createTestServer();
});
afterAll(() => server.close());

describe('npm run launch:check', () => {
  it('passes a database with every migration and plan, and its accounts on their trials', async () => {
    const checks = await launchChecks(server.db, { journal: JOURNAL, now: NOW });
    expect(checks.map((c) => c.name)).toEqual([
      'Migrations',
      'Plans',
      'Free trials',
      'AI credits',
      'AI requests, last 24 hours',
      'Trial reminder emails, last 24 hours',
    ]);
    expect(named(checks, 'Migrations')).toEqual({
      name: 'Migrations',
      status: 'pass',
      detail: `${JOURNAL.length} of ${JOURNAL.length} applied (the last: ${JOURNAL.at(-1)!.tag})`,
    });
    expect(named(checks, 'Plans')).toMatchObject({ status: 'pass', detail: 'Free 3, Starter 10, Plus 15, Pro 100, Pro Max 500 AI credits a day' });
    expect(named(checks, 'Free trials')).toMatchObject({ status: 'info', detail: 'no accounts yet' });
    expect(named(checks, 'AI credits')).toMatchObject({ status: 'pass', detail: 'no charge held for more than 30 minutes (0 being answered now)' });
  });

  it('warns about accounts without a trial until each has had one', async () => {
    // The tests start no trials at sign-up (TRIAL_DAYS 0 in test/helpers.ts).
    const first = await server.signUp('launch-first@example.com');
    const second = await server.signUp('launch-second@example.com');
    let trials = named(await launchChecks(server.db, { journal: JOURNAL, now: NOW }), 'Free trials');
    expect(trials).toMatchObject({ status: 'warn', detail: expect.stringMatching(/^2 of 2 accounts never had a free trial\. The server starts them/) });

    const startsAt = new Date(NOW.getTime() - 86_400_000);
    await addSubscription(server.db, { userId: first.user.id, plan: TRIAL_PLAN, source: 'trial', startsAt, endsAt: new Date(startsAt.getTime() + 7 * 86_400_000) });
    // A plan given by an admin isn't a trial: the server still starts one for that account.
    await addSubscription(server.db, { userId: second.user.id, plan: 'pro', source: 'grant', startsAt, endsAt: new Date(startsAt.getTime() + 30 * 86_400_000) });
    trials = named(await launchChecks(server.db, { journal: JOURNAL, now: NOW }), 'Free trials');
    expect(trials).toMatchObject({ status: 'warn', detail: expect.stringMatching(/^1 of 2 accounts never had a free trial\./) });

    // A trial that has ended still counts as had, but not as running.
    await addSubscription(server.db, { userId: second.user.id, plan: TRIAL_PLAN, source: 'trial', startsAt: new Date(NOW.getTime() - 9 * 86_400_000), endsAt: new Date(NOW.getTime() - 2 * 86_400_000) });
    trials = named(await launchChecks(server.db, { journal: JOURNAL, now: NOW }), 'Free trials');
    expect(trials).toMatchObject({ status: 'pass', detail: 'every account (2) has had its free trial; 1 running now' });

    // A user an account on Pro added to its plan (src/members) is on that plan, gets no trial, and isn't counted.
    const added = await server.request('/api/members', { method: 'POST', headers: { Cookie: second.cookie }, body: JSON.stringify({ name: 'Alex' }) });
    expect(added.status).toBe(201);
    trials = named(await launchChecks(server.db, { journal: JOURNAL, now: NOW }), 'Free trials');
    expect(trials).toMatchObject({ status: 'pass', detail: 'every account (2) has had its free trial; 1 running now' });
  });

  it('warns about AI credits held longer than the sweep allows, and counts the last day of AI requests and emails', async () => {
    const student = await server.signUp('launch-credits@example.com');
    const held = (createdAt: string) =>
      server.db.insert(creditLedger).values({ userId: student.user.id, kind: 'charge', day: dayOf(NOW), credits: 2, status: 'held', createdAt });
    await held(minutesAgo(1)); // being answered
    expect(named(await launchChecks(server.db, { journal: JOURNAL, now: NOW }), 'AI credits')).toMatchObject({
      status: 'pass',
      detail: 'no charge held for more than 30 minutes (1 being answered now)',
    });
    await held(minutesAgo(31)); // stuck
    expect(named(await launchChecks(server.db, { journal: JOURNAL, now: NOW }), 'AI credits')).toMatchObject({
      status: 'warn',
      detail: expect.stringMatching(/^1 charge held for more than 30 minutes: the hourly sweep gives their credits back\./),
    });

    const log = (status: 'ok' | 'error' | 'cached', error?: string) =>
      logRequest(server.db, { userId: student.user.id, action: 'make_note', model: 'smart-model', status, durationMs: 1, error });
    await log('ok');
    await log('ok');
    await log('error', CUT_OFF_MESSAGE);
    await log('error', 'The AI is busy right now. Try again in a minute.');
    await log('cached');
    const { id } = await addSubscription(server.db, { userId: student.user.id, plan: TRIAL_PLAN, source: 'trial', startsAt: NOW, endsAt: new Date(NOW.getTime() + 86_400_000) });
    await server.db.insert(subscriptionEmails).values([
      { subscriptionId: id, kind: 'trial_ends_in_3_days' },
      { subscriptionId: id, kind: 'trial_ends_tomorrow', error: 'The address was refused.' },
    ]);

    const checks = await launchChecks(server.db, { journal: JOURNAL, now: new Date() });
    expect(named(checks, 'AI requests, last 24 hours')).toMatchObject({ status: 'info', detail: '2 answered, 2 failed (1 cut off), 1 kept answer' });
    expect(named(checks, 'Trial reminder emails, last 24 hours')).toMatchObject({ status: 'info', detail: '1 sent, 1 refused for good (subscription_emails.error)' });
  });

  it('fails while migrations are missing, and warns when the database is newer than the code', async () => {
    const later = [...JOURNAL, { tag: '0099_later', when: JOURNAL.at(-1)!.when + 1 }];
    expect(named(await launchChecks(server.db, { journal: later, now: NOW }), 'Migrations')).toEqual({
      name: 'Migrations',
      status: 'fail',
      detail: `1 migration of ${later.length} not applied yet (0099_later onward): the server applies them when it starts`,
    });
    expect(named(await launchChecks(server.db, { journal: JOURNAL.slice(0, -1), now: NOW }), 'Migrations')).toMatchObject({
      status: 'warn',
      detail: expect.stringMatching(/^the database has a migration newer than this code's last/),
    });
  });

  it('says why it could not check, from the error under the query (a refused connection, say)', async () => {
    const closed = await openDatabase('memory://', { migrate: false });
    await closed.close();
    const checks = await launchChecks(closed.db, { journal: JOURNAL, now: NOW });
    expect(checks).toHaveLength(6);
    for (const c of checks) {
      expect(c.status).toBe('fail');
      expect(c.detail).toMatch(/^can't check: /);
      expect(c.detail).not.toMatch(/Failed query/);
    }
  });

  it("fails on a database before any migration, saying what it can't check, without stopping", async () => {
    const empty = await openDatabase('memory://', { migrate: false });
    try {
      const checks = await launchChecks(empty.db, { journal: JOURNAL, now: NOW });
      expect(checks).toHaveLength(6);
      expect(named(checks, 'Migrations')).toMatchObject({ status: 'fail', detail: `none of ${JOURNAL.length} applied: the server applies them when it starts` });
      for (const c of checks.slice(1)) {
        expect(c).toMatchObject({ status: 'fail', detail: "can't check: a table it reads isn't in the database yet (see Migrations)" });
      }
    } finally {
      await empty.close();
    }
  });
});
