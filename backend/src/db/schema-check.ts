import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import type { JournalEntry } from '../admin/launch-check.ts';
import type { Db } from './client.ts';
import * as schema from './schema.ts';

// Which migrations a database's tables match (npm run schema:check, docs/pilot-checklist.md B2): `main`'s,
// or this release's. It compares the database with new in-memory databases (PGlite) brought up to date
// with each set of migrations, and only reads the database it checks.

export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** The last migration on `main` (git show origin/main:backend/drizzle/meta/_journal.json). Move it on after the merge. */
export const MAIN_LAST = '0011_account';

type Journal = { entries: JournalEntry[] } & Record<string, unknown>;
const readJournal = (folder: string) => JSON.parse(readFileSync(join(folder, 'meta/_journal.json'), 'utf8')) as Journal;

/** This release's migrations, oldest first. */
export const journalEntries = (folder = MIGRATIONS_FOLDER): JournalEntry[] => readJournal(folder).entries;

/** A temporary migrations folder with the migrations up to `lastTag`, for migrate(). Remove it when done. */
export function migrationsUpTo(lastTag: string, from = MIGRATIONS_FOLDER): string {
  const journal = readJournal(from);
  const last = journal.entries.findIndex((e) => e.tag === lastTag);
  if (last < 0) throw new Error(`${lastTag} isn't in the journal`);
  const folder = mkdtempSync(join(tmpdir(), 'studyme-migrations-'));
  mkdirSync(join(folder, 'meta'));
  const entries = journal.entries.slice(0, last + 1);
  writeFileSync(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const { tag } of entries) copyFileSync(join(from, `${tag}.sql`), join(folder, `${tag}.sql`));
  return folder;
}

type Row = Record<string, unknown>;
export type Schema = Record<'columns' | 'indexes' | 'constraints' | 'security' | 'sequences' | 'migrations', Row[]>;

/** What migrations make: tables' columns, indexes, constraints, row-level security, sequences, and the migrations recorded. */
export async function schemaOf(target: Db): Promise<Schema> {
  const rows = async (query: ReturnType<typeof sql>) => (await target.execute(query)).rows as Row[];
  return {
    columns: await rows(sql`
      select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns
      where table_schema = 'public' order by table_name, column_name`),
    indexes: await rows(sql`select tablename, indexname, indexdef from pg_indexes where schemaname = 'public' order by tablename, indexname`),
    // NOT NULL shows here too, under a name made from the table's internal number: left out (the columns say it).
    constraints: await rows(sql`
      select table_name, constraint_name, constraint_type from information_schema.table_constraints
      where table_schema = 'public' and constraint_name not like '%_not_null' order by table_name, constraint_name`),
    security: await rows(sql`
      select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' order by c.relname`),
    sequences: await rows(sql`select sequence_name from information_schema.sequences where sequence_schema = 'public' order by sequence_name`),
    // As text: Postgres gives a bigint as a string, PGlite as a number.
    migrations: await rows(sql`select created_at::text as created_at from drizzle.__drizzle_migrations order by created_at`),
  };
}

/** The schema of a new in-memory database brought up to date with the migrations in `migrationsFolder`. */
export async function freshSchema(migrationsFolder: string): Promise<Schema> {
  const fresh = new PGlite();
  try {
    const freshDb = drizzle(fresh, { schema }) as unknown as Db;
    await migrate(freshDb as never, { migrationsFolder });
    return await schemaOf(freshDb);
  } finally {
    await fresh.close();
  }
}

/** One schema row in words. */
function describe(part: keyof Schema, row: Row, tags: Map<string, string>): string {
  switch (part) {
    case 'columns':
      return `column ${row.table_name}.${row.column_name} (${row.data_type}, ${row.is_nullable === 'YES' ? 'null allowed' : 'not null'}, default ${row.column_default ?? 'none'})`;
    case 'indexes':
      return `index ${row.indexname} on ${row.tablename}: ${row.indexdef}`;
    case 'constraints':
      return `${String(row.constraint_type).toLowerCase()} ${row.constraint_name} on ${row.table_name}`;
    case 'security':
      return `table ${row.relname}, row-level security ${row.relrowsecurity ? 'on' : 'off'}`;
    case 'sequences':
      return `sequence ${row.sequence_name}`;
    case 'migrations':
      return `migration record ${row.created_at} (${tags.get(String(row.created_at)) ?? 'no migration of this release has that time'})`;
  }
}

/** How `actual` differs from `expected`, one line each: "extra …" (only in actual) or "missing …". */
export function schemaDifferences(actual: Schema, expected: Schema, journal: JournalEntry[] = journalEntries()): string[] {
  const tags = new Map(journal.map((e) => [String(e.when), e.tag]));
  const lines: string[] = [];
  for (const part of Object.keys(expected) as (keyof Schema)[]) {
    const key = (row: Row) => JSON.stringify(row);
    const want = new Set(expected[part].map(key));
    const have = new Set(actual[part].map(key));
    for (const row of actual[part]) if (!want.has(key(row))) lines.push(`extra   ${describe(part, row, tags)}`);
    for (const row of expected[part]) if (!have.has(key(row))) lines.push(`missing ${describe(part, row, tags)}`);
  }
  return lines;
}

/** How a database differs from `main`'s migrations and from this release's: an empty list is a match. */
export async function compareWithReleases(target: Db): Promise<{ main: string[]; release: string[] }> {
  const actual = await schemaOf(target);
  const mainFolder = migrationsUpTo(MAIN_LAST);
  try {
    const journal = journalEntries();
    return {
      main: schemaDifferences(actual, await freshSchema(mainFolder), journal),
      release: schemaDifferences(actual, await freshSchema(MIGRATIONS_FOLDER), journal),
    };
  } finally {
    rmSync(mainFolder, { recursive: true, force: true });
  }
}
