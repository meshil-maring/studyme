// The most output tokens each AI request may write (its max_tokens), measured from real requests.
//
// A cap limits what a request can really cost us; what it costs the student is its set price in AI
// credits (credit-prices.ts), whatever it writes. Each action's own maxTokens (actions.ts, and the
// handwriting import's *_MAX_TOKENS) stays the upper limit; a cap here lowers it for one model. An
// answer that would run past its cap is cut off, which is an error the student isn't charged for
// (model.ts).
//
// Fill this in from production: `npm run ai:caps` (scripts/ai-caps.ts) reads ai_requests and
// prints each action's output tokens by model, with a suggested cap, as lines to paste here.
// The keys are the action names in ai_requests and the model names in AI_MODEL / AI_FAST_MODEL /
// AI_VISION_MODEL. Until an action has a cap for a model, its own maxTokens applies.

export type OutputCaps = Record<string, Record<string, number>>;

/** Action → model → most output tokens. Empty until measured. */
export const OUTPUT_CAPS: OutputCaps = {};

/** The max_tokens to send: the action's own limit, lowered to its measured cap for this model when there is one. */
export function outputCap(action: string, model: string, ownLimit: number, caps: OutputCaps = OUTPUT_CAPS): number {
  const cap = Object.hasOwn(caps, action) ? caps[action][model] : undefined;
  return cap !== undefined && cap > 0 ? Math.min(ownLimit, cap) : ownLimit;
}
