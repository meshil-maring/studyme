import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { planVersions, subscriptionEmails, subscriptions, user } from '../src/db/schema.ts';
import { createMailer, EmailRefusedError, refusedForGood, type Email, type Mailer } from '../src/email.ts';
import { configWarnings, readEnv } from '../src/env.ts';
import { LAUNCH_PLANS } from '../src/plans/catalog.ts';
import { addSubscription, currentPlan, planOf, publishPlanVersion } from '../src/plans/service.ts';
import { sendTrialReminders, startMissingTrials, startTrial, trialReminderEmail } from '../src/plans/trial.ts';
import { createTestServer } from './helpers.ts';

// The free trial (src/plans/trial.ts): 7 days of Starter for each account, once, from sign-up (and
// from launch day for accounts made before), then Free with nothing deleted; and the reminder emails
// on day 5 and day 7.

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MIN = 60_000;
const MB = 1024 * 1024;

type Server = Awaited<ReturnType<typeof createTestServer>>;

let made = 0;
async function newUser(server: Server) {
  const email = `trial-${++made}@example.com`;
  const { cookie, user: created } = await server.signUp(email);
  return { id: created.id, email, cookie };
}

const trialsOf = (server: Server, userId: string) =>
  server.db.select().from(subscriptions).where(and(eq(subscriptions.userId, userId), eq(subscriptions.source, 'trial')));

const mine = async (server: Server, cookie: string) =>
  (await (await server.request('/api/plans/mine', { headers: { Cookie: cookie } })).json()) as {
    plan: { id: string };
    source: string;
    endsAt: string | null;
    usage: { ai: { limit: number }; mcp: { limit: number | null }; storage: { limitBytes: number } };
  };

/** A mailer that keeps what it sends; `fail` may return an error to throw instead. */
function inbox(fail?: (email: Email) => unknown) {
  const sent: Email[] = [];
  const mailer: Mailer = {
    async send(email) {
      const error = fail?.(email);
      if (error) throw error;
      sent.push(email);
    },
  };
  return { sent, mailer };
}

describe('the free trial at sign-up', () => {
  let server: Server;
  beforeAll(async () => {
    server = await createTestServer({ TRIAL_DAYS: '7' });
  });
  afterAll(async () => {
    await server.close();
  });

  it('gives a new account 7 days of Starter, with Starter limits', async () => {
    const before = Date.now();
    const account = await newUser(server);
    const after = Date.now();

    const [trial, ...more] = await trialsOf(server, account.id);
    expect(more).toEqual([]);
    const startsAt = Date.parse(trial.startsAt);
    expect(startsAt).toBeGreaterThanOrEqual(before);
    expect(startsAt).toBeLessThanOrEqual(after);
    expect(Date.parse(trial.endsAt!) - startsAt).toBe(7 * DAY);
    expect(trial.planVersionId).toBe((await currentPlan(server.db, 'starter')).versionId);
    expect(trial.revokedAt).toBeNull();

    const now = await mine(server, account.cookie);
    expect([now.plan.id, now.source, now.endsAt]).toEqual(['starter', 'trial', new Date(trial.endsAt!).toISOString()]);
    expect([now.usage.ai.limit, now.usage.mcp.limit, now.usage.storage.limitBytes]).toEqual([10, 50, 200 * MB]);
  });

  it('is one per account, ever: not again while it runs, once it ended or once it was revoked', async () => {
    const running = await newUser(server);
    expect(await startTrial(server.db, running.id, 7)).toBeNull();

    const ended = await newUser(server);
    await server.db
      .update(subscriptions)
      .set({ startsAt: new Date(Date.now() - 8 * DAY).toISOString(), endsAt: new Date(Date.now() - DAY).toISOString() })
      .where(eq(subscriptions.userId, ended.id));
    expect(await startTrial(server.db, ended.id, 7)).toBeNull();

    const revoked = await newUser(server);
    await server.db.update(subscriptions).set({ revokedAt: new Date().toISOString() }).where(eq(subscriptions.userId, revoked.id));
    expect(await startTrial(server.db, revoked.id, 7)).toBeNull();
    expect((await planOf(server.db, revoked.id)).plan.id).toBe('free');

    // Not by the sweep either, nor by hand: the database refuses a second trial.
    expect(await startMissingTrials(server.db, 7)).toBe(0);
    await expect(
      addSubscription(server.db, { userId: ended.id, plan: 'starter', source: 'trial', startsAt: new Date(), endsAt: new Date(Date.now() + DAY) }),
    ).rejects.toThrow();
    for (const account of [running, ended, revoked]) expect(await trialsOf(server, account.id)).toHaveLength(1);
  });

  it('ends by itself: the account is on Free again and nothing is deleted', async () => {
    const account = await newUser(server);
    const modifiedAt = new Date().toISOString();
    const pushed = await server.request('/api/sync', {
      method: 'POST',
      headers: { Cookie: account.cookie },
      body: JSON.stringify({ cursor: 0, changes: [{ table: 'decks', id: 'deck-1', data: { id: 'deck-1', name: 'Biology' }, modifiedAt }] }),
    });
    expect(pushed.status).toBe(200);

    // The trial ended a minute ago.
    await server.db
      .update(subscriptions)
      .set({ startsAt: new Date(Date.now() - 7 * DAY - MIN).toISOString(), endsAt: new Date(Date.now() - MIN).toISOString() })
      .where(eq(subscriptions.userId, account.id));
    const now = await mine(server, account.cookie);
    expect([now.plan.id, now.source, now.endsAt]).toEqual(['free', 'free', null]);
    expect([now.usage.ai.limit, now.usage.mcp.limit, now.usage.storage.limitBytes]).toEqual([3, 10, 100 * MB]);

    const pulled = await server.request('/api/sync', { method: 'POST', headers: { Cookie: account.cookie }, body: JSON.stringify({ cursor: 0, changes: [] }) });
    const { changes } = (await pulled.json()) as { changes: { table: string; data: { name?: string; deleted_at?: string } }[] };
    expect(changes.filter((c) => c.table === 'decks').map((c) => [c.data.name, c.data.deleted_at ?? null])).toEqual([['Biology', null]]);
    // The ended trial stays on record, and no second one starts.
    expect(await trialsOf(server, account.id)).toHaveLength(1);
    expect(await startMissingTrials(server.db, 7)).toBe(0);
  });

  it('starts no trial with TRIAL_DAYS=0', async () => {
    const off = await createTestServer({ TRIAL_DAYS: '0' });
    try {
      const account = await newUser(off);
      expect(await off.db.select().from(subscriptions).where(eq(subscriptions.userId, account.id))).toEqual([]);
      expect((await mine(off, account.cookie)).plan.id).toBe('free');
      expect(await startMissingTrials(off.db, 0)).toBe(0);
    } finally {
      await off.close();
    }
  });

  it("doesn't stop the sign-up when the trial can't start; the sweep starts it later", async () => {
    const broken = await createTestServer({ TRIAL_DAYS: '7' });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // No Starter plan to give.
      await broken.db.delete(planVersions).where(eq(planVersions.plan, 'starter'));
      const account = await newUser(broken);
      expect(await trialsOf(broken, account.id)).toEqual([]);
      expect(quiet).toHaveBeenCalledWith('Could not start a free trial:', expect.any(Error));

      await publishPlanVersion(broken.db, 'starter', LAUNCH_PLANS.starter, { by: 'test' });
      expect(await startMissingTrials(broken.db, 7)).toBe(1);
      expect((await mine(broken, account.cookie)).source).toBe('trial');
    } finally {
      quiet.mockRestore();
      await broken.close();
    }
  });

  it('reads TRIAL_DAYS: 7 days unless set, 0 to 90', () => {
    const days = (value?: string) => readEnv({ NODE_ENV: 'test', ...(value === undefined ? {} : { TRIAL_DAYS: value }) }).plans.trialDays;
    expect([days(), days(''), days('0'), days('14'), days('90')]).toEqual([7, 7, 0, 14, 90]);
    for (const wrong of ['-1', '1.5', '91', 'seven']) expect(() => days(wrong)).toThrow(/TRIAL_DAYS must be a whole number of days from 0 to 90/);
  });
});

describe('accounts made before trials existed', () => {
  let server: Server;
  beforeAll(async () => {
    // Trials off: these accounts are made "before launch".
    server = await createTestServer();
  });
  afterAll(async () => {
    await server.close();
  });

  it('start their trial on launch day, once, whatever else they have', async () => {
    const plain = await newUser(server);
    const given = await newUser(server);
    await addSubscription(server.db, { userId: given.id, plan: 'pro', source: 'grant', startsAt: new Date(Date.now() - DAY), endsAt: null });
    const hadOne = await newUser(server);
    await addSubscription(server.db, {
      userId: hadOne.id,
      plan: 'starter',
      source: 'trial',
      startsAt: new Date(Date.now() - 30 * DAY),
      endsAt: new Date(Date.now() - 23 * DAY),
    });

    const launch = new Date();
    expect(await startMissingTrials(server.db, 7, launch)).toBe(2);
    expect(await startMissingTrials(server.db, 7, new Date(launch.getTime() + HOUR))).toBe(0);

    const [trial] = await trialsOf(server, plain.id);
    expect([Date.parse(trial.startsAt), Date.parse(trial.endsAt!)]).toEqual([launch.getTime(), launch.getTime() + 7 * DAY]);
    expect((await planOf(server.db, plain.id)).source).toBe('trial');
    // A higher plan they have still wins; the trial is under it.
    expect((await planOf(server.db, given.id)).plan.id).toBe('pro');
    expect(await trialsOf(server, given.id)).toHaveLength(1);
    // Someone who already had their trial doesn't get another.
    expect(await trialsOf(server, hadOne.id)).toHaveLength(1);
    expect((await planOf(server.db, hadOne.id)).plan.id).toBe('free');
  });
});

describe('trial reminder emails', () => {
  // Trials are started by hand at set moments, each test in its own month, so tests don't see each
  // other's trials. 04:30 UTC is 10:00 am in India.
  let server: Server;
  beforeAll(async () => {
    server = await createTestServer();
  });
  afterAll(async () => {
    await server.close();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function trialFrom(start: string, days = 7) {
    const account = await newUser(server);
    const trial = await startTrial(server.db, account.id, days, new Date(start));
    return { ...account, trialId: trial!.id, start: Date.parse(start) };
  }
  const run = (mailer: Mailer, at: number, options: { limit?: number; pauseMs?: number } = {}) =>
    sendTrialReminders(server.db, mailer, { now: new Date(at), pauseMs: 0, ...options });
  const sentFor = (subscriptionId: string) => server.db.select().from(subscriptionEmails).where(eq(subscriptionEmails.subscriptionId, subscriptionId));

  it('sends the first on day 5: when it ends, what Free gives instead, and that nothing is deleted; once', async () => {
    const account = await trialFrom('2027-01-04T04:30:00Z'); // Monday; ends Monday 11 January, 10:00 am in India
    const { sent, mailer } = inbox();

    expect(await run(mailer, account.start + 4 * DAY - MIN)).toEqual({ sent: 0, refused: 0 });
    expect(await run(mailer, account.start + 4 * DAY)).toEqual({ sent: 1, refused: 0 });
    expect(sent).toHaveLength(1);
    const [email] = sent;
    expect(email.to).toBe(account.email);
    expect(email.subject).toBe('Your StudyMeAI Starter trial ends in 3 days');
    expect(email.text).toBe(
      [
        `Hi ${account.email.split('@')[0]},`,
        '',
        'Your free Starter trial ends in 3 days, on Monday 11 January at 10:00 am India time.',
        '',
        'After that, your account is on the Free plan: 3 AI credits a day instead of 10, 10 changes a day from AI apps like ChatGPT and Claude instead of 50, and 100 MB of storage instead of 200 MB.',
        '',
        "Nothing is deleted: your notes, flashcards and files all stay. If your files take up more than 100 MB, you can still open all of them; you just can't add new ones until there's room.",
        '',
        'You get this email because your StudyMeAI account has a free trial.',
        '',
        'StudyMeAI',
      ].join('\n'),
    );
    expect(email.html).toContain('<p>Your free Starter trial ends in 3 days, on Monday 11 January at 10:00 am India time.</p>');

    expect(await run(mailer, account.start + 4 * DAY + HOUR)).toEqual({ sent: 0, refused: 0 });
    expect(await run(mailer, account.start + 5 * DAY + 23 * HOUR)).toEqual({ sent: 0, refused: 0 });
    expect((await sentFor(account.trialId)).map((r) => [r.kind, r.error])).toEqual([['trial_ends_in_3_days', null]]);
  });

  it('sends the second on day 7, once, and nothing once the trial has ended', async () => {
    const account = await trialFrom('2027-02-01T04:30:00Z'); // ends Monday 8 February, 10:00 am in India
    const { sent, mailer } = inbox();
    await run(mailer, account.start + 4 * DAY);
    expect(await run(mailer, account.start + 6 * DAY - MIN)).toEqual({ sent: 0, refused: 0 });
    expect(await run(mailer, account.start + 6 * DAY)).toEqual({ sent: 1, refused: 0 });
    expect(sent.map((e) => e.subject)).toEqual(['Your StudyMeAI Starter trial ends in 3 days', 'Your StudyMeAI Starter trial ends tomorrow']);
    expect(sent[1].text).toContain('Your free Starter trial ends tomorrow, on Monday 8 February at 10:00 am India time.');

    expect(await run(mailer, account.start + 6 * DAY + HOUR)).toEqual({ sent: 0, refused: 0 });
    expect(await run(mailer, account.start + 7 * DAY)).toEqual({ sent: 0, refused: 0 });
    expect((await sentFor(account.trialId)).map((r) => r.kind).sort()).toEqual(['trial_ends_in_3_days', 'trial_ends_tomorrow']);
  });

  it('sends only the one due when runs were missed, and none after the end', async () => {
    const late = await trialFrom('2027-03-01T04:30:00Z');
    const { sent, mailer } = inbox();
    // No run on days 5 and 6; the first is on day 7: only "ends tomorrow", and the day-5 one never.
    expect(await run(mailer, late.start + 6 * DAY + 30 * MIN)).toEqual({ sent: 1, refused: 0 });
    expect(await run(mailer, late.start + 6 * DAY + 90 * MIN)).toEqual({ sent: 0, refused: 0 });
    expect(sent.map((e) => [e.to, e.subject])).toEqual([[late.email, 'Your StudyMeAI Starter trial ends tomorrow']]);

    // No run at all until this one had ended.
    const never = await trialFrom('2027-03-15T04:30:00Z');
    expect(await run(mailer, never.start + 7 * DAY)).toEqual({ sent: 0, refused: 0 });
    expect(await sentFor(never.trialId)).toEqual([]);
  });

  it('reminds nobody whose trial was revoked or who keeps another plan when it ends', async () => {
    const revoked = await trialFrom('2027-04-05T04:30:00Z');
    await server.db.update(subscriptions).set({ revokedAt: '2027-04-06T00:00:00Z' }).where(eq(subscriptions.id, revoked.trialId));
    const keepsPlus = await trialFrom('2027-04-05T04:30:00Z');
    await addSubscription(server.db, { userId: keepsPlus.id, plan: 'plus', source: 'grant', startsAt: new Date('2027-04-06T00:00:00Z'), endsAt: null });
    // These two still drop to Free when the trial ends, so they are reminded.
    const proEndsFirst = await trialFrom('2027-04-05T04:30:00Z');
    await addSubscription(server.db, { userId: proEndsFirst.id, plan: 'pro', source: 'grant', startsAt: new Date('2027-04-05T00:00:00Z'), endsAt: new Date('2027-04-07T00:00:00Z') });
    const plusStartsLater = await trialFrom('2027-04-05T04:30:00Z');
    await addSubscription(server.db, { userId: plusStartsLater.id, plan: 'plus', source: 'grant', startsAt: new Date('2027-04-13T00:00:00Z'), endsAt: null });

    const { sent, mailer } = inbox();
    expect(await run(mailer, Date.parse('2027-04-09T05:00:00Z'))).toEqual({ sent: 2, refused: 0 });
    expect(sent.map((e) => e.to).sort()).toEqual([proEndsFirst.email, plusStartsLater.email].sort());
  });

  it('skips the day-5 reminder of a trial too short for it', async () => {
    const short = await trialFrom('2027-05-03T04:30:00Z', 2);
    const { sent, mailer } = inbox();
    expect(await run(mailer, short.start + HOUR)).toEqual({ sent: 0, refused: 0 });
    expect(await run(mailer, short.start + DAY)).toEqual({ sent: 1, refused: 0 });
    expect(sent.map((e) => e.subject)).toEqual(['Your StudyMeAI Starter trial ends tomorrow']);
  });

  it("gives up on an email refused for good, but stops and tries again later after any other failure", async () => {
    const badAddress = await trialFrom('2027-06-07T04:30:00Z');
    const fine = await trialFrom('2027-06-07T04:31:00Z');
    const refusing = inbox((email) => (email.to === badAddress.email ? new EmailRefusedError('Invalid `to` field', 422) : null));
    expect(await run(refusing.mailer, fine.start + 4 * DAY)).toEqual({ sent: 1, refused: 1 });
    expect(refusing.sent.map((e) => e.to)).toEqual([fine.email]);
    expect((await sentFor(badAddress.trialId)).map((r) => [r.kind, r.error])).toEqual([['trial_ends_in_3_days', 'Invalid `to` field']]);
    // Not tried again.
    const later = inbox();
    expect(await run(later.mailer, fine.start + 4 * DAY + HOUR)).toEqual({ sent: 0, refused: 0 });

    const first = await trialFrom('2027-07-05T04:30:00Z');
    const second = await trialFrom('2027-07-05T04:31:00Z');
    for (const failure of [new EmailRefusedError('Too many requests', 429), new EmailRefusedError('Not allowed', 403), new TypeError('fetch failed')]) {
      const down = inbox(() => failure);
      const stopped = await run(down.mailer, second.start + 4 * DAY);
      expect(stopped).toEqual({ sent: 0, refused: 0, error: failure });
      // Nothing is marked sent, so the next run tries both again.
      expect([...(await sentFor(first.trialId)), ...(await sentFor(second.trialId))]).toEqual([]);
    }
    const back = inbox();
    expect(await run(back.mailer, second.start + 4 * DAY + HOUR)).toEqual({ sent: 2, refused: 0 });
    expect(back.sent.map((e) => e.to)).toEqual([first.email, second.email]);
  });

  it('sends a reminder once when two runs overlap', async () => {
    const account = await trialFrom('2027-08-02T04:30:00Z');
    const a = inbox();
    const b = inbox();
    const runs = await Promise.all([run(a.mailer, account.start + 4 * DAY), run(b.mailer, account.start + 4 * DAY)]);
    expect(runs.map((r) => r.sent).sort()).toEqual([0, 1]);
    expect(a.sent.length + b.sent.length).toBe(1);
  });

  it("reminds everyone who started on launch day, at most `limit` a run, spaced apart", async () => {
    const launch = Date.parse('2027-09-06T04:30:00Z');
    const cohort = [await newUser(server), await newUser(server), await newUser(server)];
    // Everyone else in this file's server has a trial already.
    expect(await startMissingTrials(server.db, 7, new Date(launch))).toBe(3);

    const { sent, mailer } = inbox();
    const started = Date.now();
    expect(await run(mailer, launch + 4 * DAY, { limit: 2, pauseMs: 40 })).toEqual({ sent: 2, refused: 0 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(35);
    expect(await run(mailer, launch + 4 * DAY + HOUR, { limit: 2 })).toEqual({ sent: 1, refused: 0 });
    expect(sent.map((e) => e.to).sort()).toEqual(cohort.map((c) => c.email).sort());
  });

  it('says today, tomorrow or in how many days by India dates, and keeps names as text', async () => {
    const free = await currentPlan(server.db, 'free');
    const starter = await currentPlan(server.db, 'starter');
    // Ends Tuesday 2 November 2027, 12:30 am in India (Monday 19:00 UTC).
    const endsAt = new Date('2027-11-01T19:00:00Z');
    const email = (now: string, name = 'Asha') => trialReminderEmail({ to: 'a@example.com', name, endsAt, trial: starter, free, now: new Date(now) });
    expect(email('2027-10-29T19:00:00Z').subject).toBe('Your StudyMeAI Starter trial ends in 3 days');
    expect(email('2027-10-30T20:00:00Z').subject).toBe('Your StudyMeAI Starter trial ends in 2 days');
    expect(email('2027-10-31T19:00:00Z').subject).toBe('Your StudyMeAI Starter trial ends tomorrow');
    // Sent late, after midnight in India: it ends today.
    const late = email('2027-11-01T18:45:00Z');
    expect(late.subject).toBe('Your StudyMeAI Starter trial ends today');
    expect(late.text).toContain('Your free Starter trial ends today, on Tuesday 2 November at 12:30 am India time.');

    const odd = email('2027-10-31T19:00:00Z', '<img src=x onerror=alert(1)>');
    expect(odd.html).not.toContain('<img');
    expect(odd.html).toContain('Hi &#60;img src=x onerror=alert(1)&#62;,');
  });

  it('tells an address refused for good from a passing failure of the email service', async () => {
    const env = readEnv({ NODE_ENV: 'test', RESEND_API_KEY: 're_not_a_real_key' });
    const mailer = createMailer(env);
    const email = { to: 'a@example.com', subject: 'Hi', text: 'Hi', html: '<p>Hi</p>' };
    const answers: [number, boolean][] = [
      [422, true],
      [400, true],
      [429, false],
      [403, false],
      [500, false],
    ];
    for (const [status, forGood] of answers) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('{"message":"no"}', { status })));
      const error = await mailer.send(email).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(EmailRefusedError);
      expect([(error as EmailRefusedError).status, refusedForGood(error)]).toEqual([status, forGood]);
    }
    expect(refusedForGood(new TypeError('fetch failed'))).toBe(false);
  });

  it("sends nothing with an EMAIL_FROM Resend can't read, so the reminders wait instead of being refused for good", async () => {
    const account = await trialFrom('2028-01-03T04:30:00Z');
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response('{"id":"sent"}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const mailerFrom = (from: string) => createMailer(readEnv({ NODE_ENV: 'test', RESEND_API_KEY: 're_not_a_real_key', EMAIL_FROM: from }));

    const quoted = '"StudyMeAI <hello@example.com>"';
    const stopped = await run(mailerFrom(quoted), account.start + 4 * DAY);
    expect([stopped.sent, stopped.refused, refusedForGood(stopped.error)]).toEqual([0, 0, false]);
    expect((stopped.error as Error).message).toBe(`Email not sent: EMAIL_FROM ${JSON.stringify(quoted)} isn't an email address or "Name <email@example.com>".`);
    expect(fetch).not.toHaveBeenCalled();
    expect(await sentFor(account.trialId)).toEqual([]);

    // Fixed (spaces around it are dropped), the next run sends it.
    expect(await run(mailerFrom(' StudyMeAI <hello@example.com> '), account.start + 4 * DAY + HOUR)).toEqual({ sent: 1, refused: 0 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({ from: 'StudyMeAI <hello@example.com>', to: [account.email] });
  });

  it('warns at start about an EMAIL_FROM that students would get no email from', () => {
    const warned = (extra: NodeJS.ProcessEnv, isDev = false) => {
      const source = { NODE_ENV: 'test', RESEND_API_KEY: 're_not_a_real_key', ...extra };
      return configWarnings(source, { ...readEnv(source), isDev }).filter((w) => w.includes('EMAIL_FROM'));
    };
    // Resend's testing address, set or by default, only sends to the Resend account's own email.
    expect(warned({})).toEqual([
      "EMAIL_FROM is not set, so emails come from Resend's testing address, onboarding@resend.dev, which only sends to the email address of your Resend account: students get no password resets, account notices or free trial reminders. Set EMAIL_FROM to an address on your own domain, verified in Resend (resend.com/domains).",
    ]);
    expect(warned({ EMAIL_FROM: '  ' })).toEqual(warned({}));
    for (const testing of ['StudyMeAI <onboarding@resend.dev>', 'ONBOARDING@RESEND.DEV']) {
      expect(warned({ EMAIL_FROM: testing })).toEqual([expect.stringMatching(/^EMAIL_FROM is on Resend's testing domain, resend\.dev, which only sends to/)]);
    }
    // While developing, that is how emails are tried out.
    expect(warned({ EMAIL_FROM: 'StudyMeAI <onboarding@resend.dev>' }, true)).toEqual([]);

    const fine = ['StudyMeAI <hello@studymeai.com>', 'hello@studymeai.com', '"StudyMeAI" <hello@studymeai.com>', ' StudyMeAI <Hello@Mail.StudyMeAI.co.in> ', 'a@notresend.dev'];
    for (const from of fine) expect(warned({ EMAIL_FROM: from })).toEqual([]);

    // One Resend can't read: also while developing, since the emails go to Resend.
    const wrong = [
      '"StudyMeAI <hello@studymeai.com>"',
      '"hello@studymeai.com',
      "'hello@studymeai.com'",
      'StudyMeAI <hello@studymeai.com',
      'StudyMeAI < hello@studymeai.com >',
      'StudyMeAI hello@studymeai.com',
      'hello@studymeai.com, team@studymeai.com',
      'hello@studymeai',
      'studymeai.com',
    ];
    for (const from of wrong) {
      const message = `EMAIL_FROM ${JSON.stringify(from)} isn't an email address or "Name <email@example.com>", so no emails are sent: password resets, account notices, free trial reminders and AI ceiling alerts.`;
      expect(warned({ EMAIL_FROM: from })).toEqual([message]);
      expect(warned({ EMAIL_FROM: from }, true)).toEqual([message]);
    }
    // Without a key nothing goes to Resend, and the missing key has its own warning.
    expect(warned({ RESEND_API_KEY: '', EMAIL_FROM: 'studymeai.com' })).toEqual([]);
  });
});

describe('user names in reminders', () => {
  it('come from the account', async () => {
    const server = await createTestServer();
    try {
      const account = await newUser(server);
      await server.db.update(user).set({ name: 'Asha Rao' }).where(eq(user.id, account.id));
      await startTrial(server.db, account.id, 7, new Date('2027-12-06T04:30:00Z'));
      const { sent, mailer } = inbox();
      await sendTrialReminders(server.db, mailer, { now: new Date('2027-12-10T04:30:00Z'), pauseMs: 0 });
      expect(sent.map((e) => e.text.split('\n')[0])).toEqual(['Hi Asha Rao,']);
    } finally {
      await server.close();
    }
  });
});
