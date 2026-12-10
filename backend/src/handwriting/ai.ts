import { AiPaused, type Ceiling } from '../ai/ceiling.ts';
import { requestCredits } from '../ai/credit-prices.ts';
import { charge, refund, settle } from '../ai/credits.ts';
import { logRequest } from '../ai/log.ts';
import { AiError, answerOf, failedSpend, paidFailures, type AiModel, type ModelAnswer, type ModelRequest, type PaidFailure } from '../ai/model.ts';
import { outputCap } from '../ai/output-caps.ts';
import { answerMicroUsd, estimateInputTokens } from '../ai/pricing.ts';
import type { Db } from '../db/client.ts';
import type { AiConfig } from '../env.ts';

// The AI requests an import makes, paid for from the student's AI credits exactly like the
// assistant's (src/ai/routes.ts, src/ai/credits.ts): each request's price taken before asking (it
// isn't made when that doesn't fit what is left), kept once its answer has been read and checked,
// refunded when it fails, and every request logged in ai_requests with what it really cost us.

/** The next request's price doesn't fit the AI credits left today: the import stops, and what it has done so far is kept. */
export class OutOfTokens extends Error {
  constructor() {
    super('Not enough AI credits left today.');
  }
}

export type AskDeps = {
  db: Db;
  model: AiModel;
  config: AiConfig;
  /** The AI ceiling (src/ai/ceiling.ts): once it is reached, an import's requests pause, for everyone. */
  ceiling?: Ceiling;
};

export type Ask<T> = {
  userId: string;
  /** Its name in ai_requests: "handwriting-import:read" and so on. Also its key in OUTPUT_CAPS and CREDIT_PRICES. */
  action: string;
  request: ModelRequest;
  /** Turns the answer into what is needed; throwing makes the request fail (and cost nothing). */
  parse: (text: string) => T;
};

const hasPictures = (request: ModelRequest) =>
  request.messages.some((m) => Array.isArray(m.content) && m.content.some((part) => part.type !== 'text'));

/**
 * Makes one request and returns what `parse` made of the answer, with what it really cost us (in
 * micro-dollars; 0 when the provider didn't say) and its price in AI credits. A request with pictures
 * that the vision model can't answer is tried once on AI_VISION_FALLBACK_MODEL, when one is set, for
 * the same price: the student pays for the page, whichever model reads it.
 */
export async function ask<T>(
  { db, model, config, ceiling }: AskDeps,
  { userId, action, request: asked, parse }: Ask<T>,
): Promise<{ value: T; cost: number; credits: number }> {
  // Reading handwriting has no cheaper model, so at the AI ceiling the import pauses (AiPaused).
  const rule = ceiling ? await ceiling.rule(userId, 'vision') : null;
  if (rule?.kind === 'paused') throw new AiPaused(rule.message, rule.resumesAt);
  const request = { ...asked, maxTokens: outputCap(action, asked.model, asked.maxTokens) };
  const fallback = config.visionFallbackModel && config.visionFallbackModel !== request.model && hasPictures(request) ? config.visionFallbackModel : null;
  const fallbackRequest = fallback ? { ...asked, model: fallback, maxTokens: outputCap(action, fallback, asked.maxTokens) } : null;
  const credits = requestCredits(config, action, request.model, estimateInputTokens(request.messages));
  const taken = await charge(db, { userId, action, model: request.model, credits });
  if (taken.kind !== 'charged') throw new OutOfTokens();

  const started = performance.now();
  let answer: ModelAnswer | null = null;
  let modelName = request.model;
  let settled = false;
  // The first model's tries that were paid for (a cut-off answer, say) before the fallback was asked.
  let firstTries: PaidFailure[] = [];
  try {
    try {
      answer = answerOf(await model(request));
    } catch (error) {
      const worthFallback = error instanceof AiError && !request.signal?.aborted && error.message !== 'Stopped.';
      if (!fallbackRequest || !worthFallback) throw error;
      firstTries = error instanceof AiError ? paidFailures(error).map((tried) => ({ ...tried, model: tried.model ?? request.model })) : [];
      modelName = fallbackRequest.model;
      answer = answerOf(await model(fallbackRequest));
    }
    const value = parse(answer.text);
    const cost = answerMicroUsd(answer.usage, answer.model ?? modelName, config.prices);
    await settle(db, taken.charge, { costMicroUsd: cost });
    settled = true;
    await logRequest(db, {
      userId,
      action,
      model: answer.model ?? modelName,
      status: 'ok',
      usage: answer.usage,
      durationMs: performance.now() - started,
      earlier: [...firstTries, ...(answer.earlier ?? [])],
    });
    return { value, cost: cost ?? 0, credits };
  } catch (error) {
    if (!settled) await refund(db, taken.charge).catch(() => undefined);
    // An answer that couldn't be used (cut off, empty, or not readable) was still paid for by us: its
    // tokens and cost are logged, so the AI ceiling counts them. The student pays nothing.
    const spent = failedSpend(answer, error);
    await logRequest(db, {
      userId,
      action,
      model: spent.model ?? modelName,
      status: 'error',
      usage: spent.usage,
      durationMs: performance.now() - started,
      error: error instanceof AiError ? error.message : 'Something went wrong.',
      earlier: [...firstTries, ...(spent.earlier ?? [])],
    });
    throw error;
  }
}
