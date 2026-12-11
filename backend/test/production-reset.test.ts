import { readFile, rm } from 'node:fs/promises';

import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { launchChecks } from '../src/admin/launch-check.ts';
import type { Db } from '../src/db/client.ts';
import {
  compareWithReleases,
  freshSchema,
  journalEntries,
  MAIN_LAST,
  MIGRATIONS_FOLDER,
  migrationsUpTo,
  type Schema,
  schemaDifferences,
  schemaOf,
} from '../src/db/schema-check.ts';
import * as schema from '../src/db/schema.ts';
import { PLAN_IDS } from '../src/plans/catalog.ts';
import { startMissingTrials } from '../src/plans/trial.ts';

// Production's database on 2026-12-11 (docs/pilot-checklist.md B2): a local dev server pointed at it
// applied this branch's migrations 0012 to 0019 as they were written, an early draft of 0015 too, and
// plan_versions has no plans (they were added to 0013 after it had run there). This makes a database
// the same way, then runs B2's reset SQL exactly as the checklist has it, and deploys after it.
// It is about this one deploy: delete it when MAIN_LAST moves on after the merge.

const JOURNAL = journalEntries();
/** The early draft of 0015 that ran on production (see 0015_credit_ledger.sql). */
const DRAFT_0015 = 1796794037907;

const folders: string[] = [];
const clients: PGlite[] = [];
// What main's migrations make, and this release's, built once. Each case builds databases from the migrations,
// which in a full run, with every test file at once, can take longer than the usual 30 seconds.
let mainSchema: Schema;
let releaseSchema: Schema;
beforeAll(async () => {
  const main = migrationsUpTo(MAIN_LAST);
  folders.push(main);
  [mainSchema, releaseSchema] = await Promise.all([freshSchema(main), freshSchema(MIGRATIONS_FOLDER)]);
});
afterAll(async () => {
  for (const client of clients) await client.close();
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

/** A database as production's was: main's migrations and a student, then development's. */
async function asProductionWas(): Promise<Db> {
  const client = new PGlite();
  clients.push(client);
  const db = drizzle(client, { schema }) as unknown as Db;
  const main = migrationsUpTo(MAIN_LAST);
  const upTo0019 = migrationsUpTo('0019_ai_request_country');
  folders.push(main, upTo0019);
  await migrate(db as never, { migrationsFolder: main });
  await db.execute(sql`
    insert into "user" (id, name, email, email_verified, created_at, updated_at)
    values ('student', 'Student', 'student@example.com', true, now(), now())`);
  await db.execute(sql`
    insert into ai_requests (user_id, action, model, status, input_tokens, output_tokens, cost, duration_ms, created_at)
    values ('student', 'chat', 'some-model', 'ok', 100, 50, 0, 900, now())`);
  // Development, on the same database.
  await migrate(db as never, { migrationsFolder: upTo0019 });
  await db.execute(sql.raw(`insert into drizzle.__drizzle_migrations (hash, created_at) values ('draft-0015', ${DRAFT_0015})`));
  await db.execute(sql`delete from plan_versions`);
  await db.execute(sql`insert into credit_balances (user_id, rollover, rolled_through) values ('student', 0, '2026-12-01')`);
  await db.execute(sql`update ai_requests set currency = 'INR'`);
  return db;
}

/** The SQL block of checklist B2, as statements, as written there. */
async function checklistReset(): Promise<string[]> {
  // Line endings as Git checked it out (CRLF on Windows with core.autocrlf).
  const checklist = (await readFile(new URL('../docs/pilot-checklist.md', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  const b2 = checklist.slice(checklist.indexOf('**B2.'), checklist.indexOf('**B3.'));
  const blocks = [...b2.matchAll(/^ *```sql\n([\s\S]*?)^ *```$/gm)].map((m) => m[1]!);
  expect(blocks).toHaveLength(1);
  return blocks[0]!
    .split(/;\s*$/m)
    .map((s) => s.trim())
    .filter(Boolean);
}
const run = async (db: Db, statements: string[]) => {
  for (const statement of statements) await db.execute(sql.raw(statement));
};
const fromMain = async (db: Db) => schemaDifferences(await schemaOf(db), mainSchema, JOURNAL);
const fromRelease = async (db: Db) => schemaDifferences(await schemaOf(db), releaseSchema, JOURNAL);
const count = async (db: Db, table: string) => Number((await db.execute(sql.raw(`select count(*) as n from ${table}`))).rows[0]!.n);

describe("production's database as development left it (checklist B2)", () => {
  it('matches neither main nor this release, and deployed as it is, only 0020 runs and there are no plans', async () => {
    const db = await asProductionWas();
    const { main, release } = await compareWithReleases(db);
    expect(main).toContain('extra   column ai_usage.credits (integer, not null, default 0)');
    expect(main.some((line) => line.startsWith(`extra   migration record ${DRAFT_0015} (no migration`))).toBe(true);
    expect(release).toContain(`missing migration record ${JOURNAL.at(-1)!.when} (${JOURNAL.at(-1)!.tag})`);

    await migrate(db as never, { migrationsFolder: MIGRATIONS_FOLDER });
    expect(await count(db, 'plan_versions')).toBe(0);
    const checks = await launchChecks(db, { journal: JOURNAL });
    expect(checks.find((c) => c.name === 'Plans')?.status).toBe('fail');
  }, 90_000);

  it("is main's again after the checklist's reset, keeps main's rows, and the deploy then makes everything, plans included", async () => {
    const db = await asProductionWas();
    const reset = await checklistReset();
    expect(reset[0]).toBe('begin');
    expect(reset.at(-1)).toBe('commit');

    await run(db, reset);
    expect(await fromMain(db)).toEqual([]);
    expect([await count(db, '"user"'), await count(db, 'ai_requests')]).toEqual([1, 1]);
    // Run twice, it changes nothing.
    await run(db, reset);
    expect(await fromMain(db)).toEqual([]);

    // The deploy: the server brings the tables up to date, then starts every missing trial.
    await migrate(db as never, { migrationsFolder: MIGRATIONS_FOLDER });
    expect(await fromRelease(db)).toEqual([]);
    expect(await count(db, 'plan_versions')).toBe(PLAN_IDS.length);
    expect(await startMissingTrials(db, 7)).toBe(1);
    const checks = await launchChecks(db, { journal: JOURNAL });
    expect(checks.filter((c) => c.status === 'warn' || c.status === 'fail')).toEqual([]);
  }, 90_000);

  it('makes no change at all to a database still exactly as main made it', async () => {
    const client = new PGlite();
    clients.push(client);
    const db = drizzle(client, { schema }) as unknown as Db;
    const main = migrationsUpTo(MAIN_LAST);
    folders.push(main);
    await migrate(db as never, { migrationsFolder: main });
    await run(db, await checklistReset());
    expect(await fromMain(db)).toEqual([]);
  }, 90_000);
});
