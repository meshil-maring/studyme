import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { createThrottle } from '../ai/throttle.ts';
import type { Auth } from '../auth/auth.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import type { Db } from '../db/client.ts';
import type { PlayConfig } from '../env.ts';
import { planHolderOf } from '../members/household.ts';
import { myPlan } from '../plans/routes.ts';
import { createPlayClient, createPushCheck, PlayError, type PlayClient, type PushCheck } from './google.ts';
import { recordPlayPurchase, refreshPlayPurchase, type Refusal } from './play.ts';

/** Google Play, set up: the API, and the check on its notifications. Tests pass fakes. */
export type Play = { client: PlayClient; isFromGoogle: PushCheck; packageName: string };

/** Null when BILLING_PLAY is off: then nothing can be bought. */
export const createPlay = (config: PlayConfig | null): Play | null =>
  config && { client: createPlayClient(config), isFromGoogle: createPushCheck(config), packageName: config.packageName };

/** Each purchase sent is a question to Google, so a stuck app can't ask without end. */
const PURCHASES_PER_HOUR = 60;

const purchaseRequest = z.object({ purchaseToken: z.string().min(1).max(2_000) });

const REFUSALS: Record<Refusal, { status: 409 | 422; error: string }> = {
  purchase_other_account: {
    status: 409,
    error: 'This Google Play subscription belongs to another StudyMeAI account. Sign in to that account to use it.',
  },
  purchase_not_active: {
    status: 422,
    error: "Google Play says this subscription isn't active. If you have just paid, it can take a few minutes: your plan starts by itself.",
  },
  unknown_product: { status: 422, error: "This subscription isn't one of StudyMeAI's plans." },
};

/** What a Pub/Sub push carries: the notification, as JSON in base64. */
const push = z.object({ message: z.object({ data: z.string() }) });
const notification = z.object({
  packageName: z.string().optional(),
  subscriptionNotification: z.object({ purchaseToken: z.string().min(1) }).optional(),
  /** productType 1: a subscription. */
  voidedPurchaseNotification: z.object({ purchaseToken: z.string().min(1), productType: z.number() }).optional(),
  testNotification: z.object({}).optional(),
});

function readNotification(body: unknown): z.infer<typeof notification> | null {
  const envelope = push.safeParse(body);
  if (!envelope.success) return null;
  try {
    return notification.parse(JSON.parse(Buffer.from(envelope.data.message.data, 'base64').toString('utf8')));
  } catch {
    return null;
  }
}

/**
 * POST /purchases      signed in: { purchaseToken } → the student's plan, as GET /api/plans/mine gives it
 * POST /notifications  Google Pub/Sub: something changed about a purchase → 204
 * Both answer 503 `billing_off` while BILLING_PLAY is off. A user a main account added to its plan (src/members)
 * has that account's plan and can't buy one: 403 `added_user`.
 */
export function playRoutes(db: Db, auth: Auth, play: Play | null) {
  const throttle = createThrottle(PURCHASES_PER_HOUR, 60 * 60 * 1000);
  return new Hono<SessionVars>()
    .post('/purchases', requireSession(auth), async (c) => {
      if (!play) return c.json({ error: "Plans can't be bought yet.", code: 'billing_off' }, 503);
      const parsed = purchaseRequest.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'Bad purchase.', issues: parsed.error.issues }, 400);
      const userId = c.get('session').user.id;
      if ((await planHolderOf(db, userId)) !== userId) {
        return c.json({ error: 'Only the main account can buy a plan. Switch to it first.', code: 'added_user' }, 403);
      }
      if (!throttle.take(userId)) return c.json({ error: 'Too many tries. Wait a while, then open Plans again: nothing you paid for is lost.' }, 429);
      try {
        const recorded = await recordPlayPurchase(db, play.client, userId, parsed.data.purchaseToken);
        if (!recorded.ok) return c.json({ error: REFUSALS[recorded.code].error, code: recorded.code }, REFUSALS[recorded.code].status);
      } catch (error) {
        if (!(error instanceof PlayError)) throw error;
        console.error('Could not check a Google Play purchase:', error);
        return c.json({ error: "Google Play couldn't be reached to check your purchase. Your plan starts as soon as it can be.", code: 'play_unreachable' }, 502);
      }
      return c.json(await myPlan(db, userId));
    })
    .post('/notifications', async (c, next) => {
      if (!play) return c.json({ error: 'Billing is off.', code: 'billing_off' }, 503);
      if (!(await play.isFromGoogle(c.req.header('Authorization')))) return c.json({ error: 'Not from Google Pub/Sub.' }, 401);
      return next();
    }, bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
      const told = readNotification(await c.req.json().catch(() => null));
      // Answered as received all the same: sent again, it would be no better.
      if (!told || told.packageName !== play!.packageName) {
        console.error('A Google Play notification could not be read, or is for another app.');
        return c.body(null, 204);
      }
      if (told.testNotification) console.log("Google Play's test notification arrived: notifications work.");
      const voided = told.voidedPurchaseNotification;
      const purchaseToken = told.subscriptionNotification?.purchaseToken ?? (voided?.productType === 1 ? voided.purchaseToken : undefined);
      // It only says which purchase changed: what it is now comes from Google. An error here (Google or the
      // database down) is a 500, and Pub/Sub sends the notification again.
      if (purchaseToken) await refreshPlayPurchase(db, play!.client, purchaseToken);
      return c.body(null, 204);
    });
}
