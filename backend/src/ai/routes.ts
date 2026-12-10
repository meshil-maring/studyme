import { createHash } from 'node:crypto';

import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import type { Auth } from '../auth/auth.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import type { Db } from '../db/client.ts';
import type { AiConfig } from '../env.ts';
import { ACTION_FEATURES, featureCheck } from '../plans/features.ts';
import { ceilingView, createCeiling, type Ceiling } from './ceiling.ts';
import { requestCredits } from './credit-prices.ts';
import { balanceOf, charge, outOfCreditsMessage, refund, seenRequest, settle, spendable, usageView, type SeenRequest } from './credits.ts';
import { cachedAnswer, cacheKey, keepAnswer, logRequest } from './log.ts';
import { AiError, answerOf, failedSpend, type AiModel, type ModelAnswer, type ModelRequest } from './model.ts';
import { outputCap } from './output-caps.ts';
import { priceList } from './price-list.ts';
import { answerMicroUsd, estimateInputTokens } from './pricing.ts';
import { ACTION_NAMES, ACTIONS } from './registry.ts';
import { createThrottle } from './throttle.ts';
import { nextReset } from './usage.ts';

/** The largest request body an action takes unless it says otherwise (Action.maxBodyBytes). */
const DEFAULT_BODY_BYTES = 1024 * 1024;

const actionNamed = (name: string) => (Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : undefined);

/** Each action's own body limit: handwriting is sent as its lines, which take more room than text. */
const limitBody: MiddlewareHandler = (c, next) =>
  bodyLimit({
    maxSize: actionNamed(c.req.param('action') ?? '')?.maxBodyBytes ?? DEFAULT_BODY_BYTES,
    onError: (c) => c.json({ error: 'That is too much to send to the AI at once.' }, 413),
  })(c, next);

/** An Idempotency-Key header: none, a key, or false when it is empty or longer than 100 characters. */
function idempotencyKey(header: string | undefined): string | null | false {
  if (header === undefined) return null;
  const key = header.trim();
  return key.length > 0 && key.length <= 100 ? key : false;
}

/**
 * What makes two requests the same, for an Idempotency-Key: the action, the model the student asked for
 * (before the AI ceiling moved them to the fast model) and the input.
 */
const requestHash = (action: string, model: string, input: unknown) =>
  createHash('sha256').update(JSON.stringify({ action, model, input })).digest('hex');

/**
 * The in-app AI assistant, for signed-in users (see backend/README.md, "AI assistant"):
 * - GET  /       → whether it is set up, the actions and their prices in AI credits, and today's credits
 * - POST /:action → runs one action from actions.ts on the JSON body, and answers with its result
 *   (plus `usage` with this request's `cost` in AI credits, and `cached: true` when it was a kept answer).
 *   At the AI ceiling, every `usage` (here and in GET /) has `ceiling`: { kind: 'fast' | 'paused',
 *   message, resumesAt }, what the ceiling does to the student's requests (ceiling.ts, ceilingView).
 *   `?fresh=1` skips kept answers; `?model=fast` asks for the lighter (Haiku) version of an action
 *   that normally uses the smart model. An Idempotency-Key header makes sending it again safe: the
 *   same request with the same key is charged once (README "AI credits"). Errors are { error } with a
 *   message to show the student.
 *
 * Each request: checked → the AI ceiling (ceiling.ts: paused, or run on the fast model) → per-minute
 * throttle (not while paused) → kept answer (actions with `cache`, no credits used; given while paused
 * too) → paused: the answer to a request sent before with its Idempotency-Key, else refused with 503,
 * code ai_paused, with resumesAt and usage
 * → its price taken (credits.ts), or refused before the AI is asked (429, code out_of_credits, with
 * the credits needed and left, when they reset, and the lighter version's price where there is one)
 * → the AI → charged (or refunded, if it failed) with what it really cost us → logged in ai_requests.
 */
export function aiRoutes(db: Db, auth: Auth, config: AiConfig, model: AiModel, ceiling: Ceiling = createCeiling(db, config)) {
  const enabled = Boolean(config.apiKey);
  const throttle = createThrottle(config.perMinute);

  return new Hono<SessionVars>()
    .use(requireSession(auth))
    .get('/', async (c) => {
      const userId = c.get('session').user.id;
      const [balance, rule] = await Promise.all([balanceOf(db, userId), ceiling.rule(userId, 'text')]);
      return c.json({ enabled, actions: ACTION_NAMES, prices: priceList(config), usage: { ...usageView(balance), ...ceilingView(rule) } });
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

      const retryKey = idempotencyKey(c.req.header('Idempotency-Key'));
      if (retryKey === false) return c.json({ error: 'The Idempotency-Key header must be 1 to 100 characters.' }, 400);

      const userId = c.get('session').user.id;
      // A plan feature it needs (a new learning path): refused before anything is kept, asked or charged.
      const feature = Object.hasOwn(ACTION_FEATURES, name) ? ACTION_FEATURES[name] : undefined;
      if (feature) {
        const check = await featureCheck(db, userId, feature);
        if (!check.ok) return c.json({ error: check.message, code: 'feature_locked', feature }, 403);
      }
      // This month's AI has cost what AI_MONTHLY_BUDGET_USD allows: paused, or the fast model. Paused, a kept
      // answer is still given (it costs nothing); without one, the request is refused below.
      const textRule = await ceiling.rule(userId, 'text');
      const rule = action.vision ? await ceiling.rule(userId, 'vision') : textRule;
      const paused = rule.kind === 'paused' ? rule : null;
      // Every answer's credits say what the ceiling does to the student's (text) requests, for the app to show.
      const usageNow = (...args: Parameters<typeof usageView>) => ({ ...usageView(...args), ...ceilingView(textRule) });
      const fastOnly = rule.kind === 'fast';
      // A paused request never reaches the AI, so it isn't counted against the per-minute limit either.
      if (!paused && !throttle.take(userId)) {
        const wait = throttle.waitSeconds(userId);
        c.header('Retry-After', String(wait));
        return c.json({ error: `That's a lot of AI requests at once. Try again in ${wait} seconds.` }, 429);
      }

      const input = parsed.data;
      const tier = typeof action.tier === 'function' ? action.tier(input) : action.tier;
      // Actions that read pictures use the vision model, and have no lighter version. Under the
      // ceiling, everything else is the lighter version already.
      const lighter = !action.vision && tier === 'smart' && config.model !== config.fastModel && !fastOnly;
      const modelName =
        action.vision ? config.visionModel : tier === 'smart' && !fastOnly && !(lighter && c.req.query('model') === 'fast') ? config.model : config.fastModel;
      // The model it would run on below the ceiling. Its Idempotency-Key goes by this one, so a request
      // answered before the ceiling and sent again after it finds its answer, and isn't charged twice.
      const askedModel = fastOnly
        ? tier === 'smart' && !(config.model !== config.fastModel && c.req.query('model') === 'fast')
          ? config.model
          : config.fastModel
        : modelName;
      const keyed = retryKey ? { key: retryKey, hash: requestHash(name, askedModel, input) } : undefined;
      /** A request sent before with its Idempotency-Key: its answer again (nothing taken), or why not. */
      const sentBefore = async (seen: SeenRequest) => {
        if (seen.kind === 'replayed') return c.json({ ...seen.answer, replayed: true, usage: usageNow(await balanceOf(db, userId), new Date(), 0) });
        if (seen.kind === 'running') return c.json({ error: 'This request is still being answered. Wait a moment, then try again.', code: 'still_running' }, 409);
        return c.json({ error: 'This Idempotency-Key was already used for a different request.', code: 'key_reused' }, 422);
      };
      const messages = await action.messages(input);
      const ownLimit = action.maxTokens(input);
      const request: ModelRequest = { model: modelName, messages, maxTokens: outputCap(name, modelName, ownLimit), json: action.json };
      const caching = Boolean(action.cache) && config.cacheHours > 0;
      const keptKey = caching ? cacheKey(request) : '';

      // A kept answer to the same request: no AI call, no credits used.
      if (caching && c.req.query('fresh') !== '1') {
        const kept = await cachedAnswer(db, userId, keptKey, config.cacheHours);
        if (kept !== null) {
          try {
            const result = action.parse(kept, input) as Record<string, unknown>;
            await logRequest(db, { userId, action: name, model: request.model, status: 'cached', durationMs: 0 });
            return c.json({ ...result, cached: true, usage: usageNow(await balanceOf(db, userId), new Date(), 0) });
          } catch {
            // Kept under older rules that no longer read it: ask the AI again.
          }
        }
      }
      if (paused) {
        // A request answered (and paid for) before the pause, sent again with its key, still gets its answer.
        const seen = keyed ? await seenRequest(db, userId, keyed) : null;
        if (seen) return sentBefore(seen);
        // With the credits, so the app shows the pause under its AI screens straight away.
        return c.json(
          { error: paused.message, code: 'ai_paused', resumesAt: paused.resumesAt.toISOString(), usage: usageNow(await balanceOf(db, userId)) },
          503,
        );
      }

      // Its price is taken before the AI is asked; if it doesn't fit what is left, nothing is asked.
      const inputTokens = estimateInputTokens(messages);
      const credits = requestCredits(config, name, modelName, inputTokens);
      const taken = await charge(db, {
        userId,
        action: name,
        model: modelName,
        credits,
        key: keyed,
      });
      if (taken.kind === 'replayed' || taken.kind === 'running' || taken.kind === 'other') return sentBefore(taken);
      if (taken.kind === 'short') {
        const now = new Date();
        const left = spendable(taken.balance);
        // The lighter version, when this request isn't already it and it would fit.
        const fast = lighter && modelName !== config.fastModel ? requestCredits(config, name, config.fastModel, inputTokens) : null;
        const offer = fast !== null && fast <= left ? fast : null;
        return c.json(
          {
            error: outOfCreditsMessage(credits, taken.balance, now, offer),
            code: 'out_of_credits',
            needed: credits,
            left,
            resetsAt: nextReset(now).toISOString(),
            ...(offer !== null ? { lighter: { model: 'fast', needed: offer } } : {}),
            usage: usageNow(taken.balance, now),
          },
          429,
        );
      }

      const started = performance.now();
      let answer: ModelAnswer | null = null;
      let settled = false;
      try {
        answer = answerOf(await model(request));
        const result = action.parse(answer.text, input) as Record<string, unknown>;
        // Its price stays taken; what it really cost us is kept for margins.
        const cost = answerMicroUsd(answer.usage, answer.model ?? request.model, config.prices);
        await settle(db, taken.charge, { costMicroUsd: cost, answer: retryKey ? result : null });
        settled = true;
        await logRequest(db, {
          userId,
          action: name,
          model: answer.model ?? request.model,
          status: 'ok',
          usage: answer.usage,
          durationMs: performance.now() - started,
          earlier: answer.earlier,
        });
        if (caching) await keepAnswer(db, userId, keptKey, answer.text);
        return c.json({ ...result, usage: usageNow(taken.balance, new Date(), credits) });
      } catch (error) {
        if (!settled) await refund(db, taken.charge).catch(() => undefined);
        const message = error instanceof AiError ? error.message : 'Something went wrong. Please try again.';
        // An answer that couldn't be used (cut off, empty, or not readable) was still paid for: its
        // tokens and cost are logged, so the AI ceiling counts them. The student pays nothing.
        const spent = failedSpend(answer, error);
        await logRequest(db, {
          userId,
          action: name,
          model: spent.model ?? request.model,
          status: 'error',
          usage: spent.usage,
          durationMs: performance.now() - started,
          error: message,
          earlier: spent.earlier,
        });
        if (error instanceof AiError) return c.json({ error: message }, error.status);
        console.error('AI action failed:', error);
        return c.json({ error: message }, 500);
      }
    });
}
