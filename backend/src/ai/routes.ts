import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import type { Auth } from '../auth/auth.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import type { Db } from '../db/client.ts';
import type { AiConfig } from '../env.ts';
import { ACTION_NAMES, ACTIONS } from './registry.ts';
import { cachedAnswer, cacheKey, keepAnswer, logRequest } from './log.ts';
import { AiError, answerOf, type AiModel, type ModelAnswer, type ModelRequest } from './model.ts';
import { createThrottle } from './throttle.ts';
import { charge, giveBack, takeOne, tokenCost, usedToday } from './usage.ts';

/** The largest request body an action takes unless it says otherwise (Action.maxBodyBytes). */
const DEFAULT_BODY_BYTES = 1024 * 1024;

const actionNamed = (name: string) => (Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : undefined);

/** Each action's own body limit: handwriting is sent as its lines, which take more room than text. */
const limitBody: MiddlewareHandler = (c, next) =>
  bodyLimit({
    maxSize: actionNamed(c.req.param('action') ?? '')?.maxBodyBytes ?? DEFAULT_BODY_BYTES,
    onError: (c) => c.json({ error: 'That is too much to send to the AI at once.' }, 413),
  })(c, next);

/**
 * The in-app AI assistant, for signed-in users (see backend/README.md, "AI assistant"):
 * - GET  /       → whether it is set up, and how many AI tokens are left today
 * - POST /:action → runs one action from actions.ts on the JSON body, and answers with its result
 *   (plus `usage` with this request's `cost` in AI tokens, and `cached: true` when it was a kept answer). `?fresh=1` skips kept answers.
 *   Errors are { error } with a message to show the student.
 *
 * Each request: checked → per-minute throttle → kept answer (actions with `cache`, no AI tokens
 * used) → one AI token held → the AI → the rest of its cost charged → logged in ai_requests.
 */
export function aiRoutes(db: Db, auth: Auth, config: AiConfig, model: AiModel) {
  const enabled = Boolean(config.apiKey);
  const throttle = createThrottle(config.perMinute);
  const usage = (used: number, cost?: number) => ({ used, limit: config.dailyLimit, left: Math.max(0, config.dailyLimit - used), ...(cost !== undefined ? { cost } : {}) });

  return new Hono<SessionVars>()
    .use(requireSession(auth))
    .get('/', async (c) => {
      const used = await usedToday(db, c.get('session').user.id);
      return c.json({ enabled, actions: ACTION_NAMES, usage: usage(used) });
    })
    .post('/:action', limitBody, async (c) => {
      const name = c.req.param('action');
      const action = actionNamed(name);
      if (!action) return c.json({ error: 'Unknown AI action.' }, 404);
      if (!enabled) return c.json({ error: 'The AI assistant is not set up on this server yet.' }, 503);

      const parsed = action.input.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) {
        const message = parsed.error.issues.find((i) => i.code === 'custom')?.message;
        return c.json({ error: message ?? 'Something in the request is missing or too long.', issues: parsed.error.issues }, 400);
      }

      const userId = c.get('session').user.id;
      if (!throttle.take(userId)) {
        const wait = throttle.waitSeconds(userId);
        c.header('Retry-After', String(wait));
        return c.json({ error: `That's a lot of AI requests at once. Try again in ${wait} seconds.` }, 429);
      }

      const input = parsed.data;
      // Reading pictures costs like the smart model: the vision model is usually the same one.
      const smart = Boolean(action.vision) || (typeof action.tier === 'function' ? action.tier(input) : action.tier) === 'smart';
      const request: ModelRequest = {
        model: action.vision ? config.visionModel : smart ? config.model : config.fastModel,
        messages: await action.messages(input),
        maxTokens: action.maxTokens(input),
        json: action.json,
      };
      const caching = Boolean(action.cache) && config.cacheHours > 0;
      const key = caching ? cacheKey(request) : '';

      // A kept answer to the same request: no AI call, no AI tokens used.
      if (caching && c.req.query('fresh') !== '1') {
        const kept = await cachedAnswer(db, userId, key, config.cacheHours);
        if (kept !== null) {
          try {
            const result = action.parse(kept, input) as Record<string, unknown>;
            await logRequest(db, { userId, action: name, model: request.model, status: 'cached', durationMs: 0 });
            return c.json({ ...result, cached: true, usage: usage(await usedToday(db, userId), 0) });
          } catch {
            // Kept under older rules that no longer read it: ask the AI again.
          }
        }
      }

      if (!(await takeOne(db, userId, config.dailyLimit))) {
        return c.json(
          { error: `You've used all ${config.dailyLimit} AI tokens for today. They reset at midnight (UTC).`, usage: usage(config.dailyLimit) },
          429,
        );
      }

      const started = performance.now();
      let answer: ModelAnswer | null = null;
      try {
        answer = answerOf(await model(request));
        const result = action.parse(answer.text, input) as Record<string, unknown>;
        await logRequest(db, {
          userId,
          action: name,
          model: answer.model ?? request.model,
          status: 'ok',
          usage: answer.usage,
          durationMs: performance.now() - started,
        });
        if (caching) await keepAnswer(db, userId, key, answer.text);
        const cost = tokenCost(answer.usage, smart, config);
        await charge(db, userId, cost - 1, config.dailyLimit);
        return c.json({ ...result, usage: usage(await usedToday(db, userId), cost) });
      } catch (error) {
        await giveBack(db, userId).catch(() => undefined);
        const message = error instanceof AiError ? error.message : 'Something went wrong. Please try again.';
        // An answer that couldn't be used was still paid for: its tokens are logged.
        await logRequest(db, {
          userId,
          action: name,
          model: answer?.model ?? request.model,
          status: 'error',
          usage: answer?.usage,
          durationMs: performance.now() - started,
          error: message,
        });
        if (error instanceof AiError) return c.json({ error: message }, error.status);
        console.error('AI action failed:', error);
        return c.json({ error: message }, 500);
      }
    });
}
