import { logRequest } from '../ai/log.ts';
import { AiError, answerOf, type AiModel, type ModelAnswer, type ModelRequest } from '../ai/model.ts';
import { charge, giveBack, takeOne, tokenCost } from '../ai/usage.ts';
import type { Db } from '../db/client.ts';
import type { AiConfig } from '../env.ts';

// The AI requests an import makes, paid for from the student's daily AI tokens exactly like the
// assistant's (src/ai/routes.ts, src/ai/usage.ts): one token held before asking (so the limit can't
// be passed), the rest of the request's cost charged once its answer has been read and checked,
// the held token given back when it fails, and every request logged in ai_requests.

/** No AI tokens left today: the import stops, and what it has done so far is kept. */
export class OutOfTokens extends Error {
  constructor() {
    super('No AI tokens left today.');
  }
}

export type AskDeps = { db: Db; model: AiModel; config: AiConfig };

export type Ask<T> = {
  userId: string;
  /** Its name in ai_requests: "handwriting-import:read" and so on. */
  action: string;
  request: ModelRequest;
  /** Costs like the smart model (it is, or it reads pictures). */
  smart: boolean;
  /** Turns the answer into what is needed; throwing makes the request fail (and cost nothing). */
  parse: (text: string) => T;
};

const hasPictures = (request: ModelRequest) =>
  request.messages.some((m) => Array.isArray(m.content) && m.content.some((part) => part.type !== 'text'));

/**
 * Makes one request and returns what `parse` made of the answer, with what it cost in AI tokens.
 * A request with pictures that the vision model can't answer is tried once on
 * AI_VISION_FALLBACK_MODEL, when one is set.
 */
export async function ask<T>({ db, model, config }: AskDeps, { userId, action, request, smart, parse }: Ask<T>): Promise<{ value: T; cost: number }> {
  if (!(await takeOne(db, userId, config.dailyLimit))) throw new OutOfTokens();
  const started = performance.now();
  let answer: ModelAnswer | null = null;
  let modelName = request.model;
  try {
    try {
      answer = answerOf(await model(request));
    } catch (error) {
      const fallback = config.visionFallbackModel;
      const worthFallback = error instanceof AiError && !request.signal?.aborted && error.message !== 'Stopped.';
      if (!fallback || fallback === request.model || !hasPictures(request) || !worthFallback) throw error;
      modelName = fallback;
      answer = answerOf(await model({ ...request, model: fallback }));
    }
    const value = parse(answer.text);
    const cost = tokenCost(answer.usage, smart, config);
    await charge(db, userId, cost - 1, config.dailyLimit);
    await logRequest(db, {
      userId,
      action,
      model: answer.model ?? modelName,
      status: 'ok',
      usage: answer.usage,
      durationMs: performance.now() - started,
    });
    return { value, cost };
  } catch (error) {
    await giveBack(db, userId).catch(() => undefined);
    // An answer that couldn't be used was still paid for by us: its tokens are logged.
    await logRequest(db, {
      userId,
      action,
      model: answer?.model ?? modelName,
      status: 'error',
      usage: answer?.usage,
      durationMs: performance.now() - started,
      error: error instanceof AiError ? error.message : 'Something went wrong.',
    });
    throw error;
  }
}
