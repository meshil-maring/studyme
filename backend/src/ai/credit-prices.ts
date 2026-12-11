import type { AiConfig } from '../env.ts';

// What AI requests cost the student, in AI credits (README "AI credits"): a set price for each action
// and model, never the provider's tokens or dollars. Those are still logged (ai_requests, and each
// charge in credit_ledger) for margins and the AI ceiling. A request costs its price once for every
// started INPUT_BLOCK_TOKENS of input, so pasting in a whole book costs more than a page; almost every
// request is one block.

export type CreditPricing = {
  /** Action (its name in ai_requests) → model (as named in AI_MODEL, AI_FAST_MODEL, AI_VISION_MODEL) → AI credits a request. */
  prices: Record<string, Record<string, number>>;
  /** What a request costs while its action has no price for its model: on AI_FAST_MODEL, and on any other model. */
  unpriced: { fast: number; other: number };
  /** A request costs its price once for every started this-many input tokens (estimateInputTokens). */
  blockTokens: number;
};

/** The model production runs every AI request on (AI_MODEL, AI_FAST_MODEL and AI_VISION_MODEL alike). */
const FREE_MODEL = 'nvidia/nemotron-3.5-super-vl:free';

/**
 * Every request the app charges for, as named in ai_requests: the in-app actions (src/ai/registry.ts)
 * and the handwriting import's requests (src/handwriting/worker.ts). avatar-moderation is never charged.
 */
const CHARGED_REQUESTS = [
  'make_note', 'enhance_note', 'ask_selection', 'chat', 'summarize', 'quiz', 'learning_insights', 'flashcards',
  'explain_card', 'related_cards', 'topic_cards', 'key_points', 'questions', 'path_plan', 'path_lesson',
  'path_exercises', 'path_code_review', 'path_review_answer', 'path_insights', 'plan_reminders', 'voice_text',
  'read_handwriting', 'handwriting-import:read', 'handwriting-import:organize', 'handwriting-import:extras',
  'handwriting-import:draw',
] as const;

/**
 * Decided 2026-12-11: the pilot stays on the free model, which costs nothing (npm run ai:caps on
 * production: $0 a request over the last 30 days). What runs out is OpenRouter's daily quota of free-model
 * requests, shared by every student (50 a day, or 1,000 once the account has bought US$10 of credits;
 * 20 a minute), so 1 credit is 1 request. A long input still costs once for every started block.
 * With a paid model, price each action from `npm run ai:caps` instead.
 */
export const CREDIT_PRICES: CreditPricing['prices'] = Object.fromEntries(CHARGED_REQUESTS.map((name) => [name, { [FREE_MODEL]: 1 }]));

/**
 * PLACEHOLDER, for an action and model with no price above: 1 credit on the fast model (Haiku 5.5 by
 * default) and 20 on any other (Sonnet 5.5 costs 20 times as much a token).
 */
export const UNPRICED_CREDITS: CreditPricing['unpriced'] = { fast: 1, other: 20 };

/** The input tokens one price covers: about 60,000 characters of English. */
export const INPUT_BLOCK_TOKENS = 20_000;

export const DEFAULT_PRICING: CreditPricing = { prices: CREDIT_PRICES, unpriced: UNPRICED_CREDITS, blockTokens: INPUT_BLOCK_TOKENS };

/** The first problem with a price table, or null: every price is a whole number of credits, 0 or more. */
export function pricesProblem(prices: CreditPricing['prices']): string | null {
  for (const [action, models] of Object.entries(prices)) {
    for (const [model, credits] of Object.entries(models)) {
      if (!Number.isInteger(credits) || credits < 0) return `The price of ${action} on ${model} must be a whole number of AI credits, 0 or more, not ${credits}.`;
    }
  }
  return null;
}

/** The price set for an action on a model, or null when there is none. */
export function setPrice(pricing: CreditPricing, action: string, model: string): number | null {
  if (!Object.hasOwn(pricing.prices, action)) return null;
  const models = pricing.prices[action];
  return Object.hasOwn(models, model) ? models[model] : null;
}

/**
 * What one request costs: its action's price on its model (the placeholder when it has none), once
 * for every started block of input tokens.
 */
export function requestCredits(ai: Pick<AiConfig, 'credits' | 'fastModel'>, action: string, model: string, inputTokens: number): number {
  const price = setPrice(ai.credits, action, model) ?? (model === ai.fastModel ? ai.credits.unpriced.fast : ai.credits.unpriced.other);
  return price * Math.max(1, Math.ceil(inputTokens / ai.credits.blockTokens));
}
