import { and, eq, sql } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { aiUsage } from '../db/schema.ts';

// The daily limit on in-app AI requests (AI_DAILY_LIMIT), counted per user per UTC day.
// A request is counted before the AI is asked, so two at once can't both slip past the limit,
// and given back if the AI fails.

export const today = (now = new Date()) => now.toISOString().slice(0, 10);

/** How many requests the user has made today. */
export async function usedToday(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ count: aiUsage.count })
    .from(aiUsage)
    .where(and(eq(aiUsage.userId, userId), eq(aiUsage.day, today())));
  return row?.count ?? 0;
}

/** Counts one request. False (and nothing counted) when the user already used `limit` today. */
export async function takeOne(db: Db, userId: string, limit: number): Promise<boolean> {
  if (limit <= 0) return false;
  const rows = await db
    .insert(aiUsage)
    .values({ userId, day: today(), count: 1 })
    .onConflictDoUpdate({
      target: [aiUsage.userId, aiUsage.day],
      set: { count: sql`${aiUsage.count} + 1` },
      setWhere: sql`${aiUsage.count} < ${limit}`,
    })
    .returning({ count: aiUsage.count });
  return rows.length > 0;
}

/** Gives back a request that failed, so it doesn't count. */
export async function giveBack(db: Db, userId: string): Promise<void> {
  await db
    .update(aiUsage)
    .set({ count: sql`greatest(${aiUsage.count} - 1, 0)` })
    .where(and(eq(aiUsage.userId, userId), eq(aiUsage.day, today())));
}
