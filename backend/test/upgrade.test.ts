import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { hashPassword } from 'better-auth/crypto';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { launchChecks, type LaunchCheck } from '../src/admin/launch-check.ts';
import { addDays, dayOf } from '../src/ai/usage.ts';
import type { Db } from '../src/db/client.ts';
import { freshSchema, journalEntries, MAIN_LAST, MIGRATIONS_FOLDER, migrationsUpTo, schemaOf } from '../src/db/schema-check.ts';
import * as schema from '../src/db/schema.ts';
import { startMissingTrials } from '../src/plans/trial.ts';
import { createTestServer, flatPricing } from './helpers.ts';

// Deploying this branch, as it will happen to production: a database `main` brought up to date and
// students used, then this branch's migrations (0012 onward) and the server's first start (the trial
// sweep), then those students signing in again. The other tests start from an empty database with
// every migration; this one starts from rows written the way `main` writes them, in `main`'s columns.
// It shows the migrations keep every row, the new columns' defaults on old rows, the trials, and what
// an existing student's plan, storage and AI credits are on launch day and after the trial.
// No AI is asked: the model is a fake one.

type Server = Awaited<ReturnType<typeof createTestServer>>;

const MIGRATIONS = MIGRATIONS_FOLDER;
const JOURNAL = journalEntries();

const MB = 1024 * 1024;
const DAY = 86_400_000;
const NOW = new Date();
const TODAY = dayOf(NOW);
const PASSWORD = 'correct-horse-battery';
const named = (checks: LaunchCheck[], name: string) => checks.find((c) => c.name === name);

/**
 * The "To undo" SQL in a migration's header comment (docs/pilot-checklist.md, "Rolling back"), as
 * statements: what follows "To undo:", without the words around the SQL. A migration that only changes
 * rows (0026) is undone with an UPDATE.
 */
function undoOf(tag: string): string[] {
  const header = readFileSync(join(MIGRATIONS, `${tag}.sql`), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('--') && !line.startsWith('-->'))
    .map((line) => line.slice(2).trim())
    .join(' ');
  const from = header.indexOf('To undo:');
  return from < 0 ? [] : (header.slice(from).match(/\b(?:ALTER TABLE|DROP TABLE|DROP INDEX|DELETE FROM|UPDATE)\b[^;]*;/g) ?? []);
}

let folder: string;
let client: PGlite;
let db: Db;
let server: Server;
/** A student from before the deploy: a password, 150 MB of files, AI used today and yesterday. */
const reader = { id: 'old-reader', email: 'old-reader@example.com' };
const counts = () =>
  db.execute<{ users: unknown; files: unknown; usage: unknown; requests: unknown }>(sql`
    select (select count(*) from "user") as users, (select count(*) from files) as files,
      (select count(*) from ai_usage) as usage, (select count(*) from ai_requests) as requests`);

beforeAll(async () => {
  folder = migrationsUpTo(MAIN_LAST);
  client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await migrate(db as never, { migrationsFolder: folder });

  // What `main` left: its columns only (main's ai_usage has no credits, its ai_requests no country).
  const monthAgo = new Date(NOW.getTime() - 30 * DAY).toISOString();
  const hash = await hashPassword(PASSWORD);
  await db.execute(sql`
    insert into "user" (id, name, email, email_verified, created_at, updated_at) values
      (${reader.id}, 'Old Reader', ${reader.email}, true, ${monthAgo}, ${monthAgo}),
      ('old-quiet', 'Old Quiet', 'old-quiet@example.com', true, ${monthAgo}, ${monthAgo}),
      ('old-social', 'Old Social', 'old-social@example.com', true, ${monthAgo}, ${monthAgo})`);
  await db.execute(sql`
    insert into account (id, account_id, provider_id, user_id, password, created_at, updated_at) values
      ('acc-reader', ${reader.id}, 'credential', ${reader.id}, ${hash}, ${monthAgo}, ${monthAgo}),
      ('acc-quiet', 'old-quiet', 'credential', 'old-quiet', ${hash}, ${monthAgo}, ${monthAgo}),
      ('acc-social', 'google-123', 'google', 'old-social', null, ${monthAgo}, ${monthAgo})`);
  await db.execute(sql`
    insert into files (key, user_id, size, mime_type, created_at, uploaded_at) values
      ('old-reader/book.pdf', ${reader.id}, ${100 * MB}, 'application/pdf', ${monthAgo}, ${monthAgo}),
      ('old-reader/notes.pdf', ${reader.id}, ${50 * MB}, 'application/pdf', ${monthAgo}, ${monthAgo})`);
  // main counts requests by UTC day. For 18.5 hours of the day that is India's date too, and this is
  // that case: today's row is already there when the student's first charge after the deploy comes.
  await db.execute(sql`
    insert into ai_usage (user_id, day, count) values (${reader.id}, ${TODAY}, 4), (${reader.id}, ${addDays(TODAY, -1)}, 2)`);
  const hourAgo = new Date(NOW.getTime() - 60 * 60_000).toISOString();
  await db.execute(sql`
    insert into ai_requests (user_id, action, model, status, input_tokens, output_tokens, cost, duration_ms, error, created_at) values
      (${reader.id}, 'make_note', 'smart-model', 'ok', 900, 700, 0.012, 4000, null, ${hourAgo}),
      (${reader.id}, 'summarize', 'smart-model', 'error', 800, 0, null, 30000, 'The AI took too long.', ${hourAgo}),
      (${reader.id}, 'make_note', 'smart-model', 'cached', 0, 0, 0, 5, null, ${hourAgo})`);
});

afterAll(async () => {
  // The server closes the database; without one (a failure before it), close it here.
  await (server ? server.close() : client.close());
  rmSync(folder, { recursive: true, force: true });
});

describe("deploying this branch on a database main has used", () => {
  it("applies this branch's migrations on top, keeping every row and giving old rows the new columns' defaults", async () => {
    const before = (await counts()).rows[0];
    await migrate(db as never, { migrationsFolder: MIGRATIONS });
    expect((await counts()).rows[0]).toEqual(before);
    expect(before).toEqual({ users: 3, files: 2, usage: 2, requests: 3 });

    const usage = await db.execute<{ day: string; count: number; credits: number; micro_usd: unknown }>(
      sql`select day, count, credits, micro_usd from ai_usage where user_id = ${reader.id} order by day`,
    );
    expect(usage.rows.map((r) => ({ ...r, micro_usd: r.micro_usd === null ? null : Number(r.micro_usd) }))).toEqual([
      { day: addDays(TODAY, -1), count: 2, credits: 0, micro_usd: 0 },
      { day: TODAY, count: 4, credits: 0, micro_usd: 0 },
    ]);
    const requests = await db.execute<{ country: string | null; currency: string | null }>(sql`select country, currency from ai_requests`);
    expect(requests.rows).toEqual(Array(3).fill({ country: null, currency: null }));

    const checks = await launchChecks(db, { journal: JOURNAL, now: NOW });
    expect(named(checks, 'Migrations')).toMatchObject({ status: 'pass', detail: `${JOURNAL.length} of ${JOURNAL.length} applied (the last: ${JOURNAL.at(-1)!.tag})` });
    expect(named(checks, 'Plans')).toMatchObject({ status: 'pass' });
    expect(named(checks, 'Free trials')).toMatchObject({ status: 'warn', detail: expect.stringMatching(/^3 of 3 accounts never had a free trial\./) });

    // The server starts again (a redeploy): nothing more to apply, nothing changed.
    await migrate(db as never, { migrationsFolder: MIGRATIONS });
    expect((await counts()).rows[0]).toEqual(before);
  });

  it('starts a free trial for every existing account on the first start, once', async () => {
    expect(await startMissingTrials(db, 7, NOW)).toBe(3);
    expect(await startMissingTrials(db, 7, NOW)).toBe(0);

    const checks = await launchChecks(db, { journal: JOURNAL, now: NOW });
    expect(checks.map((c) => [c.name, c.status, c.detail])).toEqual([
      ['Migrations', 'pass', `${JOURNAL.length} of ${JOURNAL.length} applied (the last: ${JOURNAL.at(-1)!.tag})`],
      ['Plans', 'pass', 'Free 3, Starter 10, Plus 15, Pro 100, Pro Max 500 AI credits a day'],
      ['Free trials', 'pass', 'every account (3) has had its free trial; 3 running now'],
      ['AI credits', 'pass', 'no charge held for more than 30 minutes (0 being answered now)'],
      ['AI requests, last 24 hours', 'info', '1 answered, 1 failed (0 cut off), 1 kept answer'],
      ['Trial reminder emails, last 24 hours', 'info', '0 sent, 0 refused for good (subscription_emails.error)'],
    ]);
  });

  it("lets an existing student sign in with their old password: on Starter's trial, every file kept, a full day of credits", async () => {
    server = await createTestServer(
      { OPENROUTER_API_KEY: 'test-key', AI_MODEL: 'smart-model', AI_FAST_MODEL: 'fast-model', TRIAL_DAYS: '7' },
      {
        database: { db, close: () => client.close() },
        credits: flatPricing(2),
        aiModel: async (request) => ({ text: 'TITLE: The Water Cycle\n\n## Evaporation\nWater turns to vapour.', model: request.model }),
      },
    );
    const signIn = await server.request('/api/auth/sign-in/email', { method: 'POST', body: JSON.stringify({ email: reader.email, password: PASSWORD }) });
    expect(signIn.status).toBe(200);
    const cookie = signIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const get = async (path: string) => (await server.request(path, { headers: { Cookie: cookie } })).json() as Promise<Record<string, any>>;
    const post = (path: string, body: unknown) => server.request(path, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });

    const mine = await get('/api/plans/mine');
    expect(mine).toMatchObject({
      plan: { id: 'starter' },
      source: 'trial',
      endsAt: new Date(NOW.getTime() + 7 * DAY).toISOString(),
      usage: { storage: { usedBytes: 150 * MB, limitBytes: 200 * MB } },
    });
    // The requests main counted today don't take today's credits: they were made before credits existed.
    expect(mine.usage.ai).toMatchObject({ used: 0, limit: 10, left: 10 });

    // The first charge goes onto the row main wrote for today.
    const asked = await post('/api/ai/make_note', { topic: 'water cycle', length: 'short' });
    expect(asked.status).toBe(200);
    expect(((await asked.json()) as { usage: unknown }).usage).toMatchObject({ used: 2, left: 8, cost: 2 });
    const today = await db.execute<{ count: number; credits: number }>(sql`select count, credits from ai_usage where user_id = ${reader.id} and day = ${TODAY}`);
    expect(today.rows).toEqual([{ count: 5, credits: 2 }]);
  });

  it("puts them on Free when the trial ends: over Free's storage, every file still opens and nothing new is stored", async () => {
    // Seven days on: the trial has ended.
    await db.execute(sql`update subscriptions set ends_at = ${new Date(Date.now() - 60_000).toISOString()} where user_id = ${reader.id} and source = 'trial'`);
    const signIn = await server.request('/api/auth/sign-in/email', { method: 'POST', body: JSON.stringify({ email: reader.email, password: PASSWORD }) });
    const cookie = signIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const post = (path: string, body: unknown) => server.request(path, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });

    const mine = (await (await server.request('/api/plans/mine', { headers: { Cookie: cookie } })).json()) as Record<string, any>;
    expect(mine).toMatchObject({ plan: { id: 'free' }, source: 'free', usage: { storage: { usedBytes: 150 * MB, limitBytes: 100 * MB } } });

    const upload = await post('/api/files/uploads', { id: 'new', size: 100, mimeType: 'application/pdf' });
    expect(upload.status).toBe(413);
    expect(await upload.json()).toMatchObject({ code: 'storage_full' });
    const urls = (await (await post('/api/files/download-urls', { keys: ['old-reader/book.pdf', 'old-reader/notes.pdf'] })).json()) as { urls: Record<string, string> };
    expect(Object.keys(urls.urls).sort()).toEqual(['old-reader/book.pdf', 'old-reader/notes.pdf']);
    expect((await counts()).rows[0]).toMatchObject({ users: 3, files: 2 });
  });
});

describe('rolling back (docs/pilot-checklist.md, "Rolling back")', () => {
  /** This release's migrations, oldest first. */
  const since = JOURNAL.slice(JOURNAL.findIndex((e) => e.tag === MAIN_LAST) + 1);

  it('has, in each migration since main, the SQL to undo it, ending with taking out its record so it runs again', () => {
    expect(since.map((e) => e.tag)).toContain('0012_ai_credits');
    for (const { tag, when } of since) {
      const undo = undoOf(tag);
      expect(undo.length, tag).toBeGreaterThan(1);
      expect(undo.at(-1), tag).toBe(`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ${when};`);
    }
  });

  it("leaves, after each one's undo SQL newest first, main's tables exactly as main's migrations make them, and main's rows", async () => {
    await db.transaction(async (tx) => {
      for (const { tag } of [...since].reverse()) for (const statement of undoOf(tag)) await tx.execute(sql.raw(statement));
    });
    expect(await schemaOf(db)).toEqual(await freshSchema(folder));
    // The request the student made after the deploy is in main's log too.
    expect((await counts()).rows[0]).toEqual({ users: 3, files: 2, usage: 2, requests: 4 });
  });

  it('runs every migration again when this release is deployed again, and every account gets a new trial', async () => {
    await migrate(db as never, { migrationsFolder: MIGRATIONS });
    expect(await schemaOf(db)).toEqual(await freshSchema(MIGRATIONS));

    // The trials went with their table, so each account starts another.
    expect(await startMissingTrials(db, 7, NOW)).toBe(3);
    const checks = await launchChecks(db, { journal: JOURNAL, now: NOW });
    expect(checks.filter((c) => c.status === 'warn' || c.status === 'fail')).toEqual([]);

    const signIn = await server.request('/api/auth/sign-in/email', { method: 'POST', body: JSON.stringify({ email: reader.email, password: PASSWORD }) });
    const cookie = signIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const mine = (await (await server.request('/api/plans/mine', { headers: { Cookie: cookie } })).json()) as Record<string, any>;
    // Today's credits went with their column: a full day again.
    expect(mine).toMatchObject({ plan: { id: 'starter' }, source: 'trial', usage: { ai: { used: 0, left: 10 }, storage: { usedBytes: 150 * MB } } });
  });
});
