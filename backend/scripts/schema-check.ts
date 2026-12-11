// Which migrations a database's tables match: `main`'s or this release's (docs/pilot-checklist.md B2).
// Before the deploy, production should match `main`; after it, this release. Prints MATCHES main,
// MATCHES this release, or MATCHES NEITHER with every difference from both; exits 1 on NEITHER.
//   npm run schema:check
// Uses the same DATABASE_URL as the server (.env), or one set in the terminal, which wins over .env.
// Only reads: it compares the database with new in-memory ones, and never brings its tables up to date.
import { openDatabase } from '../src/db/client.ts';
import { compareWithReleases, journalEntries, MAIN_LAST } from '../src/db/schema-check.ts';
import { readEnv } from '../src/env.ts';

/** Where the database is, without its password: host, port and name, or PGlite's folder. */
function whereIs(url: string): string {
  if (!/^postgres(ql)?:\/\//.test(url)) return url || './data/pglite';
  const u = new URL(url);
  return `${u.hostname}:${u.port || 5432}${u.pathname}`;
}

const env = readEnv();
const { db, close } = await openDatabase(env.databaseUrl, { caCertFile: env.databaseCaCert, migrate: false });
try {
  const { main, release } = await compareWithReleases(db);
  const last = journalEntries().at(-1)!.tag;
  console.log(`Schema check on ${whereIs(env.databaseUrl)}:`);
  if (main.length === 0) console.log(`MATCHES main: the tables are as main's migrations (to ${MAIN_LAST}) make them.`);
  else if (release.length === 0) console.log(`MATCHES this release: the tables are as its migrations (to ${last}) make them.`);
  else {
    console.log('MATCHES NEITHER main nor this release.');
    console.log(`\nDifferences from main (to ${MAIN_LAST}):`);
    for (const line of main) console.log(`  ${line}`);
    console.log(`\nDifferences from this release (to ${last}):`);
    for (const line of release) console.log(`  ${line}`);
    process.exitCode = 1;
  }
} finally {
  await close();
}
