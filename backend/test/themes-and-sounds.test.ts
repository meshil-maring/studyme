import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Db } from '../src/db/client.ts';
import { MIGRATIONS_FOLDER, migrationsUpTo } from '../src/db/schema-check.ts';
import * as schema from '../src/db/schema.ts';

// Migration 0026_themes_and_sounds on a database that already has plans: themes, study music and
// background sounds go on every version of Starter and up, a version published before it included, and on
// none of Free's. Running it twice changes nothing, and the "To undo" SQL in its header takes them out.

const TAG = '0026_themes_and_sounds';
const FILE = readFileSync(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8');
const NEW = ['themes', 'study_music', 'background_sounds'];
const BEFORE: Record<string, string[]> = {
  free: [],
  starter: [],
  plus: ['learning_paths', 'memories', 'advanced_reminders'],
  pro: ['learning_paths', 'memories', 'advanced_reminders', 'advanced_ai'],
  pro_max: ['learning_paths', 'memories', 'advanced_reminders', 'advanced_ai'],
};

/** The migration's statements, without its header. */
const statements = FILE.split('--> statement-breakpoint')
  .map((part) => part.replace(/^--.*$/gm, '').trim())
  .filter(Boolean);

/** Its "To undo" SQL, without the record's DELETE (the upgrade test runs that part). */
const undo = (FILE.split(/\r?\n/).filter((line) => line.startsWith('--') && !line.startsWith('-->')).map((line) => line.slice(2).trim()).join(' ').split('To undo:')[1] ?? '').match(
  /\bUPDATE\b[^;]*;/g,
);

let folder: string;
let client: PGlite;
let db: Db;

/** Every version's features, as "plan v<version>". */
async function featuresByVersion(): Promise<Record<string, string[]>> {
  const rows = await db.execute<{ plan: string; version: number; features: string[] }>(sql`select plan, version, features from plan_versions order by plan, version`);
  return Object.fromEntries(rows.rows.map((r) => [`${r.plan} v${r.version}`, r.features]));
}

beforeAll(async () => {
  folder = migrationsUpTo('0025_offers');
  client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await migrate(db as never, { migrationsFolder: folder });
  // A second version of Free and Starter, published before the migration (a new price).
  await db.execute(sql`
    insert into plan_versions (plan, version, name, monthly_paise, annual_paise, daily_credits, mcp_writes_per_day, storage_mb, rollover_cap, ads, features, max_users, created_by)
    select plan, 2, name, monthly_paise + 100, annual_paise, daily_credits, mcp_writes_per_day, storage_mb, rollover_cap, ads, features, max_users, 'test'
    from plan_versions where plan in ('free', 'starter') and version = 1`);
  await migrate(db as never, { migrationsFolder: MIGRATIONS_FOLDER });
});
afterAll(async () => {
  await client.close();
  rmSync(folder, { recursive: true, force: true });
});

describe('0026_themes_and_sounds', () => {
  const after = {
    'free v1': [],
    'free v2': [],
    'starter v1': NEW,
    'starter v2': NEW,
    'plus v1': [...BEFORE.plus, ...NEW],
    'pro v1': [...BEFORE.pro, ...NEW],
    'pro_max v1': [...BEFORE.pro_max, ...NEW],
  };

  it('gives every version of Starter and up themes, study music and background sounds, and Free none', async () => {
    expect(await featuresByVersion()).toEqual(after);
  });

  it('changes nothing when it runs again', async () => {
    expect(statements).toHaveLength(3);
    for (const statement of statements) await db.execute(sql.raw(statement));
    expect(await featuresByVersion()).toEqual(after);
  });

  it('is undone by the UPDATE in its header, which leaves the other features as they were', async () => {
    expect(undo).toHaveLength(1);
    await db.execute(sql.raw(undo![0]));
    expect(await featuresByVersion()).toEqual({
      'free v1': [],
      'free v2': [],
      'starter v1': [],
      'starter v2': [],
      'plus v1': BEFORE.plus,
      'pro v1': BEFORE.pro,
      'pro_max v1': BEFORE.pro_max,
    });
  });
});
