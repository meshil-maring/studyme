// Whether plans, AI credits and the free trial came up as they should on a database (README "Launch
// check"): on staging during the rehearsal, and on production right after the deploy
// (docs/pilot-checklist.md). Prints one line a check: PASS, WARN, FAIL or INFO; exits 1 on a FAIL.
//   npm run launch:check
// Uses the same DATABASE_URL as the server (.env), or one set in the terminal, which wins over .env.
// Only reads: it doesn't bring the tables up to date (the server does that when it starts), and it
// makes no AI requests and sends no email.
import { readFileSync } from 'node:fs';

import { launchChecks, type JournalEntry } from '../src/admin/launch-check.ts';
import { openDatabase } from '../src/db/client.ts';
import { readEnv } from '../src/env.ts';

/** Where the database is, without its password: host, port and name, or PGlite's folder. */
function whereIs(url: string): string {
  if (!/^postgres(ql)?:\/\//.test(url)) return url || './data/pglite';
  const u = new URL(url);
  return `${u.hostname}:${u.port || 5432}${u.pathname}`;
}

const env = readEnv();
const journal = (JSON.parse(readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8')) as { entries: JournalEntry[] }).entries;
const { db, close } = await openDatabase(env.databaseUrl, { caCertFile: env.databaseCaCert, migrate: false });
try {
  const checks = await launchChecks(db, { journal });
  console.log(`Launch check on ${whereIs(env.databaseUrl)}:`);
  for (const c of checks) console.log(`${c.status.toUpperCase().padEnd(5)} ${c.name}: ${c.detail}`);
  if (checks.some((c) => c.status === 'fail')) process.exitCode = 1;
} finally {
  await close();
}
