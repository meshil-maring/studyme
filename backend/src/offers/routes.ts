import { Hono } from 'hono';
import { z } from 'zod';

import { createThrottle } from '../ai/throttle.ts';
import type { Auth } from '../auth/auth.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import type { Db } from '../db/client.ts';
import { myPlan } from '../plans/routes.ts';
import { offerCode, type Offer } from './rules.ts';
import { offersFor, takeOffer, unlockOffer, type Refusal } from './service.ts';

/** Codes typed a hour by one account: enough for typos, too few to guess codes by trying them. */
const CODE_TRIES_PER_HOUR = 20;

const IST_DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });

/** What the app is told when it can't open or take an offer, and with which status. */
export function refusal(why: Refusal, offer?: Offer): { status: 403 | 404 | 409 | 410; error: string } {
  switch (why) {
    case 'added_user':
      return { status: 403, error: 'Only the main account can take offers: they are for its plan. Switch to it first.' };
    case 'no_such_code':
      return { status: 404, error: 'No offer has this code. Check it and try again.' };
    case 'no_such_offer':
    case 'locked':
    case 'not_in_share':
      return { status: 404, error: "This offer isn't available to you." };
    case 'not_started':
      return { status: 409, error: offer ? `This offer starts on ${IST_DAY.format(new Date(offer.startsAt))}. Come back then.` : "This offer hasn't started yet." };
    case 'ended':
      return { status: 410, error: 'This offer has ended.' };
    case 'full':
      return { status: 410, error: 'All the places on this offer have been taken.' };
    case 'taken':
      return { status: 409, error: "You've already taken this offer." };
    case 'bought_before':
      return { status: 403, error: 'This offer is for accounts that have never bought a plan.' };
    case 'has_it':
      return {
        status: 409,
        error: offer?.gives === 'play' ? 'You already pay for this plan or a better one.' : 'You already have this plan or a better one for at least as long as this offer gives.',
      };
    case 'billing_off':
      return { status: 409, error: "This offer is for buying a plan, which can't be done in the app yet." };
    case 'buy_it':
      return { status: 409, error: 'This offer is taken by buying the plan with it.' };
  }
}

const unlockRequest = z.object({ code: z.string().max(100) });

/**
 * Offers for the signed-in account (src/offers):
 * GET  /           → { offers[] }: the offers it sees now, the soonest to end first (service.ts OfferView); none for
 *                    a user a main account added. Google Play offers only while plans can be bought (BILLING_PLAY).
 * POST /unlock     { code } → { offer }: opens an offer by its code (typed, or from its link), so it shows on
 *                  Plans. 404 no_such_code; 429 after too many tries.
 * POST /:id/take   → the account's plan, as GET /api/plans/mine gives it: takes an offer of free days.
 * Refused: 403 added_user or bought_before; 404 no_such_offer; 409 not_started, taken, has_it, billing_off or
 * buy_it (a Google Play offer is taken by buying the plan with it); 410 ended or full.
 */
export function offerRoutes(db: Db, auth: Auth, { selling }: { selling: boolean }) {
  const tries = createThrottle(CODE_TRIES_PER_HOUR, 60 * 60 * 1000);
  const refused = (why: Refusal, offer?: Offer) => {
    const { status, error } = refusal(why, offer);
    return { body: { error, code: why }, status };
  };
  return new Hono<SessionVars>()
    .use('*', requireSession(auth))
    .get('/', async (c) => c.json({ offers: await offersFor(db, c.get('session').user.id, { selling }) }))
    .post('/unlock', async (c) => {
      const parsed = unlockRequest.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'Type the offer code.', issues: parsed.error.issues }, 400);
      const userId = c.get('session').user.id;
      if (!tries.take(userId)) return c.json({ error: 'Too many codes tried. Wait an hour, then try again.' }, 429);
      const code = offerCode(parsed.data.code);
      if (!code) {
        const { body, status } = refused('no_such_code');
        return c.json(body, status);
      }
      const opened = await unlockOffer(db, userId, code, { selling });
      if (!opened.ok) {
        const { body, status } = refused(opened.why, opened.offer);
        return c.json(body, status);
      }
      return c.json({ offer: opened.offer });
    })
    .post('/:id/take', async (c) => {
      const userId = c.get('session').user.id;
      const taken = await takeOffer(db, userId, c.req.param('id'), { selling });
      if (!taken.ok) {
        const { body, status } = refused(taken.why, taken.offer);
        return c.json(body, status);
      }
      return c.json(await myPlan(db, userId));
    });
}
