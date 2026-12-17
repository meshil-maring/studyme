import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { accountAuditLog, accountMembers, files, storageOverages, subscriptions, syncedRows, user as users } from '../src/db/schema.ts';
import { EmailRefusedError, type Email, type Mailer } from '../src/email.ts';
import { readEnv } from '../src/env.ts';
import { MB } from '../src/files/quota.ts';
import { deleteExtraFiles, overageEmail, sendOverageWarnings, trackOverages } from '../src/files/retention.ts';
import { addedUserEmail } from '../src/members/household.ts';
import { LAUNCH_PLANS } from '../src/plans/catalog.ts';
import { addSubscription, publishPlanVersion, type SubscriptionSource } from '../src/plans/service.ts';
import { createTestServer } from './helpers.ts';

// Files over Free's storage once a paid plan has ended (src/files/retention.ts): whose files are counted,
// the three warnings, and then the oldest files deleted until the rest fit. Free is 1 MB here, so small
// files fill it. Every test moves the clock with `now`.

type Server = Awaited<ReturnType<typeof createTestServer>>;

const KB = 1024;
const DAY = 86_400_000;
const NOW = new Date('2026-12-14T06:00:00.000Z');
const at = (days: number, from = NOW) => new Date(from.getTime() + days * DAY);
/** 12 months after NOW. */
const DATE = new Date('2027-12-14T06:00:00.000Z');

let server: Server;
beforeAll(async () => {
  server = await createTestServer();
  await publishPlanVersion(server.db, 'free', { ...LAUNCH_PLANS.free, storageMb: 1 }, { by: 'test' });
});
afterAll(async () => {
  await server.close();
});

let made = 0;
async function newUser() {
  const email = `retention-${++made}@example.com`;
  const { cookie, user } = await server.signUp(email);
  return { id: user.id, cookie, email };
}
type User = Awaited<ReturnType<typeof newUser>>;

/** A stored file of `kb` KB, uploaded on `day` (days from NOW), shown by a note attachment unless `attached` is false. */
async function store(user: User, id: string, kb: number, day: number, { attached = true, expires = false } = {}) {
  const key = `u/${user.id}/${id}`;
  await server.storage.put(key, new Uint8Array(kb * KB), 'application/pdf');
  const uploaded = at(day).toISOString();
  await server.db
    .insert(files)
    .values({ key, userId: user.id, size: kb * KB, mimeType: 'application/pdf', createdAt: uploaded, uploadedAt: uploaded, expiresAt: expires ? at(9999).toISOString() : null });
  if (attached) await sync(user, [{ table: 'note_attachments', id, data: { id, note_id: 'n1', kind: 'file', name: `${id}.pdf`, remote_key: key, deleted_at: null }, modifiedAt: uploaded }]);
  return key;
}

async function sync(user: User, changes: { table: string; id: string; data: Record<string, unknown>; modifiedAt: string }[], cursor = 0) {
  const res = await server.request('/api/sync', { method: 'POST', headers: { Cookie: user.cookie }, body: JSON.stringify({ cursor, changes }) });
  expect(res.status).toBe(200);
  return (await res.json()) as { cursor: number; changes: { table: string; id: string; data: Record<string, unknown> }[] };
}

/** A plan that ran for a month and ended a day before NOW (or, with `endsAt`, then). */
const hadPlan = (user: User, source: SubscriptionSource = 'play', endsAt: Date | null = at(-1)) =>
  addSubscription(server.db, { userId: user.id, plan: 'pro_max', source, startsAt: at(-31), endsAt });

const overage = async (user: User) => (await server.db.select().from(storageOverages).where(eq(storageOverages.userId, user.id)))[0] ?? null;
const keysOf = async (user: User) => (await server.db.select({ key: files.key }).from(files).where(eq(files.userId, user.id))).map((f) => f.key.split('/').pop()).sort();
const forget = (user: User) => server.db.delete(storageOverages).where(eq(storageOverages.userId, user.id));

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
const warn = (mailer: Mailer, now: Date) => sendOverageWarnings(server.db, mailer, { appURL: 'https://app.example', now, pauseMs: 0 });

/** An account 600 KB over Free's 1 MB: four files of 400 KB, `a` the oldest. */
async function overUser() {
  const user = await newUser();
  for (const [i, id] of ['a', 'b', 'c', 'd'].entries()) await store(user, id, 400 + (id === 'd' ? 24 : 0), -20 + i);
  await hadPlan(user);
  return user;
}

describe('whose files are counted', () => {
  it('is an account on Free that had a paid plan and stores more than Free gives: kept 12 months from then', async () => {
    const user = await overUser();
    expect((await trackOverages(server.db, 12, NOW)).started).toBe(1);
    const row = (await overage(user))!;
    expect(new Date(row.overSince)).toEqual(NOW);
    expect(new Date(row.deleteAfter)).toEqual(DATE);
    expect(row).toMatchObject({ warnings: 0, warnedAt: null, error: null });

    // Later runs don't move the date.
    expect(await trackOverages(server.db, 12, at(40))).toEqual({ started: 0, cleared: 0 });
    expect(new Date((await overage(user))!.deleteAfter)).toEqual(DATE);
    await forget(user);
    await server.db.delete(files).where(eq(files.userId, user.id));
  });

  it('is not one with only a trial or a given plan behind it, one on any plan now, or one within Free', async () => {
    const trial = await newUser();
    await store(trial, 'big', 2_000, -20);
    await hadPlan(trial, 'trial');
    const given = await newUser();
    await store(given, 'big', 2_000, -20);
    await hadPlan(given, 'grant');
    const never = await newUser();
    await store(never, 'big', 2_000, -20);
    const paying = await newUser();
    await store(paying, 'big', 2_000, -20);
    await hadPlan(paying, 'play', at(10));
    const onAnother = await newUser();
    await store(onAnother, 'big', 2_000, -20);
    await hadPlan(onAnother);
    await hadPlan(onAnother, 'grant', null);
    const small = await newUser();
    await store(small, 'exactly', 1_024, -20);
    await hadPlan(small);

    expect(await trackOverages(server.db, 12, NOW)).toEqual({ started: 0, cleared: 0 });
    for (const user of [trial, given, never, paying, onAnother, small]) expect(await overage(user)).toBeNull();

    // The paying one is counted once that plan has ended.
    expect((await trackOverages(server.db, 12, at(11))).started).toBe(1);
    expect(await overage(paying)).not.toBeNull();
    await forget(paying);
    await server.db.delete(files).where(eq(files.userId, paying.id));
  });

  it('lets an account go when it subscribes again or gets back under, and starts over if it happens again', async () => {
    const [again, tidy] = [await overUser(), await overUser()];
    await trackOverages(server.db, 12, NOW);
    const back = await hadPlan(again, 'play', at(60));
    await server.db.delete(files).where(eq(files.key, `u/${tidy.id}/a`));
    await server.db.delete(files).where(eq(files.key, `u/${tidy.id}/b`));
    expect(await trackOverages(server.db, 12, at(30))).toEqual({ started: 0, cleared: 2 });
    expect([await overage(again), await overage(tidy)]).toEqual([null, null]);

    await server.db.update(subscriptions).set({ endsAt: at(60).toISOString() }).where(eq(subscriptions.id, back.id));
    await trackOverages(server.db, 12, at(61));
    expect(new Date((await overage(again))!.deleteAfter).getTime()).toBeGreaterThan(at(61 + 364).getTime());
    // STORAGE_KEEP_MONTHS=0: nobody is counted any more.
    expect(await trackOverages(server.db, 0, at(62))).toEqual({ started: 0, cleared: 1 });
    for (const user of [again, tidy]) await server.db.delete(files).where(eq(files.userId, user.id));
  });
});

describe('the warnings', () => {
  it('go out 90, 30 and 7 days before, once each, with the date', async () => {
    const user = await overUser();
    await trackOverages(server.db, 12, NOW);
    const { sent, mailer } = inbox();
    const runs: [number, number][] = [];
    for (const before of [91, 90, 89, 31, 30, 29, 8, 7, 6, 1]) runs.push([before, (await warn(mailer, at(-before, DATE))).sent]);
    expect(runs.filter(([, n]) => n > 0)).toEqual([[90, 1], [30, 1], [7, 1]]);
    expect(sent.map((email) => email.to)).toEqual([user.email, user.email, user.email]);
    expect(new Set(sent.map((email) => email.subject))).toEqual(new Set(['Some of your StudyMeAI files will be deleted after 14 December 2027']));
    expect(sent[0].text).toContain('Your files take up 1.6 MB, and the Free plan includes 1 MB.');
    expect(sent[0].text).toContain('about 600 KB of pictures, PDFs and audio');
    expect(sent[0].text).toContain('https://app.example/account');
    // Sent in time, so the date stays.
    expect(new Date((await overage(user))!.deleteAfter)).toEqual(DATE);
    await forget(user);
    await server.db.delete(files).where(eq(files.userId, user.id));
  });

  it('pass over missed ones, and give 7 full days when even the last is late', async () => {
    const user = await overUser();
    await trackOverages(server.db, 12, NOW);
    const { sent, mailer } = inbox();
    // The server sent nothing until two days after the date.
    const late = at(2, DATE);
    expect((await warn(mailer, late)).sent).toBe(1);
    expect(sent[0].subject).toContain('after 23 December 2027');
    const row = (await overage(user))!;
    expect(row.warnings).toBe(3);
    expect(new Date(row.deleteAfter)).toEqual(at(7, late));
    expect((await deleteExtraFiles(server.db, server.storage, { now: at(6.9, late) })).files).toBe(0);
    expect(await keysOf(user)).toEqual(['a', 'b', 'c', 'd']);
    expect((await deleteExtraFiles(server.db, server.storage, { now: at(7, late) })).files).toBe(2);
    await forget(user);
    await server.db.delete(files).where(eq(files.userId, user.id));
  });

  it('wait for the next run when the email service is down, and stop the deletion when it refuses one for good', async () => {
    const user = await overUser();
    await trackOverages(server.db, 12, NOW);
    const before = await overage(user);
    const down = await warn(inbox(() => new EmailRefusedError('down', 503)).mailer, at(-7, DATE));
    expect(down).toMatchObject({ sent: 0, refused: 0, error: expect.any(Error) });
    expect(await overage(user)).toEqual(before);

    const refused = await warn(inbox(() => new EmailRefusedError('bad address', 422)).mailer, at(-7, DATE));
    expect(refused).toEqual({ sent: 0, refused: 1 });
    expect(await overage(user)).toMatchObject({ warnings: 3, error: 'bad address' });
    expect(await deleteExtraFiles(server.db, server.storage, { now: at(30, DATE) })).toEqual({ accounts: 0, files: 0, bytes: 0 });
    expect(await keysOf(user)).toEqual(['a', 'b', 'c', 'd']);
    await forget(user);
    await server.db.delete(files).where(eq(files.userId, user.id));
  });

  it('say what happens and how to keep the files', () => {
    const email = overageEmail({ to: 'a@example.com', name: 'Asha', usedBytes: 5 * 1024 * MB, limitBytes: 100 * MB, deleteAfter: DATE, appURL: 'https://app.example' });
    expect(email.text).toBe(`Hi Asha,

Your paid plan has ended. Your files take up 5 GB, and the Free plan includes 100 MB.

We keep all of them until 14 December 2027. After that, your oldest uploads are deleted until the rest fit in 100 MB: about 4.9 GB of pictures, PDFs and audio. Deleted files can't be brought back.

Your written notes and flashcards are not affected.

To keep your files, go back to a plan with enough storage before then. Or delete the files you don't need, so the rest fit in 100 MB. Until 14 December 2027 you can open every file and save a copy.

https://app.example/account

You get this email because your files take up more storage than your plan includes.

StudyMeAI`);
  });
});

describe('deleting the extra files', () => {
  /** An account warned in time, its date come. */
  async function dueUser() {
    const user = await overUser();
    await trackOverages(server.db, 12, NOW);
    await warn(inbox().mailer, at(-7, DATE));
    return user;
  }
  const clear = async (user: User) => {
    await forget(user);
    await server.db.delete(files).where(eq(files.userId, user.id));
  };

  it('takes the oldest until the rest fit in Free, off the devices too, and leaves notes and other accounts alone', async () => {
    const user = await dueUser();
    const other = await newUser();
    await store(other, 'theirs', 2_000, -300);
    // `a` is on a flashcard as well, and the note it is in is the student's own writing.
    await sync(user, [
      { table: 'attachments', id: 'on-card', data: { id: 'on-card', card_id: 'c1', remote_key: `u/${user.id}/a`, deleted_at: null }, modifiedAt: at(-5).toISOString() },
      { table: 'notes', id: 'n1', data: { id: 'n1', body: 'My notes\n:::image a' }, modifiedAt: at(-5).toISOString() },
    ]);
    const { cursor } = await sync(user, []);

    expect((await deleteExtraFiles(server.db, server.storage, { now: at(-0.01, DATE) })).files).toBe(0);
    expect(await deleteExtraFiles(server.db, server.storage, { now: DATE })).toEqual({ accounts: 1, files: 2, bytes: 800 * KB });

    expect(await keysOf(user)).toEqual(['c', 'd']);
    expect([await server.storage.size(`u/${user.id}/a`), await server.storage.size(`u/${user.id}/b`)]).toEqual([null, null]);
    expect(await server.storage.size(`u/${user.id}/c`)).toBe(400 * KB);
    expect(await server.storage.size(`u/${other.id}/theirs`)).toBe(2_000 * KB);

    // The student's devices are told: each place the two files were shown, and nothing else.
    const news = (await sync(user, [], cursor)).changes;
    expect(news.map((c) => [c.id, c.table, c.data.deleted_at]).sort()).toEqual([
      ['a', 'note_attachments', DATE.toISOString()],
      ['b', 'note_attachments', DATE.toISOString()],
      ['on-card', 'attachments', DATE.toISOString()],
    ]);
    const [note] = await server.db.select().from(syncedRows).where(eq(syncedRows.rowId, 'n1'));
    expect(note.data).toEqual({ id: 'n1', body: 'My notes\n:::image a' });

    const log = await server.db.select().from(accountAuditLog).where(eq(accountAuditLog.userId, user.id));
    expect(log.filter((l) => l.event === 'storage.extra_files_deleted').map((l) => l.detail)).toEqual([{ files: 2, bytes: 800 * KB }]);

    // Back under: the next run lets the account go, and it can store again.
    expect((await deleteExtraFiles(server.db, server.storage, { now: at(1, DATE) })).files).toBe(0);
    expect((await trackOverages(server.db, 12, at(1, DATE))).cleared).toBe(1);
    await clear(user);
  });

  it('stops as soon as the student subscribes again or makes room, even before the next count', async () => {
    const back = await dueUser();
    await hadPlan(back, 'play', at(30, DATE));
    expect((await deleteExtraFiles(server.db, server.storage, { now: at(1, DATE) })).files).toBe(0);
    expect(await keysOf(back)).toEqual(['a', 'b', 'c', 'd']);
    await clear(back);

    const tidy = await dueUser();
    await server.db.delete(files).where(eq(files.key, `u/${tidy.id}/d`));
    await server.db.delete(files).where(eq(files.key, `u/${tidy.id}/c`));
    expect((await deleteExtraFiles(server.db, server.storage, { now: at(1, DATE) })).files).toBe(0);
    expect(await keysOf(tidy)).toEqual(['a', 'b']);
    await clear(tidy);
  });

  it('never deletes for an account that only had the first warnings', async () => {
    const user = await overUser();
    await trackOverages(server.db, 12, NOW);
    await warn(inbox().mailer, at(-30, DATE));
    expect((await deleteExtraFiles(server.db, server.storage, { now: at(5, DATE) })).files).toBe(0);
    expect(await keysOf(user)).toEqual(['a', 'b', 'c', 'd']);
    await clear(user);
  });

  it('keeps to both the date and the 7 days after the last email, when the date is changed by hand', async () => {
    const user = await dueUser();
    const moveTo = (date: Date) => server.db.update(storageOverages).set({ deleteAfter: date.toISOString() }).where(eq(storageOverages.userId, user.id));
    const deletedAt = async (now: Date) => (await deleteExtraFiles(server.db, server.storage, { now })).files;
    await moveTo(at(30, DATE));
    expect(await deletedAt(at(29, DATE))).toBe(0);
    await moveTo(at(-5, DATE));
    expect(await deletedAt(at(-1, DATE))).toBe(0);
    expect(await keysOf(user)).toEqual(['a', 'b', 'c', 'd']);
    expect(await deletedAt(DATE)).toBe(2);
    await clear(user);
  });

  it('does a few at a time, leaves files with their own expiry, and wins over a device with its clock ahead', async () => {
    const user = await newUser();
    await store(user, 'import-page', 300, -40, { attached: false, expires: true });
    for (const [i, id] of ['p', 'q', 'r'].entries()) await store(user, id, 500, -20 + i);
    await hadPlan(user);
    await trackOverages(server.db, 12, NOW);
    await warn(inbox().mailer, at(-7, DATE));
    await server.db.update(syncedRows).set({ modifiedAt: at(3, DATE).toISOString() }).where(eq(syncedRows.rowId, 'p'));

    expect((await deleteExtraFiles(server.db, server.storage, { now: DATE, limit: 1 })).files).toBe(1);
    expect(await keysOf(user)).toEqual(['import-page', 'q', 'r']);
    const [row] = await server.db.select().from(syncedRows).where(eq(syncedRows.rowId, 'p'));
    expect(row.data.deleted_at).toBe(DATE.toISOString());
    expect((await deleteExtraFiles(server.db, server.storage, { now: DATE, limit: 5 })).files).toBe(1);
    expect(await keysOf(user)).toEqual(['import-page', 'r']);
    await clear(user);
  });
});

describe('what the student is told', () => {
  it('is until when their files are kept, in the app and when an upload is refused', async () => {
    const user = await overUser();
    const mine = async () => ((await (await server.request('/api/plans/mine', { headers: { Cookie: user.cookie } })).json()) as { usage: { storage: unknown } }).usage.storage;
    const refused = async () =>
      ((await (await server.request('/api/files/uploads', { method: 'POST', headers: { Cookie: user.cookie }, body: JSON.stringify({ id: 'new', size: 10, mimeType: 'image/png' }) })).json()) as { error: string }).error;
    // These answer for the real clock, so the plan has to have ended by it.
    await server.db.update(subscriptions).set({ startsAt: '2026-01-01T00:00:00Z', endsAt: '2026-02-01T00:00:00Z' }).where(eq(subscriptions.userId, user.id));

    expect(await mine()).toEqual({ usedBytes: 1_624 * KB, limitBytes: MB });
    expect(await refused()).toContain('Everything you have is kept: delete files you no longer need');

    await trackOverages(server.db, 12, NOW);
    expect(await mine()).toEqual({ usedBytes: 1_624 * KB, limitBytes: MB, keptUntil: DATE.toISOString() });
    expect(await refused()).toBe(
      'Your files take up 1.6 MB, more than the 1 MB your Free plan includes, so nothing new can be stored. Everything you have is kept until 14 December 2027; ' +
        'after that, your oldest files are deleted until the rest fit. Delete files you no longer need to get back under 1 MB.',
    );

    // On a plan again: no date, before the next count too.
    await addSubscription(server.db, { userId: user.id, plan: 'starter', source: 'play', startsAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + DAY) });
    expect(await mine()).toEqual({ usedBytes: 1_624 * KB, limitBytes: 200 * MB });
  });

  it('follows STORAGE_KEEP_MONTHS: 12 by default, 0 for good, nothing too short for its warnings', () => {
    const months = (value?: string) => readEnv({ NODE_ENV: 'test', STORAGE_KEEP_MONTHS: value }).files.keepMonths;
    expect([months(), months(''), months('0'), months('6')]).toEqual([12, 12, 0, 6]);
    for (const bad of ['3', '-1', '2.5', '61', 'a year']) expect(() => months(bad)).toThrow(/STORAGE_KEEP_MONTHS/);
  });
});

describe('a plan with users on it (src/members)', () => {
  /**
   * A user `main` added to its plan, as POST /api/members adds one (that needs Pro or Pro Max by the real clock),
   * signed in by switching to them on main's device.
   */
  async function addedUser(main: User, name: string): Promise<User> {
    const id = randomUUID();
    await server.db.insert(users).values({ id, name, email: addedUserEmail(id), emailVerified: false });
    await server.db.insert(accountMembers).values({ memberId: id, ownerId: main.id });
    const res = await server.request('/api/auth/members/switch', { method: 'POST', headers: { Cookie: main.cookie }, body: JSON.stringify({ userId: id }) });
    expect(res.status).toBe(200);
    return { id, cookie: res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), email: addedUserEmail(id) };
  }

  it("counts the users' files with the main account's, and takes the oldest of anyone's, off their devices too", async () => {
    // Earlier tests' accounts out of the way: only this plan has files.
    await server.db.delete(storageOverages);
    await server.db.delete(files);
    const main = await newUser();
    const alex = await addedUser(main, 'Alex');
    // 1,200 KB on the plan, over Free's 1 MB, though each person's own files fit. Alex's is the oldest.
    await store(alex, 'alex-old', 300, -30);
    await store(main, 'main-1', 450, -20);
    await store(main, 'main-2', 450, -10);
    await hadPlan(main);
    const { cursor } = await sync(alex, []);

    await trackOverages(server.db, 12, NOW);
    expect(Date.parse((await overage(main))!.deleteAfter)).toBe(DATE.getTime());
    expect(await overage(alex)).toBeNull();
    // The warnings go to the main account only.
    const { sent, mailer } = inbox();
    await warn(mailer, at(-7, DATE));
    expect(sent.map((e) => e.to)).toEqual([main.email]);

    expect(await deleteExtraFiles(server.db, server.storage, { now: DATE })).toEqual({ accounts: 1, files: 1, bytes: 300 * KB });
    expect(await keysOf(alex)).toEqual([]);
    expect(await keysOf(main)).toEqual(['main-1', 'main-2']);
    expect(await server.storage.size(`u/${alex.id}/alex-old`)).toBeNull();
    expect((await sync(alex, [], cursor)).changes.map((c) => [c.id, c.table, c.data.deleted_at])).toEqual([['alex-old', 'note_attachments', DATE.toISOString()]]);
  });
});
