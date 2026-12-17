// The admin dashboard's numbers (src/admin/pages.ts): how many accounts are on each plan and how they got it, how
// much each plan's accounts use, sign-ups and AI use day by day, free trials, plans paid for through Google Play,
// the list of accounts, and one account's use. Reads only.
//
// Every account counts once, on the plan it has now by planOf's rule (src/plans/service.ts), worked out here in SQL
// for all accounts at once (planNow). Days are India days (dayOf in src/ai/usage.ts): "today", "the last 7 days"
// and "the last 30 days" count today in. Dates come back as ISO text, made in SQL, so both database drivers give
// the same: Better Auth's own times (user, session) are timestamps without a time zone, in UTC.

import { sql, type SQL } from 'drizzle-orm';

import { aiCostByAccount } from '../ai/log.ts';
import type { Prices } from '../ai/pricing.ts';
import { addDays, dayOf } from '../ai/usage.ts';
import type { Db } from '../db/client.ts';
import { MB } from '../files/quota.ts';
import { holderOf, isMainAccount } from '../members/household.ts';
import { PLAN_IDS, type PlanId } from '../plans/catalog.ts';

/**
 * How an account has the plan it has now: a free trial, given by an admin, free days from an offer (src/offers), paid
 * for through Google Play, a licence tester's test purchase (the plan, but no money), or no subscription (Free).
 */
export type PlanKind = 'trial' | 'grant' | 'offer' | 'play' | 'test' | 'free';
export const PLAN_KINDS: readonly PlanKind[] = ['trial', 'grant', 'offer', 'play', 'test', 'free'];
export const isPlanKind = (value: unknown): value is PlanKind => PLAN_KINDS.includes(value as PlanKind);

/** The India days the dashboard looks back over, today included. */
export function windows(now = new Date()) {
  const today = dayOf(now);
  return { today, from7: addDays(today, -6), from30: addDays(today, -29) };
}

/** The moment an India day starts. */
export const indiaMidnight = (day: string) => new Date(`${day}T00:00:00+05:30`);

type Row = Record<string, unknown>;
const num = (value: unknown) => Number(value ?? 0);
const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
/** Micro-dollars from SQL: fractions rounded up, float noise not (as log.ts does). */
const microUp = (value: unknown) => Math.max(0, Math.ceil(num(value) - 1e-6));
const rowsOf = async (db: Db, query: SQL) => (await db.execute<Row>(query)).rows;

/** SQL: a timestamptz as ISO text in UTC ('2026-12-15T08:05:00.000Z'). */
const iso = (at: SQL) => sql`to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
/** SQL: a Better Auth time (a timestamp without a time zone, kept in UTC) as a timestamptz. */
const utc = (at: SQL) => sql`(${at} at time zone 'UTC')`;
/** SQL: a moment as a Better Auth time, to compare with one. */
const asUtc = (at: Date) => sql`(${at.toISOString()}::timestamptz at time zone 'UTC')`;
/** SQL: when an account last used a session (signing in, or the app's refresh, at most once a day). */
const sessionAt = sql`greatest(created_at, updated_at)`;

/**
 * The tables a query starts `with` for every main account's plan at `at`, by planOf's rule: of its subscriptions in
 * force, the highest plan, then the one that runs longest, then the newest; with none, Free's newest version.
 * `plan_now` has one row per account: the plan, its version and name, how the account has it (`kind`, a PlanKind),
 * when that ends, and the plan's AI credits a day and storage. Users a main account added to its plan (src/members)
 * have no row: they are on that account's plan, and their use counts as its (holderOf).
 */
export function planNow(at: Date): SQL {
  const moment = sql`${at.toISOString()}::timestamptz`;
  const rank = sql`array_position(array[${sql.join(
    PLAN_IDS.map((id) => sql`${id}`),
    sql`, `,
  )}]::text[], v.plan)`;
  return sql`best as (
      select distinct on (s.user_id) s.user_id, s.id as subscription_id, s.source, s.ends_at,
        v.plan, v.name, v.version, v.daily_credits, v.storage_mb
      from subscriptions s join plan_versions v on v.id = s.plan_version_id
      where s.revoked_at is null and s.starts_at <= ${moment} and (s.ends_at is null or s.ends_at > ${moment})
      order by s.user_id, ${rank} desc, s.ends_at desc nulls first, s.created_at desc
    ),
    free as (select name, version, daily_credits, storage_mb from plan_versions where plan = 'free' order by version desc limit 1),
    plan_now as (
      select u.id as user_id,
        coalesce(b.plan, 'free') as plan,
        case
          when b.source is null then 'free'
          when b.source = 'play' and exists (
            select 1 from play_purchases pp where pp.subscription_id = b.subscription_id and pp.test_purchase
          ) then 'test'
          else b.source
        end as kind,
        b.ends_at,
        coalesce(b.name, f.name) as plan_name,
        coalesce(b.version, f.version) as plan_version,
        coalesce(b.daily_credits, f.daily_credits) as daily_credits,
        coalesce(b.storage_mb, f.storage_mb) as storage_mb
      from "user" u left join best b on b.user_id = u.id left join free f on true
      where ${isMainAccount(sql`u.id`)}
    )`;
}

// --- the overview ----------------------------------------------------------------------------------------------

export type Activity = {
  /** Main accounts: users added to a plan (src/members) count as the account that added them, here and below. */
  accounts: number;
  /** Accounts made in the last 7 days. */
  new7: number;
  /** Accounts seen in the last 7 and 30 days: the app used their sign-in, or an AI app worked in their account. */
  active7: number;
  active30: number;
  /** Today: accounts that used AI, their answered requests and the AI credits taken. */
  aiToday: { accounts: number; requests: number; credits: number };
};

export async function activity(db: Db, now = new Date()): Promise<Activity> {
  const { today, from7, from30 } = windows(now);
  const since7 = indiaMidnight(from7);
  const since30 = indiaMidnight(from30);
  const [row] = await rowsOf(
    db,
    sql`with seen as (
        select ${holderOf(sql`session.user_id`)} as user_id, ${utc(sessionAt)} as at from session where ${sessionAt} >= ${asUtc(since30)}
        union all
        select ${holderOf(sql`mcp_audit_log.user_id`)}, created_at from mcp_audit_log where created_at >= ${since30.toISOString()}::timestamptz
      )
      select
        (select count(*) from "user" u where ${isMainAccount(sql`u.id`)}) as accounts,
        (select count(*) from "user" u where u.created_at >= ${asUtc(since7)} and ${isMainAccount(sql`u.id`)}) as new_7,
        (select count(distinct user_id) from seen where at >= ${since7.toISOString()}::timestamptz) as active_7,
        (select count(distinct user_id) from seen) as active_30,
        (select count(*) from ai_usage where day = ${today} and (count > 0 or credits > 0)) as ai_accounts,
        (select coalesce(sum(count), 0) from ai_usage where day = ${today}) as ai_requests,
        (select coalesce(sum(credits), 0) from ai_usage where day = ${today}) as ai_credits`,
  );
  return {
    accounts: num(row?.accounts),
    new7: num(row?.new_7),
    active7: num(row?.active_7),
    active30: num(row?.active_30),
    aiToday: { accounts: num(row?.ai_accounts), requests: num(row?.ai_requests), credits: num(row?.ai_credits) },
  };
}

/** One plan's accounts now, and how much they use. */
export type PlanUse = {
  plan: PlanId;
  /** Accounts on it now, and of them how many have it which way (`free`: everyone on Free). */
  accounts: number;
  kinds: Record<PlanKind, number>;
  /** Accounts seen in the last 7 days (as Activity says). */
  active7: number;
  /** Accounts that used AI in the last 7 days. */
  aiAccounts7: number;
  /** AI credits taken today, and the plan's AI credits a day for all its accounts together. */
  creditsToday: number;
  allowanceToday: number;
  /** Accounts that have used all of today's AI credits. */
  outToday: number;
  /** The last 30 days: AI credits taken, answered AI requests, what their AI really cost us (micro-dollars), and changes made by AI apps. */
  credits30: number;
  requests30: number;
  costMicroUsd30: number;
  changes30: number;
  /** Bytes stored, and the plan's storage for all its accounts together. */
  storedBytes: number;
  allowedBytes: number;
  /** Accounts using 80% or more of their storage, and of those, the ones over it. */
  nearlyFull: number;
  overStorage: number;
};

/** Every plan, cheapest first (ones nobody is on too), with its accounts now and their use. */
export async function useByPlan(db: Db, prices: Prices, now = new Date()): Promise<PlanUse[]> {
  const { today, from7, from30 } = windows(now);
  const since7 = indiaMidnight(from7);
  const rows = await rowsOf(
    db,
    sql`with ${planNow(now)}, ${aiCostByAccount(prices, indiaMidnight(from30))},
      seen_7 as (
        select ${holderOf(sql`session.user_id`)} as user_id from session where ${sessionAt} >= ${asUtc(since7)}
        union
        select ${holderOf(sql`mcp_audit_log.user_id`)} from mcp_audit_log where created_at >= ${since7.toISOString()}::timestamptz
      ),
      ai_today as (select user_id, credits from ai_usage where day = ${today}),
      ai_30 as (
        select user_id, sum(credits) as credits, sum(count) as requests,
          bool_or(day >= ${from7} and (count > 0 or credits > 0)) as used_7
        from ai_usage where day >= ${from30} group by user_id
      ),
      mcp_30 as (select user_id, sum(writes) as writes from mcp_usage where day >= ${from30} group by user_id),
      stored as (select ${holderOf(sql`files.user_id`)} as user_id, sum(size) as bytes from files group by 1)
      select p.plan,
        count(*) as accounts,
        count(*) filter (where p.kind = 'trial') as trial,
        count(*) filter (where p.kind = 'grant') as given,
        count(*) filter (where p.kind = 'offer') as offer,
        count(*) filter (where p.kind = 'play') as play,
        count(*) filter (where p.kind = 'test') as test,
        count(*) filter (where p.kind = 'free') as free,
        count(s7.user_id) as active_7,
        count(*) filter (where a.used_7) as ai_accounts_7,
        coalesce(sum(t.credits), 0) as credits_today,
        coalesce(sum(p.daily_credits), 0) as allowance_today,
        count(*) filter (where p.daily_credits > 0 and t.credits >= p.daily_credits) as out_today,
        coalesce(sum(a.credits), 0) as credits_30,
        coalesce(sum(a.requests), 0) as requests_30,
        coalesce(sum(c.micro), 0) as cost_30,
        coalesce(sum(m.writes), 0) as changes_30,
        coalesce(sum(st.bytes), 0) as stored,
        coalesce(sum(p.storage_mb::bigint * ${MB}::bigint), 0) as allowed,
        count(*) filter (where st.bytes * 5 >= p.storage_mb::bigint * ${MB}::bigint * 4) as nearly_full,
        count(*) filter (where st.bytes > p.storage_mb::bigint * ${MB}::bigint) as over_storage
      from plan_now p
      left join seen_7 s7 on s7.user_id = p.user_id
      left join ai_today t on t.user_id = p.user_id
      left join ai_30 a on a.user_id = p.user_id
      left join ai_cost c on c.user_id = p.user_id
      left join mcp_30 m on m.user_id = p.user_id
      left join stored st on st.user_id = p.user_id
      group by p.plan`,
  );
  return PLAN_IDS.map((plan) => {
    const r = rows.find((row) => row.plan === plan) ?? {};
    return {
      plan,
      accounts: num(r.accounts),
      kinds: { trial: num(r.trial), grant: num(r.given), offer: num(r.offer), play: num(r.play), test: num(r.test), free: num(r.free) },
      active7: num(r.active_7),
      aiAccounts7: num(r.ai_accounts_7),
      creditsToday: num(r.credits_today),
      allowanceToday: num(r.allowance_today),
      outToday: num(r.out_today),
      credits30: num(r.credits_30),
      requests30: num(r.requests_30),
      costMicroUsd30: microUp(r.cost_30),
      changes30: num(r.changes_30),
      storedBytes: num(r.stored),
      allowedBytes: num(r.allowed),
      nearlyFull: num(r.nearly_full),
      overStorage: num(r.over_storage),
    };
  });
}

export type ActivityDay = {
  /** An India day ('2026-12-15'). */
  day: string;
  /** Accounts made that day. */
  signUps: number;
  /** Accounts that used AI that day, their answered requests and the AI credits taken. */
  aiAccounts: number;
  aiRequests: number;
  aiCredits: number;
  /** Changes AI apps made that day. */
  changes: number;
};

/** Each of the last `days` India days, oldest first, today last, days with nothing included. */
export async function activityByDay(db: Db, now = new Date(), days = 30): Promise<ActivityDay[]> {
  const today = dayOf(now);
  const from = addDays(today, -(days - 1));
  const [signUps, ai, changes] = await Promise.all([
    rowsOf(
      db,
      sql`select to_char(u.created_at + interval '5 hours 30 minutes', 'YYYY-MM-DD') as day, count(*) as n
        from "user" u where u.created_at >= ${asUtc(indiaMidnight(from))} and ${isMainAccount(sql`u.id`)} group by 1`,
    ),
    rowsOf(
      db,
      sql`select day, count(*) filter (where count > 0 or credits > 0) as accounts, coalesce(sum(count), 0) as requests,
          coalesce(sum(credits), 0) as credits
        from ai_usage where day >= ${from} and day <= ${today} group by day`,
    ),
    rowsOf(db, sql`select day, coalesce(sum(writes), 0) as writes from mcp_usage where day >= ${from} and day <= ${today} group by day`),
  ]);
  const on = (rows: Row[], day: string) => rows.find((r) => r.day === day) ?? {};
  return Array.from({ length: days }, (_, i) => {
    const day = addDays(from, i);
    const a = on(ai, day);
    return {
      day,
      signUps: num(on(signUps, day).n),
      aiAccounts: num(a.accounts),
      aiRequests: num(a.requests),
      aiCredits: num(a.credits),
      changes: num(on(changes, day).writes),
    };
  });
}

/** Rewarded ads watched for AI credits on an India day (src/ads): how many, by how many accounts, and the credits given. */
export type AdRewardDay = { day: string; ads: number; accounts: number; credits: number };

/** Each of the last `days` India days, newest first, days with none included. */
export async function adRewardDays(db: Db, now = new Date(), days = 7): Promise<AdRewardDay[]> {
  const today = dayOf(now);
  const from = addDays(today, -(days - 1));
  const rows = await rowsOf(
    db,
    sql`select day, count(*) as ads, count(distinct user_id) as accounts, coalesce(sum(credits), 0) as credits
      from ad_rewards where day >= ${from} and day <= ${today} group by day`,
  );
  return Array.from({ length: days }, (_, i) => {
    const day = addDays(today, -i);
    const r = rows.find((row) => row.day === day) ?? {};
    return { day, ads: num(r.ads), accounts: num(r.accounts), credits: num(r.credits) };
  });
}

export type Trials = {
  /** Free trials running now, and of them the ones ending in the next 3 days. */
  running: number;
  endingSoon: number;
  /** Trials that ended in the last 30 days (ran out, or were ended early), and what those accounts are on now. */
  ended: number;
  endedNow: { paid: number; given: number; offer: number; test: number; free: number };
};

export async function trials(db: Db, now = new Date()): Promise<Trials> {
  const at = sql`${now.toISOString()}::timestamptz`;
  const soon = sql`${new Date(now.getTime() + 3 * 86_400_000).toISOString()}::timestamptz`;
  const monthAgo = sql`${new Date(now.getTime() - 30 * 86_400_000).toISOString()}::timestamptz`;
  const [row] = await rowsOf(
    db,
    sql`with ${planNow(now)},
      trial as (
        select user_id, starts_at, ends_at, revoked_at, least(revoked_at, ends_at) as ended_at
        from subscriptions where source = 'trial'
      ),
      ended as (select p.kind from trial t join plan_now p on p.user_id = t.user_id where t.ended_at <= ${at} and t.ended_at > ${monthAgo})
      select
        (select count(*) from trial where revoked_at is null and starts_at <= ${at} and ends_at > ${at}) as running,
        (select count(*) from trial where revoked_at is null and starts_at <= ${at} and ends_at > ${at} and ends_at <= ${soon}) as ending_soon,
        (select count(*) from ended) as ended,
        (select count(*) from ended where kind = 'play') as paid,
        (select count(*) from ended where kind = 'grant') as given,
        (select count(*) from ended where kind = 'offer') as offer,
        (select count(*) from ended where kind = 'test') as test,
        (select count(*) from ended where kind = 'free') as free`,
  );
  return {
    running: num(row?.running),
    endingSoon: num(row?.ending_soon),
    ended: num(row?.ended),
    endedNow: { paid: num(row?.paid), given: num(row?.given), offer: num(row?.offer), test: num(row?.test), free: num(row?.free) },
  };
}

export type PaidPlans = {
  /** Accounts paying through Google Play now (test purchases apart), by period, and whether they renew. */
  accounts: number;
  monthly: number;
  yearly: number;
  renewing: number;
  ending: number;
  /** Plans running on a licence tester's test purchase: no money. */
  tests: number;
  /** What the paid plans come to a month at the plans' list prices (a yearly one: a twelfth), in paise. */
  monthlyValuePaise: number;
};

export async function paidPlans(db: Db, now = new Date()): Promise<PaidPlans> {
  const at = sql`${now.toISOString()}::timestamptz`;
  const [row] = await rowsOf(
    db,
    sql`with paid as (
        select s.user_id, coalesce(pp.test_purchase, false) as test, pp.base_plan_id = 'yearly' as yearly,
          coalesce(pp.auto_renewing, false) as renewing, v.monthly_paise, v.annual_paise
        from subscriptions s
        join plan_versions v on v.id = s.plan_version_id
        left join play_purchases pp on pp.subscription_id = s.id
        where s.source = 'play' and s.revoked_at is null and s.starts_at <= ${at} and (s.ends_at is null or s.ends_at > ${at})
      )
      select
        count(distinct user_id) filter (where not test) as accounts,
        count(*) filter (where not test and not coalesce(yearly, false)) as monthly,
        count(*) filter (where not test and yearly) as yearly,
        count(*) filter (where not test and renewing) as renewing,
        count(*) filter (where not test and not renewing) as ending,
        count(*) filter (where test) as tests,
        coalesce(sum(case when yearly and annual_paise is not null then annual_paise / 12.0 else monthly_paise end) filter (where not test), 0) as value
      from paid`,
  );
  return {
    accounts: num(row?.accounts),
    monthly: num(row?.monthly),
    yearly: num(row?.yearly),
    renewing: num(row?.renewing),
    ending: num(row?.ending),
    tests: num(row?.tests),
    monthlyValuePaise: Math.round(num(row?.value)),
  };
}

/** Accounts on Free whose extra files are to be deleted (src/files/retention.ts), and the first date one can go. */
export async function extraFiles(db: Db): Promise<{ accounts: number; firstDeleteAfter: string | null }> {
  const [row] = await rowsOf(db, sql`select count(*) as accounts, ${iso(sql`min(delete_after)`)} as first from storage_overages`);
  return { accounts: num(row?.accounts), firstDeleteAfter: text(row?.first) };
}

// --- accounts ---------------------------------------------------------------------------------------------------

/** How the list of accounts can be sorted: newest first, last seen, or most used. */
export type AccountSort = 'joined' | 'seen' | 'ai' | 'storage' | 'changes';
export const ACCOUNT_SORTS: Record<AccountSort, string> = {
  joined: 'Newest',
  seen: 'Last seen',
  ai: 'Most AI credits, last 30 days',
  storage: 'Most storage',
  changes: "Most AI apps' changes, last 30 days",
};
export const isAccountSort = (value: unknown): value is AccountSort => typeof value === 'string' && Object.hasOwn(ACCOUNT_SORTS, value);

export type AccountFilter = {
  /** Part of the email or name, without case. */
  q?: string;
  plan?: PlanId | null;
  kind?: PlanKind | null;
  sort?: AccountSort;
  offset?: number;
  limit?: number;
};

export type AccountRow = {
  id: string;
  email: string;
  name: string;
  joinedAt: string;
  plan: PlanId;
  planName: string;
  planVersion: number;
  kind: PlanKind;
  /** When the plan's subscription ends; null on Free and for one given until it is ended. */
  endsAt: string | null;
  dailyCredits: number;
  storageMb: number;
  creditsToday: number;
  credits30: number;
  requests30: number;
  changes30: number;
  storedBytes: number;
  /** When the app last used their sign-in or an AI app worked in their account; null when never (or long ago). */
  seenAt: string | null;
};

const ORDER: Record<AccountSort, SQL> = {
  joined: sql`u.created_at desc`,
  seen: sql`seen.at desc nulls last`,
  ai: sql`credits_30 desc, requests_30 desc`,
  storage: sql`stored desc`,
  changes: sql`changes_30 desc`,
};

/** A page of accounts with their plan now and their use, and how many accounts the filter finds in all. */
export async function accountList(db: Db, filter: AccountFilter = {}, now = new Date()): Promise<{ rows: AccountRow[]; total: number }> {
  const { today, from30 } = windows(now);
  const { q = '', plan = null, kind = null, sort = 'joined', offset = 0, limit = 50 } = filter;
  const where: SQL[] = [sql`true`];
  const words = q.trim().toLowerCase();
  if (words) where.push(sql`(strpos(lower(u.email), ${words}) > 0 or strpos(lower(u.name), ${words}) > 0)`);
  if (plan) where.push(sql`p.plan = ${plan}`);
  if (kind) where.push(sql`p.kind = ${kind}`);
  const rows = await rowsOf(
    db,
    sql`with ${planNow(now)},
      ai_today as (select user_id, credits from ai_usage where day = ${today}),
      ai_30 as (select user_id, sum(credits) as credits, sum(count) as requests from ai_usage where day >= ${from30} group by user_id),
      mcp_30 as (select user_id, sum(writes) as writes from mcp_usage where day >= ${from30} group by user_id),
      stored as (select ${holderOf(sql`files.user_id`)} as user_id, sum(size) as bytes from files group by 1),
      seen as (
        select ${holderOf(sql`times.user_id`)} as user_id, max(at) as at from (
          select user_id, ${utc(sql`max(${sessionAt})`)} as at from session group by user_id
          union all
          select user_id, max(created_at) from mcp_audit_log group by user_id
        ) times group by 1
      )
      select u.id, u.email, u.name, ${iso(utc(sql`u.created_at`))} as joined_at,
        p.plan, p.kind, p.plan_name, p.plan_version, ${iso(sql`p.ends_at`)} as ends_at, p.daily_credits, p.storage_mb,
        coalesce(t.credits, 0) as credits_today,
        coalesce(a.credits, 0) as credits_30,
        coalesce(a.requests, 0) as requests_30,
        coalesce(m.writes, 0) as changes_30,
        coalesce(st.bytes, 0) as stored,
        ${iso(sql`seen.at`)} as seen_at,
        count(*) over () as total
      from "user" u
      join plan_now p on p.user_id = u.id
      left join ai_today t on t.user_id = u.id
      left join ai_30 a on a.user_id = u.id
      left join mcp_30 m on m.user_id = u.id
      left join stored st on st.user_id = u.id
      left join seen on seen.user_id = u.id
      where ${sql.join(where, sql` and `)}
      order by ${ORDER[sort]}, u.created_at desc, u.id
      limit ${limit} offset ${offset}`,
  );
  return {
    total: num(rows[0]?.total),
    rows: rows.map((r) => ({
      id: String(r.id),
      email: String(r.email),
      name: String(r.name),
      joinedAt: String(r.joined_at),
      plan: r.plan as PlanId,
      planName: String(r.plan_name),
      planVersion: num(r.plan_version),
      kind: r.kind as PlanKind,
      endsAt: text(r.ends_at),
      dailyCredits: num(r.daily_credits),
      storageMb: num(r.storage_mb),
      creditsToday: num(r.credits_today),
      credits30: num(r.credits_30),
      requests30: num(r.requests_30),
      changes30: num(r.changes_30),
      storedBytes: num(r.stored),
      seenAt: text(r.seen_at),
    })),
  };
}

/** The records the app syncs that the account page counts, in the order it lists them. */
export const KEPT_TABLES = ['notes', 'folders', 'decks', 'cards', 'quizzes', 'learning_paths', 'reminders', 'ai_chats'] as const;

export type AccountUse = {
  seenAt: string | null;
  /** Sessions not expired: devices and browsers signed in. */
  signedIn: number;
  /** AI apps (ChatGPT, Claude) the account let in. */
  aiApps: number;
  /** The last 30 days. */
  credits30: number;
  requests30: number;
  failed30: number;
  costMicroUsd30: number;
  changes30: number;
  files: number;
  storedBytes: number;
  /** Handwriting imports kept now (they go a while after they are saved or left). */
  imports: number;
  /** Records it keeps (not deleted), by the app's table name. */
  kept: Record<(typeof KEPT_TABLES)[number], number>;
  /** The last 30 days with any use, newest first. */
  days: { day: string; credits: number; requests: number; changes: number }[];
};

export async function accountUse(db: Db, prices: Prices, userId: string, now = new Date()): Promise<AccountUse> {
  const { from30 } = windows(now);
  const since30 = indiaMidnight(from30);
  const [summary, kept, days] = await Promise.all([
    rowsOf(
      db,
      sql`with ${aiCostByAccount(prices, since30)}
        select
          (select ${iso(sql`max(at)`)} from (
            select ${utc(sessionAt)} as at from session where user_id = ${userId}
            union all
            select created_at from mcp_audit_log where user_id = ${userId}
          ) times) as seen_at,
          (select count(*) from session where user_id = ${userId} and expires_at > ${asUtc(now)}) as signed_in,
          (select count(*) from oauth_consent where user_id = ${userId}) as ai_apps,
          (select coalesce(sum(credits), 0) from ai_usage where user_id = ${userId} and day >= ${from30}) as credits_30,
          (select coalesce(sum(count), 0) from ai_usage where user_id = ${userId} and day >= ${from30}) as requests_30,
          (select count(*) from ai_requests where user_id = ${userId} and status = 'error' and created_at >= ${since30.toISOString()}::timestamptz) as failed_30,
          (select coalesce(sum(micro), 0) from ai_cost where user_id = ${userId}) as cost_30,
          (select coalesce(sum(writes), 0) from mcp_usage where user_id = ${userId} and day >= ${from30}) as changes_30,
          (select count(*) from files where user_id = ${userId}) as files,
          (select coalesce(sum(size), 0) from files where user_id = ${userId}) as stored,
          (select count(*) from handwriting_imports where user_id = ${userId}) as imports`,
    ),
    rowsOf(
      db,
      sql`select table_name, count(*) as n from synced_rows
        where user_id = ${userId} and (data->>'deleted_at') is null group by table_name`,
    ),
    rowsOf(
      db,
      sql`select coalesce(a.day, m.day) as day, coalesce(a.credits, 0) as credits, coalesce(a.count, 0) as requests,
          coalesce(m.writes, 0) as changes
        from (select day, credits, count from ai_usage where user_id = ${userId} and day >= ${from30}) a
        full join (select day, writes from mcp_usage where user_id = ${userId} and day >= ${from30}) m on m.day = a.day
        where coalesce(a.credits, 0) > 0 or coalesce(a.count, 0) > 0 or coalesce(m.writes, 0) > 0
        order by 1 desc`,
    ),
  ]);
  const s = summary[0] ?? {};
  return {
    seenAt: text(s.seen_at),
    signedIn: num(s.signed_in),
    aiApps: num(s.ai_apps),
    credits30: num(s.credits_30),
    requests30: num(s.requests_30),
    failed30: num(s.failed_30),
    costMicroUsd30: microUp(s.cost_30),
    changes30: num(s.changes_30),
    files: num(s.files),
    storedBytes: num(s.stored),
    imports: num(s.imports),
    kept: Object.fromEntries(KEPT_TABLES.map((t) => [t, num(kept.find((r) => r.table_name === t)?.n)])) as AccountUse['kept'],
    days: days.map((d) => ({ day: String(d.day), credits: num(d.credits), requests: num(d.requests), changes: num(d.changes) })),
  };
}
