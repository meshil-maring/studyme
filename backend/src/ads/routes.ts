import { Hono } from 'hono';

import type { Auth } from '../auth/auth.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import type { Db } from '../db/client.ts';
import type { AdsConfig } from '../env.ts';
import { adsOf, claimBreak, grantReward } from './service.ts';
import { readRewardCallback, type RewardKeys } from './verify.ts';

/**
 * GET  /        signed in → { ads: false } on a plan without ads, else { ads: true, breaks: { everyMinutes,
 *               nextAt }, rewards: { perDay, today, left, credits } } (src/ads/service.ts)
 * POST /break   signed in, at a break with an ad ready → { show, nextAt }: show it only when `show`
 * GET  /reward  AdMob's signed reward callback (no sign-in): 200 once its signature checks out, whatever
 *               it gave (Google sends it again otherwise); 403 when it doesn't.
 */
export function adRoutes(db: Db, auth: Auth, config: AdsConfig, keys: RewardKeys) {
  const signedIn = requireSession(auth);
  return new Hono<SessionVars>()
    .get('/', signedIn, async (c) => c.json(await adsOf(db, config, c.get('session').user.id)))
    .post('/break', signedIn, async (c) => c.json(await claimBreak(db, config, c.get('session').user.id)))
    .get('/reward', async (c) => {
      const url = c.req.url;
      const query = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
      let read;
      try {
        read = await readRewardCallback(query, keys);
      } catch (error) {
        // Google's keys couldn't be loaded: a 500, so Google sends the callback again.
        console.error("An AdMob reward callback couldn't be checked:", error);
        return c.json({ error: "Couldn't check the callback." }, 500);
      }
      // Signed, but for no account or view (AdMob's "Verify URL" can send one): nothing to give.
      if (!read.ok && read.reason === 'incomplete') return c.json({ ok: true, result: 'not_eligible' });
      if (!read.ok) {
        console.warn(`An AdMob reward callback was refused: ${read.reason}.`);
        return c.json({ error: 'Not signed by AdMob.', code: read.reason }, 403);
      }
      const result = await grantReward(db, config, read.callback);
      return c.json({ ok: true, result });
    });
}
