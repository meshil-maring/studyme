import { Hono } from 'hono';

import { balanceOf, usageView } from '../ai/credits.ts';
import { nextReset } from '../ai/usage.ts';
import type { Auth } from '../auth/auth.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import type { Db } from '../db/client.ts';
import { MB, usedBytes } from '../files/quota.ts';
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
 * GET /mine  → { plan, source, endsAt, usage }: the plan the signed-in user has now ('free', 'trial' or
 *              'grant'), and how much of it they use: `usage.ai` = today's AI credits as GET /api/ai
 *              gives them, `usage.storage` = { usedBytes, limitBytes } and `usage.mcp` = { writesToday,
 *              limit (null = no daily limit), resetsAt }.
 */
export function planRoutes(db: Db, auth: Auth) {
  const signedIn = requireSession(auth);
  return new Hono<SessionVars>()
    .get('/', async (c) => c.json({ currency: CURRENCY, plans: (await currentPlans(db)).map(planView) }))
    .get('/mine', signedIn, async (c) => {
      const userId = c.get('session').user.id;
      const now = new Date();
      const [mine, credits, stored, writes] = await Promise.all([
        planOf(db, userId, now),
        balanceOf(db, userId, now),
        usedBytes(db, userId),
        writesToday(db, userId, now),
      ]);
      return c.json({
        plan: planView(mine.plan),
        source: mine.source,
        endsAt: mine.endsAt,
        usage: {
          ai: usageView(credits, now),
          storage: { usedBytes: stored, limitBytes: mine.plan.storageMb * MB },
          mcp: { writesToday: writes, limit: mine.plan.mcpWritesPerDay, resetsAt: nextReset(now).toISOString() },
        },
      });
    });
}
