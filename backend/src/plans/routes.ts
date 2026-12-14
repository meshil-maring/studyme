import { desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { balanceOf, usageView } from '../ai/credits.ts';
import { nextReset } from '../ai/usage.ts';
import type { Auth } from '../auth/auth.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import { playAccountId, playOffer } from '../billing/products.ts';
import type { Db } from '../db/client.ts';
import { playPurchases } from '../db/schema.ts';
import { keptUntil, MB, usedBytes } from '../files/quota.ts';
import { writesToday } from '../mcp/quota.ts';
import { CURRENCY } from './catalog.ts';
import { currentPlans, planOf, type Plan } from './service.ts';

/** A plan as the app gets it: prices in paise, `mcpWritesPerDay: null` = unlimited, storage in MB. */
export const planView = (plan: Plan) => ({
  id: plan.id,
  name: plan.name,
  version: plan.version,
  monthlyPaise: plan.monthlyPaise,
  annualPaise: plan.annualPaise,
  dailyCredits: plan.dailyCredits,
  mcpWritesPerDay: plan.mcpWritesPerDay,
  storageMb: plan.storageMb,
  rolloverCap: plan.rolloverCap,
  ads: plan.ads,
  features: plan.features,
});

/**
 * GET /      → { currency, plans[] }: every plan's current terms, cheapest first. No sign-in: prices are public.
 *              While plans can be bought (BILLING_PLAY), each paid one has `play` = { productId, monthly,
 *              yearly }: its product and base plans in Google Play. Without it the app shows no Buy button.
 * GET /mine  → { plan, source, endsAt, usage }: the plan the signed-in user has now ('free', 'trial',
 *              'grant' or 'play'), and how much of it they use: `usage.ai` = today's AI credits as GET /api/ai
 *              gives them, `usage.storage` = { usedBytes, limitBytes } and `usage.mcp` = { writesToday,
 *              limit (null = no daily limit), resetsAt }. `usage.storage.keptUntil` is there only when
 *              files over Free's storage are to be deleted after that moment (src/files/retention.ts).
 *              A plan bought through Google Play also has `renews` and `period` ('monthly' or 'yearly').
 *              While plans can be bought, `playAccountId` is what the app gives Google with a purchase.
 */
export function planRoutes(db: Db, auth: Auth, { selling }: { selling: boolean }) {
  const signedIn = requireSession(auth);
  return new Hono<SessionVars>()
    .get('/', async (c) => {
      const plans = await currentPlans(db);
      return c.json({
        currency: CURRENCY,
        plans: plans.map((plan) => {
          const play = selling ? playOffer(plan.id) : null;
          return { ...planView(plan), ...(play ? { play } : {}) };
        }),
      });
    })
    .get('/mine', signedIn, async (c) => {
      const userId = c.get('session').user.id;
      return c.json({ ...(await myPlan(db, userId)), ...(selling ? { playAccountId: playAccountId(userId) } : {}) });
    });
}

/** The plan a user has now and how much of it they use: what GET /mine answers. */
export async function myPlan(db: Db, userId: string, now = new Date()) {
  const [mine, credits, stored, writes, until] = await Promise.all([
    planOf(db, userId, now),
    balanceOf(db, userId, now),
    usedBytes(db, userId),
    writesToday(db, userId, now),
    keptUntil(db, userId),
  ]);
  const limitBytes = mine.plan.storageMb * MB;
  const over = mine.source === 'free' && stored > limitBytes;
  return {
    plan: planView(mine.plan),
    source: mine.source,
    endsAt: mine.endsAt,
    ...(mine.source === 'play' ? await playDetails(db, mine.subscriptionId!) : {}),
    usage: {
      ai: usageView(credits, now),
      storage: { usedBytes: stored, limitBytes, ...(over && until ? { keptUntil: until.toISOString() } : {}) },
      mcp: { writesToday: writes, limit: mine.plan.mcpWritesPerDay, resetsAt: nextReset(now).toISOString() },
    },
  };
}

/** Whether a plan bought through Google Play renews, and how often it is paid for. */
async function playDetails(db: Db, subscriptionId: string) {
  const [purchase] = await db
    .select({ renews: playPurchases.autoRenewing, period: playPurchases.basePlanId })
    .from(playPurchases)
    .where(eq(playPurchases.subscriptionId, subscriptionId))
    .orderBy(desc(playPurchases.checkedAt))
    .limit(1);
  return { renews: purchase?.renews ?? false, period: purchase?.period ?? null };
}
