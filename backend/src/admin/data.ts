// What the admin pages read and write (src/admin/pages.ts), apart from the plan service's own functions.

import { and, desc, eq, gt, gte, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';

import { spendByDay, type DaySpend } from '../ai/log.ts';
import type { Prices } from '../ai/pricing.ts';
import { dayOf } from '../ai/usage.ts';
import type { Db } from '../db/client.ts';
import { adminActions, aiUsage, mcpUsage, planVersions, playPurchases, subscriptions, user } from '../db/schema.ts';
import { toPlan, type Plan } from '../plans/service.ts';

/** An admin as the pages know them: their account and its email. */
export type Admin = { id: string; email: string };

export type AdminAction = 'publish_plan' | 'grant_plan' | 'end_subscription';

/** Keeps what an admin did, with what changed and their note. */
export async function logAction(db: Db, admin: Admin, action: AdminAction, userId: string | null, details: Record<string, unknown>) {
  await db.insert(adminActions).values({ adminId: admin.id, adminEmail: admin.email, action, userId, details });
}

/** The newest admin actions (about one user, when given), newest first, with that user's email. */
export async function recentActions(db: Db, { userId, limit = 20 }: { userId?: string; limit?: number } = {}) {
  return db
    .select({
      action: adminActions.action,
      adminEmail: adminActions.adminEmail,
      userId: adminActions.userId,
      userEmail: user.email,
      details: adminActions.details,
      createdAt: adminActions.createdAt,
    })
    .from(adminActions)
    .leftJoin(user, eq(user.id, adminActions.userId))
    .where(userId ? eq(adminActions.userId, userId) : undefined)
    .orderBy(desc(adminActions.createdAt), desc(adminActions.id))
    .limit(limit);
}

const inForce = (at: string) =>
  and(isNull(subscriptions.revokedAt), lte(subscriptions.startsAt, at), or(isNull(subscriptions.endsAt), gt(subscriptions.endsAt, at)));

/** Subscriptions in force now, counted per plan version and source (trial, grant or play). */
export async function subscriptionCounts(db: Db, now = new Date()) {
  const rows = await db
    .select({
      plan: planVersions.plan,
      versionId: subscriptions.planVersionId,
      source: subscriptions.source,
      count: sql<number | string>`count(*)`,
    })
    .from(subscriptions)
    .innerJoin(planVersions, eq(planVersions.id, subscriptions.planVersionId))
    .where(inForce(now.toISOString()))
    .groupBy(planVersions.plan, subscriptions.planVersionId, subscriptions.source);
  return rows.map((row) => ({ ...row, count: Number(row.count) }));
}

/** How many accounts have a subscription in force now (the rest are on Free). */
export async function subscribedCount(db: Db, now = new Date()): Promise<number> {
  const [row] = await db
    .select({ count: sql<number | string>`count(distinct ${subscriptions.userId})` })
    .from(subscriptions)
    .where(inForce(now.toISOString()));
  return Number(row?.count ?? 0);
}

/** The user a subscription belongs to, or null when there is no such subscription. */
export async function subscriptionOwner(db: Db, id: string): Promise<string | null> {
  const [row] = await db.select({ userId: subscriptions.userId }).from(subscriptions).where(eq(subscriptions.id, id));
  return row?.userId ?? null;
}

/** How many accounts there are. */
export async function accountCount(db: Db): Promise<number> {
  const [row] = await db.select({ count: sql<number | string>`count(*)` }).from(user);
  return Number(row?.count ?? 0);
}

/** Every version of a plan, newest first, with who published it and why. */
export async function planHistory(db: Db, id: string): Promise<{ plan: Plan; createdAt: string; createdBy: string; note: string | null }[]> {
  const rows = await db.select().from(planVersions).where(eq(planVersions.plan, id)).orderBy(desc(planVersions.version));
  return rows.map((row) => ({ plan: toPlan(row), createdAt: row.createdAt, createdBy: row.createdBy, note: row.note }));
}

export type AiDay = {
  day: string;
  /** Accounts charged AI credits that day, their answered requests and the credits taken (ai_usage). */
  users: number;
  requests: number;
  credits: number;
} & Omit<DaySpend, 'day'>;

/**
 * AI per India day for the last `days` days, newest first. Accounts, requests and credits are what students
 * were charged. The cost is what every request really cost us, failed ones and profile-photo checks
 * included (spendByDay), priced like the AI ceiling's spend, so this month's days add up to it.
 */
export async function aiDays(db: Db, prices: Prices, days = 7, now = new Date()): Promise<AiDay[]> {
  const from = dayOf(new Date(now.getTime() - (days - 1) * 86_400_000));
  const [charged, spent] = await Promise.all([
    db
      .select({
        day: aiUsage.day,
        requests: sql<number | string>`coalesce(sum(${aiUsage.count}), 0)`,
        credits: sql<number | string>`coalesce(sum(${aiUsage.credits}), 0)`,
        users: sql<number | string>`count(*)`,
      })
      .from(aiUsage)
      .where(gte(aiUsage.day, from))
      .groupBy(aiUsage.day),
    spendByDay(db, new Date(`${from}T00:00:00+05:30`), prices),
  ]);
  const byDay = new Map<string, AiDay>();
  for (const r of charged) {
    byDay.set(r.day, { day: r.day, users: Number(r.users), requests: Number(r.requests), credits: Number(r.credits), microUsd: 0, failedMicroUsd: 0 });
  }
  // A day with only failed requests or photo checks has a cost and nothing charged.
  for (const s of spent) byDay.set(s.day, { ...(byDay.get(s.day) ?? { day: s.day, users: 0, requests: 0, credits: 0 }), ...s });
  return [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day));
}

/** Days flagged for too many changes by AI apps (src/mcp/quota.ts) in the last `days` days, newest first. */
export async function flaggedDays(db: Db, days = 30, now = new Date()) {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  return db
    .select({ userId: mcpUsage.userId, email: user.email, day: mcpUsage.day, writes: mcpUsage.writes, flaggedAt: mcpUsage.flaggedAt })
    .from(mcpUsage)
    .innerJoin(user, eq(user.id, mcpUsage.userId))
    .where(and(isNotNull(mcpUsage.flaggedAt), gte(mcpUsage.flaggedAt, since)))
    .orderBy(desc(mcpUsage.flaggedAt))
    .limit(100);
}

const accountColumns = { id: user.id, name: user.name, email: user.email, emailVerified: user.emailVerified, createdAt: user.createdAt };

/** An account by its id, or null. */
export async function accountById(db: Db, id: string) {
  const [row] = await db.select(accountColumns).from(user).where(eq(user.id, id));
  return row ?? null;
}

/** An account by its email, compared without case, or null. */
export async function accountByEmail(db: Db, email: string) {
  const [row] = await db.select(accountColumns).from(user).where(sql`lower(${user.email}) = ${email.trim().toLowerCase()}`);
  return row ?? null;
}

/** Every subscription of a user, ended and ended-early ones too, newest first, with its plan version. */
export async function allSubscriptions(db: Db, userId: string) {
  const rows = await db
    .select({
      id: subscriptions.id,
      source: subscriptions.source,
      startsAt: subscriptions.startsAt,
      endsAt: subscriptions.endsAt,
      revokedAt: subscriptions.revokedAt,
      version: planVersions,
      /** Its purchase on Google Play, for one paid for there. */
      purchase: { autoRenewing: playPurchases.autoRenewing, testPurchase: playPurchases.testPurchase },
    })
    .from(subscriptions)
    .innerJoin(planVersions, eq(planVersions.id, subscriptions.planVersionId))
    .leftJoin(playPurchases, eq(playPurchases.subscriptionId, subscriptions.id))
    .where(eq(subscriptions.userId, userId))
    .orderBy(desc(subscriptions.startsAt), desc(subscriptions.createdAt));
  return rows.map(({ version, ...row }) => ({ ...row, plan: toPlan(version) }));
}
