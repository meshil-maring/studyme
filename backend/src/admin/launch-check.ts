import { sql } from 'drizzle-orm';

import { STALE_HELD_MINUTES } from '../ai/credits.ts';
import { CUT_OFF_MESSAGE } from '../ai/model.ts';
import type { Db } from '../db/client.ts';
import { isNoSuchTable } from '../db/connection.ts';
import { isMainAccount } from '../members/household.ts';
import { currentPlans } from '../plans/service.ts';

// npm run launch:check (README "Launch check"): whether plans, AI credits and the free trial came up as
// they should on a database, for the staging rehearsal and right after the production deploy
// (docs/pilot-checklist.md). Reads only.

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'info';
export type LaunchCheck = { name: string; status: CheckStatus; detail: string };

/** One migration in drizzle/meta/_journal.json: its name, and its time, by which the server knows whether it ran. */
export type JournalEntry = { tag: string; when: number };

const n = (value: unknown) => Number(value ?? 0);
const count = (value: number, one: string, many = `${one}s`) => `${value.toLocaleString('en-US')} ${value === 1 ? one : many}`;

/**
 * What went wrong, from the error underneath: Drizzle's own message is only "Failed query: …", with the
 * database's or the connection's error as its `cause`.
 */
function reason(error: unknown): string {
  let e = error;
  for (let depth = 0; depth < 4 && e instanceof Error && e.cause instanceof Error; depth++) e = e.cause;
  return e instanceof Error ? e.message : String(e);
}

/** Runs one check; a table it reads that isn't there yet (or any other error) is a failure that says so. */
async function check(name: string, run: () => Promise<Omit<LaunchCheck, 'name'>>): Promise<LaunchCheck> {
  try {
    return { name, ...(await run()) };
  } catch (error) {
    const detail = isNoSuchTable(error) ? "can't check: a table it reads isn't in the database yet (see Migrations)" : `can't check: ${reason(error)}`;
    return { name, status: 'fail', detail };
  }
}

/** Which migrations ran, as the server judges it: those up to the newest one recorded. */
async function migrations(db: Db, journal: JournalEntry[]): Promise<Omit<LaunchCheck, 'name'>> {
  let applied = 0;
  let last = 0;
  try {
    const rows = await db.execute<{ applied: unknown; last: unknown }>(
      sql`select count(*) as applied, max(created_at) as last from drizzle.__drizzle_migrations`,
    );
    applied = n(rows.rows[0]?.applied);
    last = n(rows.rows[0]?.last);
  } catch (error) {
    if (!isNoSuchTable(error)) throw error;
  }
  const newest = journal.at(-1);
  if (applied === 0) return { status: 'fail', detail: `none of ${journal.length} applied: the server applies them when it starts` };
  const pending = journal.filter((m) => m.when > last);
  if (pending.length > 0) {
    return {
      status: 'fail',
      detail: `${count(pending.length, 'migration')} of ${journal.length} not applied yet (${pending[0].tag} onward): the server applies them when it starts`,
    };
  }
  if (newest && last > newest.when) {
    return { status: 'warn', detail: `the database has a migration newer than this code's last (${newest.tag}): it has met newer code than this` };
  }
  return { status: 'pass', detail: `${applied} of ${journal.length} applied (the last: ${newest?.tag ?? 'none'})` };
}

/**
 * The launch checks, in order: migrations, plans, free trials, AI credits held too long, and (for
 * information) the last day's AI requests and trial reminder emails. `journal` is the code's
 * migrations (drizzle/meta/_journal.json).
 */
export async function launchChecks(db: Db, { journal, now = new Date() }: { journal: JournalEntry[]; now?: Date }): Promise<LaunchCheck[]> {
  const at = now.toISOString();
  const dayAgo = new Date(now.getTime() - 86_400_000).toISOString();
  const staleBefore = new Date(now.getTime() - STALE_HELD_MINUTES * 60_000).toISOString();

  const checks: LaunchCheck[] = [];
  checks.push(await check('Migrations', () => migrations(db, journal)));

  checks.push(
    await check('Plans', async () => {
      const plans = await currentPlans(db);
      return { status: 'pass', detail: `${plans.map((p) => `${p.name} ${p.dailyCredits}`).join(', ')} AI credits a day` };
    }),
  );

  checks.push(
    await check('Free trials', async () => {
      const rows = await db.execute<{ users: unknown; had: unknown; running: unknown }>(sql`
        select count(*) as users,
          count(*) filter (where exists (select 1 from subscriptions s where s.user_id = u.id and s.source = 'trial')) as had,
          count(*) filter (where exists (
            select 1 from subscriptions s
            where s.user_id = u.id and s.source = 'trial' and s.revoked_at is null
              and s.starts_at <= ${at}::timestamptz and (s.ends_at is null or s.ends_at > ${at}::timestamptz)
          )) as running
        from "user" u where ${isMainAccount(sql`u.id`)}`);
      const users = n(rows.rows[0]?.users);
      const had = n(rows.rows[0]?.had);
      const running = n(rows.rows[0]?.running);
      if (users === 0) return { status: 'info', detail: 'no accounts yet' };
      const without = users - had;
      if (without === 0) return { status: 'pass', detail: `every account (${users.toLocaleString('en-US')}) has had its free trial; ${running.toLocaleString('en-US')} running now` };
      return {
        status: 'warn',
        detail:
          `${without.toLocaleString('en-US')} of ${count(users, 'account')} never had a free trial. The server starts them when it starts and every ` +
          'hour (none while TRIAL_DAYS is 0); if they stay, look for "Could not start free trials" in its log',
      };
    }),
  );

  checks.push(
    await check('AI credits', async () => {
      const rows = await db.execute<{ held: unknown; stale: unknown }>(sql`
        select count(*) as held, count(*) filter (where created_at < ${staleBefore}::timestamptz) as stale
        from credit_ledger where status = 'held'`);
      const held = n(rows.rows[0]?.held);
      const stale = n(rows.rows[0]?.stale);
      if (stale === 0) return { status: 'pass', detail: `no charge held for more than ${STALE_HELD_MINUTES} minutes (${held} being answered now)` };
      return {
        status: 'warn',
        detail:
          `${count(stale, 'charge')} held for more than ${STALE_HELD_MINUTES} minutes: the hourly sweep gives their credits back. ` +
          'If they keep coming, requests are getting stuck: look in the log',
      };
    }),
  );

  checks.push(
    await check('AI requests, last 24 hours', async () => {
      const rows = await db.execute<{ ok: unknown; failed: unknown; cut: unknown; kept: unknown }>(sql`
        select count(*) filter (where status = 'ok') as ok,
          count(*) filter (where status = 'error') as failed,
          count(*) filter (where status = 'error' and error = ${CUT_OFF_MESSAGE}) as cut,
          count(*) filter (where status = 'cached') as kept
        from ai_requests where created_at >= ${dayAgo}::timestamptz`);
      const r = rows.rows[0];
      return {
        status: 'info',
        detail: `${n(r?.ok)} answered, ${n(r?.failed)} failed (${n(r?.cut)} cut off), ${count(n(r?.kept), 'kept answer')}`,
      };
    }),
  );

  checks.push(
    await check('Trial reminder emails, last 24 hours', async () => {
      const rows = await db.execute<{ sent: unknown; refused: unknown }>(sql`
        select count(*) filter (where error is null) as sent, count(*) filter (where error is not null) as refused
        from subscription_emails where sent_at >= ${dayAgo}::timestamptz`);
      const r = rows.rows[0];
      return { status: 'info', detail: `${n(r?.sent)} sent, ${n(r?.refused)} refused for good (subscription_emails.error)` };
    }),
  );

  return checks;
}
