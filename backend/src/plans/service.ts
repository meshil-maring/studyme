import { randomUUID } from 'node:crypto';

import { and, desc, eq, gt, isNull, lte, or, sql, type SQL } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { isNoSuchTable } from '../db/connection.ts';
import { planVersions, subscriptions } from '../db/schema.ts';
import { holderOf } from '../members/household.ts';
import { FEATURES, isPlanId, LAUNCH_PLANS, PLAN_IDS, termsProblem, type Feature, type PAID_SOURCES, type PlanId, type PlanTerms } from './catalog.ts';

// Which plan each user has. A user's plan is their best subscription in force (a free trial, a plan given
// by hand, free days from an offer: src/offers, or one paid for through Google Play: src/billing), else Free. A subscription keeps the plan
// version it started with however the plan changes later; everyone on Free gets Free's newest version.
// A user a main account added (src/members) has the main account's plan: subscriptions are only ever
// the main account's, so every lookup here goes by the plan holder.

/** One version of a plan: its terms, which plan and version it is, and its place in the list (Free = 0). */
export type Plan = PlanTerms & { id: PlanId; rank: number; version: number; versionId: number };

/** trial | grant (given by an admin) | offer (free days from an offer, src/offers) | play (paid for through Google Play). */
export type SubscriptionSource = 'trial' | 'grant' | 'offer' | (typeof PAID_SOURCES)[number];

export type UserPlan = {
  plan: Plan;
  /** 'free' when no subscription is in force. */
  source: 'free' | SubscriptionSource;
  subscriptionId: string | null;
  /** When the subscription ends (ISO); null on Free and for one given until revoked. */
  endsAt: string | null;
};

/** Terms that can't be sold (the message says why). */
export class PlanTermsError extends Error {}

type VersionRow = typeof planVersions.$inferSelect;

/** A plan_versions row as a Plan. */
export function toPlan(row: VersionRow): Plan {
  if (!isPlanId(row.plan)) throw new Error(`plan_versions row ${row.id} is for an unknown plan: ${row.plan}`);
  return {
    id: row.plan,
    rank: PLAN_IDS.indexOf(row.plan),
    version: row.version,
    versionId: row.id,
    name: row.name,
    monthlyPaise: row.monthlyPaise,
    annualPaise: row.annualPaise,
    dailyCredits: row.dailyCredits,
    mcpWritesPerDay: row.mcpWritesPerDay,
    storageMb: row.storageMb,
    rolloverCap: row.rolloverCap,
    ads: row.ads,
    // A feature this code doesn't know is left out rather than passed on.
    features: row.features.filter((f): f is Feature => (FEATURES as readonly string[]).includes(f)),
    maxUsers: row.maxUsers,
  };
}

const missing = (id: PlanId) => new Error(`The plan "${id}" has no version in plan_versions (migration 0013 puts them in).`);

/** The newest version of every plan, cheapest first. */
export async function currentPlans(db: Db): Promise<Plan[]> {
  const rows = await db.select().from(planVersions).orderBy(desc(planVersions.version));
  return PLAN_IDS.map((id) => {
    const row = rows.find((r) => r.plan === id);
    if (!row) throw missing(id);
    return toPlan(row);
  });
}

/**
 * Each plan's newest terms, cheapest first, for a report that may read a database from before plans
 * (npm run ai:caps on production before migration 0013 is deployed): there, the launch plans, which
 * 0013 puts in. `fromDatabase` says which.
 */
export async function plansForReport(db: Db): Promise<{ plans: (PlanTerms & { id: PlanId })[]; fromDatabase: boolean }> {
  try {
    return { plans: await currentPlans(db), fromDatabase: true };
  } catch (error) {
    if (!isNoSuchTable(error)) throw error;
    return { plans: PLAN_IDS.map((id) => ({ id, ...LAUNCH_PLANS[id] })), fromDatabase: false };
  }
}

/** The newest version of one plan. */
export async function currentPlan(db: Db, id: PlanId): Promise<Plan> {
  const [row] = await db.select().from(planVersions).where(eq(planVersions.plan, id)).orderBy(desc(planVersions.version)).limit(1);
  if (!row) throw missing(id);
  return toPlan(row);
}

/** A subscription that wasn't revoked, with its plan version. */
export type SubscriptionRow = {
  id: string;
  source: string;
  startsAt: string;
  endsAt: string | null;
  createdAt: string;
  version: VersionRow;
};

const subscriptionColumns = {
  id: subscriptions.id,
  source: subscriptions.source,
  startsAt: subscriptions.startsAt,
  endsAt: subscriptions.endsAt,
  createdAt: subscriptions.createdAt,
  version: planVersions,
};

/** Of subscriptions in force: the highest plan, then the one that runs longest, then the newest. */
function best(rows: SubscriptionRow[]) {
  return rows
    .map((row) => ({ ...row, plan: toPlan(row.version), ends: row.endsAt ? Date.parse(row.endsAt) : Infinity }))
    .sort((a, b) => b.plan.rank - a.plan.rank || b.ends - a.ends || Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
}

/**
 * The plan a user has at `now`. Of their subscriptions in force (started, not ended, not revoked): the
 * highest plan, then the one that runs longest. None in force: Free, on its newest version. For a user a
 * main account added, the main account's plan.
 */
export async function planOf(db: Db, userId: string, now = new Date()): Promise<UserPlan> {
  const at = now.toISOString();
  const rows = await db
    .select(subscriptionColumns)
    .from(subscriptions)
    .innerJoin(planVersions, eq(planVersions.id, subscriptions.planVersionId))
    .where(
      and(
        eq(subscriptions.userId, holderOf(userId)),
        isNull(subscriptions.revokedAt),
        lte(subscriptions.startsAt, at),
        or(isNull(subscriptions.endsAt), gt(subscriptions.endsAt, at)),
      ),
    );
  const found = best(rows);
  if (!found) return { plan: await currentPlan(db, 'free'), source: 'free', subscriptionId: null, endsAt: null };
  return {
    plan: found.plan,
    source: found.source as SubscriptionSource,
    subscriptionId: found.id,
    endsAt: found.endsAt ? new Date(found.endsAt).toISOString() : null,
  };
}

/** SQL for "this user has a subscription in force at `at`" (planOf's rule, by the plan holder), so is not on Free. */
export const planInForce = (userId: SQL, at: string): SQL => sql`EXISTS (
  SELECT 1 FROM subscriptions s
   WHERE s.user_id = ${holderOf(userId)} AND s.revoked_at IS NULL AND s.starts_at <= ${at}::timestamptz
     AND (s.ends_at IS NULL OR s.ends_at > ${at}::timestamptz))`;

/**
 * Every subscription of a user that wasn't revoked, with its plan version: for their plan on days gone by.
 * For a user a main account added, the main account's.
 */
export async function subscriptionHistory(db: Db, userId: string): Promise<SubscriptionRow[]> {
  return db
    .select(subscriptionColumns)
    .from(subscriptions)
    .innerJoin(planVersions, eq(planVersions.id, subscriptions.planVersionId))
    .where(and(eq(subscriptions.userId, holderOf(userId)), isNull(subscriptions.revokedAt)));
}

/** The plan `history` (subscriptionHistory) gave the user at `at`, by planOf's rules; null when it was Free. */
export function planAt(history: SubscriptionRow[], at: Date): Plan | null {
  const time = at.getTime();
  return best(history.filter((row) => Date.parse(row.startsAt) <= time && (row.endsAt === null || Date.parse(row.endsAt) > time)))?.plan ?? null;
}

/**
 * Puts a user on a plan from `startsAt` until `endsAt` (null: until revoked), on the plan's newest
 * version, which it keeps. For the free trial and plans given by hand; billing will add paid ones.
 */
export async function addSubscription(
  db: Db,
  { userId, plan, source, startsAt, endsAt }: { userId: string; plan: PlanId; source: SubscriptionSource; startsAt: Date; endsAt: Date | null },
): Promise<{ id: string; plan: Plan }> {
  if (plan === 'free') throw new Error('Nobody needs a subscription to Free: it is what a user without one has.');
  if (endsAt && endsAt.getTime() <= startsAt.getTime()) throw new Error('A subscription has to end after it starts.');
  const terms = await currentPlan(db, plan);
  const id = randomUUID();
  await db.insert(subscriptions).values({
    id,
    userId,
    planVersionId: terms.versionId,
    source,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt ? endsAt.toISOString() : null,
  });
  return { id, plan: terms };
}

/**
 * Adds the next version of a plan with these terms. New subscriptions, and everyone on Free, get it;
 * subscriptions already running keep the version they have. A version is never changed or removed. If
 * the same plan is published twice at the same moment, one fails on the unique (plan, version) index.
 */
export async function publishPlanVersion(
  db: Db,
  id: PlanId,
  terms: PlanTerms,
  { by, note = null }: { by: string; note?: string | null },
): Promise<Plan> {
  const problem = termsProblem(id, terms);
  if (problem) throw new PlanTermsError(problem);
  const [last] = await db
    .select({ version: sql<number | string | null>`max(${planVersions.version})` })
    .from(planVersions)
    .where(eq(planVersions.plan, id));
  const [row] = await db
    .insert(planVersions)
    .values({
      plan: id,
      version: Number(last?.version ?? 0) + 1,
      name: terms.name.trim(),
      monthlyPaise: terms.monthlyPaise,
      annualPaise: terms.annualPaise,
      dailyCredits: terms.dailyCredits,
      mcpWritesPerDay: terms.mcpWritesPerDay,
      storageMb: terms.storageMb,
      rolloverCap: terms.rolloverCap,
      ads: terms.ads,
      features: [...terms.features],
      maxUsers: terms.maxUsers,
      createdBy: by,
      note,
    })
    .returning();
  return toPlan(row);
}

/**
 * Ends a subscription now (sets `revokedAt`): from this moment it no longer counts, and the user is on
 * their next best plan, else Free. Only one still in force can be ended; null when it isn't.
 */
export async function endSubscription(db: Db, id: string, now = new Date()): Promise<{ userId: string; source: string } | null> {
  const at = now.toISOString();
  const [ended] = await db
    .update(subscriptions)
    .set({ revokedAt: at })
    .where(and(eq(subscriptions.id, id), isNull(subscriptions.revokedAt), or(isNull(subscriptions.endsAt), gt(subscriptions.endsAt, at))))
    .returning({ userId: subscriptions.userId, source: subscriptions.source });
  return ended ?? null;
}
