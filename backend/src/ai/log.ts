import { createHash } from 'node:crypto';

import { and, eq, gte, lt, sql } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { aiCache, aiRequests } from '../db/schema.ts';
import type { ModelRequest, ModelUsage } from './model.ts';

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
};

/** Writes one request to the log. Never fails the request it describes. */
export async function logRequest(db: Db, record: RequestRecord): Promise<void> {
  try {
    await db.insert(aiRequests).values({
      userId: record.userId,
      action: record.action,
      model: record.model,
      status: record.status,
      inputTokens: record.usage?.inputTokens ?? 0,
      outputTokens: record.usage?.outputTokens ?? 0,
      cost: record.usage?.cost ?? null,
      durationMs: Math.round(record.durationMs),
      error: record.error?.slice(0, 500) ?? null,
    });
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
