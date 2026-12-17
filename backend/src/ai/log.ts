import { createHash } from 'node:crypto';

import { and, eq, gte, lt, sql, type SQL } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { aiCache, aiRequests } from '../db/schema.ts';
import { holderOf } from '../members/household.ts';
import { CURRENCY } from '../plans/catalog.ts';
import { CUT_OFF_MESSAGE, type ModelRequest, type ModelUsage, type PaidFailure } from './model.ts';
import { CREDIT_MICRO_USD, FALLBACK_PRICE, type Prices } from './pricing.ts';

// The AI request log (tokens, cost, outcome per request, never the student's text) and the
// answer cache for actions that allow it.

export type RequestRecord = {
  userId: string;
  action: string;
  model: string;
  status: 'ok' | 'cached' | 'error';
  usage?: ModelUsage;
  durationMs: number;
  error?: string;
  /** Earlier tries of it that were paid for but couldn't be used: each is logged as a failed request first. */
  earlier?: PaidFailure[];
};

/**
 * Writes one request to the log, after any earlier tries of it that were paid for. Never fails the
 * request it describes.
 *
 * Currency: what the student's plan is priced in, which is INR for every plan (CURRENCY). Country:
 * not known, so left empty. Both are meant to come from the student's Google Play purchase once
 * billing exists (docs/billing-design.md, "Country and currency").
 */
export async function logRequest(db: Db, record: RequestRecord): Promise<void> {
  const row = (status: RequestRecord['status'], usage: ModelUsage | undefined, model: string, durationMs: number, error: string | undefined) => ({
    userId: record.userId,
    action: record.action,
    model,
    status,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    cost: usage?.cost ?? null,
    durationMs: Math.round(durationMs),
    error: error?.slice(0, 500) ?? null,
    currency: CURRENCY,
  });
  try {
    await db
      .insert(aiRequests)
      .values([
        ...(record.earlier ?? []).map((tried) => row('error', tried.usage, tried.model ?? record.model, 0, tried.error)),
        row(record.status, record.usage, record.model, record.durationMs, record.error),
      ]);
  } catch (error) {
    console.error('Could not log an AI request:', error);
  }
}

/** The cache key for a request: everything that changes the answer. */
export function cacheKey(request: ModelRequest): string {
  const { model, maxTokens, json = false, messages } = request;
  return createHash('sha256').update(JSON.stringify({ model, maxTokens, json, messages })).digest('hex');
}

/** A kept answer to the same request by the same user, if it is newer than `hours`. */
export async function cachedAnswer(db: Db, userId: string, key: string, hours: number, now = new Date()): Promise<string | null> {
  if (hours <= 0) return null;
  const since = new Date(now.getTime() - hours * 3_600_000).toISOString();
  const [row] = await db
    .select({ answer: aiCache.answer })
    .from(aiCache)
    .where(and(eq(aiCache.userId, userId), eq(aiCache.key, key), gte(aiCache.createdAt, since)));
  return row?.answer ?? null;
}

/** Keeps an answer (replacing an older one for the same request). */
export async function keepAnswer(db: Db, userId: string, key: string, answer: string): Promise<void> {
  try {
    await db
      .insert(aiCache)
      .values({ userId, key, answer })
      .onConflictDoUpdate({ target: [aiCache.userId, aiCache.key], set: { answer, createdAt: sql`now()` } });
  } catch (error) {
    console.error('Could not keep an AI answer:', error);
  }
}

/** Removes kept answers older than `hours`; the server runs this every hour. */
export async function removeOldAnswers(db: Db, hours: number, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - Math.max(hours, 0) * 3_600_000).toISOString();
  const removed = await db.delete(aiCache).where(lt(aiCache.createdAt, before)).returning({ key: aiCache.key });
  return removed.length;
}

export type OutputTokens = {
  action: string;
  model: string;
  /** Answered requests. */
  requests: number;
  /** Their output tokens: the 50th and 99th percentile, and the most. Null when none was answered. */
  p50: number | null;
  p99: number | null;
  max: number | null;
  /**
   * Answers that stopped at their length limit (logged as errors with CUT_OFF_MESSAGE). They aren't in the
   * percentiles: the most they show is the limit, not what the answer needed.
   */
  cutOff: number;
};

/**
 * Output tokens of the answers each action got from each model since `since`, and how many were cut off,
 * for setting OUTPUT_CAPS (npm run ai:caps). An action and model with cut-off answers only is listed too.
 * Most requests first. Reads only.
 */
export async function outputTokensByAction(db: Db, since: Date): Promise<OutputTokens[]> {
  type Row = { action: string; model: string; requests: string | number; cutOff: string | number } & Record<'p50' | 'p99' | 'max', string | number | null>;
  const rows = await db.execute<Row>(sql`
    select action, model,
      count(*) filter (where status = 'ok') as requests,
      percentile_cont(0.5) within group (order by output_tokens) filter (where status = 'ok') as p50,
      percentile_cont(0.99) within group (order by output_tokens) filter (where status = 'ok') as p99,
      max(output_tokens) filter (where status = 'ok') as max,
      count(*) filter (where status = 'error') as "cutOff"
    from ai_requests
    where created_at >= ${since.toISOString()} and (status = 'ok' or (status = 'error' and error = ${CUT_OFF_MESSAGE}))
    group by action, model
    order by count(*) desc, action, model`);
  const tokens = (value: string | number | null) => (value === null ? null : Math.ceil(Number(value)));
  return rows.rows.map((r) => ({
    action: r.action,
    model: r.model,
    requests: Number(r.requests),
    p50: tokens(r.p50),
    p99: tokens(r.p99),
    max: tokens(r.max),
    cutOff: Number(r.cutOff),
  }));
}

/**
 * The share of an action's requests on a model that were cut off. Above 1%, its 99th percentile
 * understates what answers need: some never got to finish.
 */
export const cutOffShare = ({ requests, cutOff }: Pick<OutputTokens, 'requests' | 'cutOff'>) => (cutOff === 0 ? 0 : cutOff / (requests + cutOff));

/** A cap with room above the 99th percentile: 25% more, rounded up to the next 500 tokens. */
export const suggestedCap = (p99: number) => Math.max(500, Math.ceil((p99 * 1.25) / 500) * 500);

export type ActionCost = {
  action: string;
  model: string;
  /** Answered requests: 0 when every one failed (cut off, say), and then only `failed` has a cost. */
  requests: number;
  /** How many of them the provider reported a cost for; the others are priced from their tokens. */
  reported: number;
  /** What an answered request really cost us, in micro-dollars: on average, the 90th percentile, the most. Null with none answered. */
  mean: number | null;
  p90: number | null;
  max: number | null;
  /** The 99th percentile of their input tokens; null with none answered. */
  inputP99: number | null;
  /** How many had more input than one block, so cost more than one price (credit-prices.ts). */
  long: number;
  /** The blocks of input they count as, each request at least one. */
  blocks: number;
  /** What the answered requests cost us, all together, in micro-dollars. */
  total: number;
  /** What the failed ones cost us (the student got their credits back), in micro-dollars. */
  failed: number;
};

/** The `prices` table a query starts `with`: each model's price, in micro-dollars a token. */
function priceTable(prices: Prices) {
  const priceRows = Object.entries(prices).map(
    ([model, p]) =>
      sql`(${model}::text, ${p.input}::float8, ${p.output}::float8, ${p.longAbove ?? null}::float8, ${p.longInput ?? null}::float8, ${p.longOutput ?? null}::float8)`,
  );
  const rows =
    priceRows.length > 0
      ? sql`values ${sql.join(priceRows, sql`, `)}`
      : sql`select null::text, null::float8, null::float8, null::float8, null::float8, null::float8 where false`;
  return sql`prices(model, input, output, long_above, long_input, long_output) as (${rows})`;
}

/**
 * What a request `r` (an ai_requests row joined to its model's price `p`) really cost us, in micro-dollars:
 * what the provider reported, else its tokens at the model's price (FALLBACK_PRICE for a model without one).
 */
const costOf = () => sql`coalesce(r.cost * 1000000, case
          when p.long_above is not null and r.input_tokens > p.long_above
            then coalesce(p.long_input, p.input) * r.input_tokens + coalesce(p.long_output, p.output) * r.output_tokens
          else coalesce(p.input, ${FALLBACK_PRICE.input}::float8) * r.input_tokens + coalesce(p.output, ${FALLBACK_PRICE.output}::float8) * r.output_tokens
        end)`;

/** The India day ('2026-12-10') of a timestamp: UTC plus 5:30 all year (dayOf in usage.ts). */
const indiaDay = (at: SQL) => sql`to_char((${at} at time zone 'UTC') + interval '5 hours 30 minutes', 'YYYY-MM-DD')`;

/** The India day of `since`, from which deleted accounts' day totals (deleted_ai_spend) count. */
const dayOfSince = (since: Date) => indiaDay(sql`${since.toISOString()}::timestamptz`);

/**
 * The `prices` and `priced` tables a query over ai_requests starts `with`: each answered or failed
 * request since `since`, with what it really cost us in micro-dollars (`micro`, costOf).
 */
function pricedRequests(prices: Prices, since: Date) {
  return sql`${priceTable(prices)},
    priced as (
      select r.user_id, r.action, r.model, r.status, r.input_tokens, r.created_at, r.cost is not null as reported,
        ${costOf()} as micro
      from ai_requests r left join prices p on p.model = r.model
      where r.status in ('ok', 'error') and r.created_at >= ${since.toISOString()}
    )`;
}

/** Micro-dollars from SQL: fractions rounded up, float noise (300.00000000000006) not. */
const microUp = (value: string | number | null) => Math.max(0, Math.ceil(Number(value ?? 0) - 1e-6));

/**
 * What every request since `since` really cost us, answered and failed together, in micro-dollars,
 * priced as costByAction prices them, with deleted accounts' requests (deleted_ai_spend). Kept answers
 * cost nothing. Used for the AI ceiling (ceiling.ts). `since` is an India midnight: deleted accounts'
 * requests are kept as day totals, so they count from the whole of its day.
 */
export async function spentSince(db: Db, since: Date, prices: Prices): Promise<number> {
  const rows = await db.execute<{ micro: string | number | null }>(sql`
    with ${pricedRequests(prices, since)}
    select coalesce((select sum(micro) from priced), 0)
      + coalesce((select sum(micro_usd)::float8 from deleted_ai_spend where day >= ${dayOfSince(since)}), 0) as micro`);
  return microUp(rows.rows[0]?.micro ?? 0);
}

export type DaySpend = {
  /** An India day, as dayOf gives it ('2026-12-10'). */
  day: string;
  /** What the day's requests really cost us, failed ones included, in micro-dollars. */
  microUsd: number;
  /** Of that, what the failed ones cost. */
  failedMicroUsd: number;
};

/**
 * spentSince per India day, newest first: the admin overview's days, which therefore add up to the AI
 * ceiling's spend for the month. An India day is UTC plus 5:30 all year (dayOf in usage.ts).
 */
export async function spendByDay(db: Db, since: Date, prices: Prices): Promise<DaySpend[]> {
  const rows = await db.execute<{ day: string; micro: string | number | null; failed: string | number | null }>(sql`
    with ${pricedRequests(prices, since)},
    days as (
      select ${indiaDay(sql`created_at`)} as day,
        sum(micro) as micro,
        coalesce(sum(micro) filter (where status = 'error'), 0) as failed
      from priced
      group by 1
      union all
      select day, micro_usd::float8, failed_micro_usd::float8 from deleted_ai_spend where day >= ${dayOfSince(since)}
    )
    select day, coalesce(sum(micro), 0) as micro, coalesce(sum(failed), 0) as failed
    from days
    group by day
    order by day desc`);
  return rows.rows.map((r) => ({ day: r.day, microUsd: microUp(r.micro), failedMicroUsd: microUp(r.failed) }));
}

/**
 * The `ai_cost` table a query can start `with`, after tables of its own: what each account's requests since `since`
 * really cost us, failed ones included (`micro`), in micro-dollars, priced as spentSince prices them. For the admin
 * pages' AI cost per plan and per account (src/admin/stats.ts). Deleted accounts' requests aren't in it: they are
 * only day totals (deleted_ai_spend). A user added to a plan (src/members) counts as the main account that added
 * them, as their AI credits do.
 */
export function aiCostByAccount(prices: Prices, since: Date): SQL {
  return sql`${pricedRequests(prices, since)},
    ai_cost as (
      select ${holderOf(sql`priced.user_id`)} as user_id, sum(micro) as micro
      from priced
      group by 1
    )`;
}

/** What deleted accounts' requests cost from the India day of `since` on (deleted_ai_spend), in micro-dollars. */
export async function deletedSpendSince(db: Db, since: Date): Promise<number> {
  const rows = await db.execute<{ micro: string | number | null }>(sql`
    select coalesce(sum(micro_usd), 0) as micro from deleted_ai_spend where day >= ${dayOfSince(since)}`);
  return Number(rows.rows[0]?.micro ?? 0);
}

/**
 * Deletes a user's AI request log when their account is deleted (src/account/deletion.ts), first adding
 * what it cost to each India day's total in deleted_ai_spend, which holds nothing about the account: the
 * AI ceiling and the admin overview go on counting what the provider billed. Priced as spentSince prices
 * it, at today's prices. One statement, so the requests are counted either here or in ai_requests, once.
 */
export async function forgetRequests(db: Db, userId: string, prices: Prices): Promise<void> {
  await db.execute(sql`
    with ${priceTable(prices)},
    gone as (delete from ai_requests where user_id = ${userId} returning *),
    days as (
      select ${indiaDay(sql`r.created_at`)} as day,
        sum(${costOf()}) as micro,
        coalesce(sum(${costOf()}) filter (where r.status = 'error'), 0) as failed
      from gone r left join prices p on p.model = r.model
      where r.status in ('ok', 'error')
      group by 1
    )
    insert into deleted_ai_spend (day, micro_usd, failed_micro_usd)
    select day, greatest(0, ceil(micro - 0.000001))::bigint, greatest(0, ceil(failed - 0.000001))::bigint from days
    on conflict (day) do update set
      micro_usd = deleted_ai_spend.micro_usd + excluded.micro_usd,
      failed_micro_usd = deleted_ai_spend.failed_micro_usd + excluded.failed_micro_usd`);
}

/**
 * What each action really cost us on each model since `since`, for setting prices in AI credits
 * (npm run ai:caps), priced as pricedRequests says. Dearest first, and an action that only failed on
 * a model last (with `requests` 0), so it isn't left out. Reads only.
 */
export async function costByAction(db: Db, since: Date, prices: Prices, blockTokens: number): Promise<ActionCost[]> {
  const rows = await db.execute<Record<'action' | 'model', string> & Record<Exclude<keyof ActionCost, 'action' | 'model'>, string | number | null>>(sql`
    with ${pricedRequests(prices, since)}
    select action, model,
      count(*) filter (where status = 'ok') as requests,
      count(*) filter (where status = 'ok' and reported) as reported,
      avg(micro) filter (where status = 'ok') as mean,
      percentile_cont(0.9) within group (order by micro) filter (where status = 'ok') as p90,
      max(micro) filter (where status = 'ok') as max,
      percentile_cont(0.99) within group (order by input_tokens) filter (where status = 'ok') as "inputP99",
      count(*) filter (where status = 'ok' and input_tokens > ${blockTokens}) as long,
      coalesce(sum(greatest(1, ceil(input_tokens::numeric / ${blockTokens}))) filter (where status = 'ok'), 0) as blocks,
      coalesce(sum(micro) filter (where status = 'ok'), 0) as total,
      coalesce(sum(micro) filter (where status = 'error'), 0) as failed
    from priced
    group by action, model
    order by total desc, failed desc, action, model`);
  const up = microUp;
  /** Null stays null: there was nothing answered to measure. */
  const upOrNull = (value: string | number | null) => (value === null ? null : up(value));
  return rows.rows.map((r) => ({
    action: r.action,
    model: r.model,
    requests: Number(r.requests),
    reported: Number(r.reported),
    mean: upOrNull(r.mean),
    p90: upOrNull(r.p90),
    max: upOrNull(r.max),
    inputP99: upOrNull(r.inputP99),
    long: Number(r.long),
    blocks: Number(r.blocks),
    total: up(r.total),
    failed: up(r.failed),
  }));
}

/**
 * A price in AI credits (a whole number, at least 1) that covers what an action really cost us on a
 * model at $0.0003 a credit: its answered and failed requests together, spread over the blocks of
 * input the answered ones were charged for.
 */
export const suggestedCredits = (cost: Pick<ActionCost, 'total' | 'failed' | 'blocks'>) =>
  Math.max(1, Math.ceil((cost.total + cost.failed) / (CREDIT_MICRO_USD * Math.max(cost.blocks, 1)) - 1e-9));

export type UserSpend = {
  userId: string;
  email: string | null;
  requests: number;
  cached: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  /** US dollars; requests whose cost wasn't reported count as 0. */
  cost: number;
};

/** AI spend per user since `since`, most expensive first (npm run ai:costs). */
export async function spendByUser(db: Db, since: Date): Promise<UserSpend[]> {
  const rows = await db.execute<{
    user_id: string;
    email: string | null;
    requests: string | number;
    cached: string | number;
    failed: string | number;
    input_tokens: string | number;
    output_tokens: string | number;
    cost: string | number;
  }>(sql`
    select r.user_id, u.email,
      count(*) filter (where r.status = 'ok') as requests,
      count(*) filter (where r.status = 'cached') as cached,
      count(*) filter (where r.status = 'error') as failed,
      coalesce(sum(r.input_tokens), 0) as input_tokens,
      coalesce(sum(r.output_tokens), 0) as output_tokens,
      coalesce(sum(r.cost), 0) as cost
    from ai_requests r left join "user" u on u.id = r.user_id
    where r.created_at >= ${since.toISOString()}
    group by r.user_id, u.email
    order by cost desc, requests desc`);
  return rows.rows.map((r) => ({
    userId: r.user_id,
    email: r.email,
    requests: Number(r.requests),
    cached: Number(r.cached),
    failed: Number(r.failed),
    inputTokens: Number(r.input_tokens),
    outputTokens: Number(r.output_tokens),
    cost: Number(r.cost),
  }));
}
