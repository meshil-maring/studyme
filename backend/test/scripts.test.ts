import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { describe, expect, it } from 'vitest';

import type { Db } from '../src/db/client.ts';
import { MAIN_LAST, migrationsUpTo, schemaOf } from '../src/db/schema-check.ts';
import * as schema from '../src/db/schema.ts';
import { runNode } from './helpers.ts';

// Only the server brings the tables up to date. A script run on production's database before a deploy
// (docs/pilot-checklist.md B1, B2) would otherwise apply the new migrations there before the backup, or
// after B2's reset.

describe('scripts never bring the tables up to date', () => {
  it('every script opens the database with migrate: false', async () => {
    const folder = new URL('../scripts/', import.meta.url);
    const opens: { file: string; call: string }[] = [];
    for (const file of (await readdir(folder)).filter((name) => name.endsWith('.ts'))) {
      const text = await readFile(new URL(file, folder), 'utf8');
      for (const call of text.match(/openDatabase\([^;]*\);/g) ?? []) opens.push({ file, call });
    }
    expect(opens.map((o) => o.file).sort()).toEqual(['ai-caps.ts', 'ai-costs.ts', 'avatar-review.ts', 'credit-race.ts', 'launch-check.ts', 'schema-check.ts']);
    expect(opens.filter((o) => !o.call.includes('migrate: false'))).toEqual([]);
  });

  it("ai:costs and avatar:review work on a database main's migrations made, and leave its tables as they were", async () => {
    const folder = await mkdtemp(join(tmpdir(), 'studyme-scripts-'));
    const mainMigrations = migrationsUpTo(MAIN_LAST);
    try {
      const client = new PGlite(folder);
      const db = drizzle(client, { schema }) as unknown as Db;
      await migrate(db as never, { migrationsFolder: mainMigrations });
      await db.execute(sql`
        insert into "user" (id, name, email, email_verified, created_at, updated_at)
        values ('student', 'Student', 'student@example.com', true, now(), now())`);
      await db.execute(sql`
        insert into ai_requests (user_id, action, model, status, input_tokens, output_tokens, cost, duration_ms, created_at)
        values ('student', 'chat', 'some-model', 'ok', 100, 50, 0.0123, 900, now())`);
      const before = await schemaOf(db);
      await client.close();

      const database = { DATABASE_URL: folder, DATABASE_CA_CERT: '' };
      const costs = await runNode(['scripts/ai-costs.ts', '30'], database);
      expect(costs.output).toContain('student@example.com');
      expect(costs.output).toContain('Total over 30 days: $0.0123');
      expect(costs.output).not.toContain('Accounts deleted since');
      expect(costs.code).toBe(0);
      const review = await runNode(['scripts/avatar-review.ts'], database);
      expect(review.output).toContain('No profile photos are waiting for review.');
      expect(review.code).toBe(0);

      const again = new PGlite(folder);
      try {
        expect(await schemaOf(drizzle(again, { schema }) as unknown as Db)).toEqual(before);
      } finally {
        await again.close();
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
      await rm(mainMigrations, { recursive: true, force: true });
    }
  }, 120_000);
});
