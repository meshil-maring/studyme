import { and, eq, sql } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { aiUsage } from '../db/schema.ts';
import type { ModelUsage } from './model.ts';

// The daily allowance of AI tokens (AI_DAILY_TOKENS), counted per user per UTC day in ai_usage.count.
// A request costs what it actually used: small jobs (flashcards, explain) about 1, writing a note
// a few, planning a roadmap more (see tokenCost). One token is held before the AI is asked, so two
// requests at once can't both slip past the limit; the rest is charged once the answer is in, never
// past the limit; and a request that fails is given back.

/** The AI tokens a request costs: its model tokens (output counted 4×, the smart model `smartWeight`×) over `creditTokens`, at least 1. */
export function tokenCost(usage: ModelUsage | undefined, smart: boolean, config: { creditTokens: number; smartWeight: number }): number {
  if (!usage) return 1;
  const weighted = (usage.inputTokens + 4 * usage.outputTokens) * (smart ? config.smartWeight : 1);
  return Math.max(1, Math.ceil(weighted / config.creditTokens));
}

export const today = (now = new Date()) => now.toISOString().slice(0, 10);

/** How many AI tokens the user has spent today. */
export async function usedToday(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ count: aiUsage.count })
    .from(aiUsage)
    .where(and(eq(aiUsage.userId, userId), eq(aiUsage.day, today())));
  return row?.count ?? 0;
}

/** Holds one token for a request about to start. False (and nothing held) when none are left today. */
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

/** Charges the rest of a request's cost (after the one token held), never past `limit`. */
export async function charge(db: Db, userId: string, extra: number, limit: number): Promise<void> {
  if (extra <= 0) return;
  await db
    .update(aiUsage)
    .set({ count: sql`least(${aiUsage.count} + ${extra}, ${limit})` })
    .where(and(eq(aiUsage.userId, userId), eq(aiUsage.day, today())));
}

/** Gives back the token held for a request that failed, so it costs nothing. */
export async function giveBack(db: Db, userId: string): Promise<void> {
  await db
    .update(aiUsage)
    .set({ count: sql`greatest(${aiUsage.count} - 1, 0)` })
    .where(and(eq(aiUsage.userId, userId), eq(aiUsage.day, today())));
}
