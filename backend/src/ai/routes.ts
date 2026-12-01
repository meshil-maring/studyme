import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import type { Auth } from '../auth/auth.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import type { Db } from '../db/client.ts';
import type { AiConfig } from '../env.ts';
import { ACTION_NAMES, ACTIONS } from './actions.ts';
import { AiError, type AiModel } from './model.ts';
import { giveBack, takeOne, usedToday } from './usage.ts';

/**
 * The in-app AI assistant, for signed-in users (see backend/README.md, "AI assistant"):
 * - GET  /       → whether it is set up, and how many requests are left today
 * - POST /:action → runs one action from actions.ts on the JSON body, and answers with its result
 *   (plus `usage`). Errors are { error } with a message to show the student.
 */
export function aiRoutes(db: Db, auth: Auth, config: AiConfig, model: AiModel) {
  const enabled = Boolean(config.apiKey);
  const usage = (used: number) => ({ used, limit: config.dailyLimit, left: Math.max(0, config.dailyLimit - used) });

  return new Hono<SessionVars>()
    .use(requireSession(auth))
    .get('/', async (c) => {
      const used = await usedToday(db, c.get('session').user.id);
      return c.json({ enabled, actions: ACTION_NAMES, usage: usage(used) });
    })
    .post('/:action', bodyLimit({ maxSize: 1024 * 1024 }), async (c) => {
      const action = Object.hasOwn(ACTIONS, c.req.param('action')) ? ACTIONS[c.req.param('action')] : undefined;
      if (!action) return c.json({ error: 'Unknown AI action.' }, 404);
      if (!enabled) return c.json({ error: 'The AI assistant is not set up on this server yet.' }, 503);

      const parsed = action.input.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) {
        const message = parsed.error.issues.find((i) => i.code === 'custom')?.message;
        return c.json({ error: message ?? 'Something in the request is missing or too long.', issues: parsed.error.issues }, 400);
      }

      const userId = c.get('session').user.id;
      if (!(await takeOne(db, userId, config.dailyLimit))) {
        return c.json(
          { error: `You've used all ${config.dailyLimit} AI requests for today. They reset at midnight (UTC).`, usage: usage(config.dailyLimit) },
          429,
        );
      }

      try {
        const input = parsed.data;
        const answer = await model({
          model: action.tier === 'smart' ? config.model : config.fastModel,
          messages: action.messages(input),
          maxTokens: action.maxTokens(input),
          json: action.json,
        });
        const result = action.parse(answer, input) as Record<string, unknown>;
        return c.json({ ...result, usage: usage(await usedToday(db, userId)) });
      } catch (error) {
        await giveBack(db, userId).catch(() => undefined);
        if (error instanceof AiError) return c.json({ error: error.message }, error.status);
        console.error('AI action failed:', error);
        return c.json({ error: 'Something went wrong. Please try again.' }, 500);
      }
    });
}
