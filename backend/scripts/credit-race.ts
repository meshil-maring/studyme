// Checks that AI credits hold up when requests come at the same moment, on a real Postgres database
// (docs/pilot-checklist.md, section 0). The tests can't: they run on PGlite, which has one connection.
// The races are in src/ai/credit-race.ts. It makes no AI request.
//
// It makes a few throwaway accounts (credit-race-…@example.invalid), charges them AI credits all at once,
// checks what was taken, and deletes them with all their rows. No other account is read or changed.
//
//   npm run credits:race -- --yes [--requests=8]
//
// It reads DATABASE_URL (and DATABASE_CA_CERT) from the environment only, never from .env, so it runs
// against the database it was pointed at on purpose: run it on the staging service, or set DATABASE_URL to
// the staging database's address for one command. It doesn't change the tables (no migrations): the
// server has to have started on that database once. Exits 0 when every check passed, 1 otherwise.

import { creditRace } from '../src/ai/credit-race.ts';
import { openDatabase } from '../src/db/client.ts';

const args = process.argv.slice(2);
const yes = args.includes('--yes');
const requestsArg = args.find((a) => a.startsWith('--requests='));
const requests = requestsArg ? Number(requestsArg.slice('--requests='.length)) : 8;
const unknown = args.filter((a) => a !== '--yes' && !a.startsWith('--requests='));

const url = process.env.DATABASE_URL ?? '';
if (unknown.length > 0 || !Number.isInteger(requests) || requests < 2 || requests > 9) {
  console.error('Usage: npm run credits:race -- --yes [--requests=2..9]');
  process.exit(1);
}
if (!/^postgres(ql)?:\/\//.test(url)) {
  console.error('DATABASE_URL must be set, in the environment, to the Postgres database to check (it is never read from .env).');
  process.exit(1);
}

// Where it will run, without the user name or password.
let where: string;
try {
  const parsed = new URL(url);
  where = `${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}${parsed.pathname}`;
} catch {
  console.error("DATABASE_URL isn't a database address that can be read.");
  process.exit(1);
}

if (!yes) {
  console.log(`This would check AI credits on ${where}: it makes a few throwaway accounts, charges them AI credits`);
  console.log('all at once, and deletes them. No other account is read or changed, and no AI request is made.');
  console.log('Run it again with --yes to go ahead.');
  process.exit(1);
}

console.log(`Checking AI credits on ${where}, ${requests} requests at once…`);
const { db, close } = await openDatabase(url, { caCertFile: process.env.DATABASE_CA_CERT || undefined, migrate: false });
let failed = true;
try {
  const report = await creditRace(db, { requests });
  console.log(`Throwaway accounts on ${report.plan} (${report.dailyCredits} AI credits a day).`);
  for (const check of report.checks) console.log(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name}: ${check.detail}`);
  if (report.leftOver.length > 0) {
    console.log(`Couldn't delete ${report.leftOver.length} throwaway account(s). Delete these user ids by hand: ${report.leftOver.join(', ')}`);
  }
  failed = report.checks.some((c) => !c.ok) || report.leftOver.length > 0;
  console.log(failed ? 'Something failed: see above.' : 'Every check passed.');
} catch (error) {
  // A failed query's own message is the SQL; the reason (no connection, a missing table) is its cause.
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : null;
  console.error('The check stopped:', cause ?? (error instanceof Error ? error.message : error));
  if (cause?.includes('does not exist')) console.error('Start the server on this database once first, so its tables are made.');
} finally {
  await close();
}
process.exit(failed ? 1 : 0);
