import type { AiConfig } from '../env.ts';
import { requestCredits, setPrice } from './credit-prices.ts';
import { ACTIONS } from './registry.ts';

// Which models each AI request can run on, for the price list the app shows (GET /api/ai) and the
// startup warning about requests without a set price.

/** How the app knows a model: `smart`, an action's normal one (for actions that read pictures, the vision model), and `fast`, the lighter version or the only one. */
export type ModelKind = 'smart' | 'fast';

/** The handwriting import's requests (src/handwriting/worker.ts): their names in ai_requests, and the models they use. */
const IMPORT_REQUESTS: [string, ('vision' | 'smart')[]][] = [
  ['handwriting-import:read', ['vision']],
  ['handwriting-import:organize', ['smart']],
  ['handwriting-import:extras', ['smart']],
  // On the vision model with a picture cut from the page, else on the smart one.
  ['handwriting-import:draw', ['vision', 'smart']],
];

/** The models an in-app action can run on. */
export function actionModels(ai: AiConfig, name: string): Partial<Record<ModelKind, string>> {
  const action = ACTIONS[name];
  if (action.vision) return { smart: ai.visionModel };
  // An action that picks its model from its input (summarize, voice_text) can use either.
  const kinds: ModelKind[] = typeof action.tier === 'function' ? ['smart', 'fast'] : [action.tier];
  const models: Partial<Record<ModelKind, string>> = {};
  if (kinds.includes('smart')) {
    models.smart = ai.model;
    // The lighter version (?model=fast), when there is a lighter model.
    if (ai.fastModel !== ai.model) models.fast = ai.fastModel;
  }
  if (kinds.includes('fast')) models.fast = ai.fastModel;
  return models;
}

/** What each in-app action costs on each model it can use, for input up to one block. */
export function priceList(ai: AiConfig): Record<string, Partial<Record<ModelKind, number>>> {
  return Object.fromEntries(
    Object.keys(ACTIONS).map((name) => [
      name,
      Object.fromEntries(Object.entries(actionModels(ai, name)).map(([kind, model]) => [kind, requestCredits(ai, name, model, 0)])),
    ]),
  );
}

/**
 * "flashcards on anthropic/claude-haiku-5.5", for each request and model in use that has no set price.
 * `measured` are prices about to be set (npm run ai:caps suggests them): those don't count.
 */
export function unpricedRequests(ai: AiConfig, measured: { action: string; model: string }[] = []): string[] {
  const pairs = [
    ...Object.keys(ACTIONS).flatMap((name) => Object.values(actionModels(ai, name)).map((model) => [name, model])),
    ...IMPORT_REQUESTS.flatMap(([name, kinds]) => kinds.map((kind) => [name, kind === 'vision' ? ai.visionModel : ai.model])),
  ];
  const about = new Set(measured.map((m) => `${m.action} on ${m.model}`));
  return [
    ...new Set(
      pairs
        .filter(([name, model]) => setPrice(ai.credits, name, model) === null)
        .map(([name, model]) => `${name} on ${model}`)
        .filter((pair) => !about.has(pair)),
    ),
  ];
}

/**
 * What a day's AI credits buy on each plan (npm run ai:caps): for each request and its price, how many
 * of it each plan's daily credits pay for, one block of input each, today's credits only (credits
 * carried over aren't counted). A request priced 0 costs nothing: 'no limit'.
 */
export function whatPlansBuy(
  requests: { request: string; credits: number }[],
  plans: { name: string; dailyCredits: number }[],
): Record<string, string | number>[] {
  return requests.map(({ request, credits }) => ({
    request,
    credits,
    ...Object.fromEntries(plans.map((p) => [p.name, credits === 0 ? 'no limit' : Math.floor(p.dailyCredits / credits)])),
  }));
}

/** The startup warning when AI requests in use have no set price, so they cost the placeholder. */
export function creditPriceWarnings(ai: AiConfig): string[] {
  const unpriced = unpricedRequests(ai);
  if (unpriced.length === 0) return [];
  const { fast, other } = ai.credits.unpriced;
  const shown = unpriced.length > 3 ? `${unpriced.slice(0, 3).join(', ')} and ${unpriced.length - 3} more` : unpriced.join(', ');
  return [
    `${unpriced.length} AI ${unpriced.length === 1 ? 'request has' : 'requests have'} no price in AI credits (${shown}), so they cost the placeholder: ` +
      `${fast} on the fast model, ${other} on any other. Fill in CREDIT_PRICES (src/ai/credit-prices.ts) from npm run ai:caps before launch.`,
  ];
}
