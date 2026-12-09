import type { ChatMessage, ModelUsage } from './model.ts';

// What AI requests really cost us, in US dollars. This is for our margins and spending limits only:
// what a request costs a user is its price in AI credits (credit-prices.ts), set per action and
// model, never worked out from tokens. Amounts are kept in whole micro-dollars (1 USD = 1,000,000),
// so adding them up never drifts.
//
// What a request cost (answerMicroUsd) is the provider's reported cost (OpenRouter reports it), else
// its token counts at the model's price. estimateInputTokens sizes a request's input before it is
// sent, for the long-input surcharge in credit-prices.ts.

/**
 * $0.0003 in micro-dollars: the real AI cost one AI credit was meant to cover. npm run ai:caps uses it
 * to suggest a price in credits for each action from what it really cost; the prices themselves are
 * set by hand in credit-prices.ts.
 */
export const CREDIT_MICRO_USD = 300;

/** US dollars per million tokens. */
export type ModelPrice = {
  input: number;
  output: number;
  /** Above this many input tokens, the whole request is priced at `longInput` / `longOutput`. */
  longAbove?: number;
  longInput?: number;
  longOutput?: number;
};

/**
 * Anthropic's published prices (cached 2026-11-03), under the names OpenRouter gives these models.
 * AI_MODEL_PRICES adds or replaces entries (see env.ts). Not verified against OpenRouter's own price
 * list: what a request cost is logged from the cost OpenRouter reports, so this table is used only
 * when a provider reports token counts without a cost.
 */
export const BUILT_IN_PRICES: Record<string, ModelPrice> = {
  'anthropic/claude-haiku-5.5': { input: 0.1, output: 0.5, longAbove: 100_000, longInput: 0.5, longOutput: 2.5 },
  'anthropic/claude-sonnet-5.5': { input: 2, output: 10 },
};

/**
 * The price used for a model with none set: the dearest model above, so a cost is never logged too
 * low. The server warns at startup about configured models without a price (missingPrices).
 */
export const FALLBACK_PRICE: ModelPrice = BUILT_IN_PRICES['anthropic/claude-sonnet-5.5'];

export type Prices = Record<string, ModelPrice>;

export const priceOf = (model: string, prices: Prices): ModelPrice => prices[model] ?? FALLBACK_PRICE;

/** The configured models that have no price, for the startup warning. */
export const missingPrices = (models: string[], prices: Prices) => [...new Set(models.filter((m) => m && !prices[m]))];

/**
 * Reads AI_MODEL_PRICES: "model=input/output" pairs in US dollars per million tokens, separated by
 * commas, e.g. "anthropic/claude-haiku-5.5=0.10/0.50,my-model=1/4". Throws on a pair it can't read.
 */
export function parsePrices(value: string | undefined): Prices {
  const prices: Prices = {};
  for (const pair of (value ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const at = pair.lastIndexOf('=');
    const [input, output] = at > 0 ? pair.slice(at + 1).split('/').map(Number) : [];
    if (at <= 0 || !Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) {
      throw new Error(`AI_MODEL_PRICES: "${pair}" should be model=input/output, in US dollars per million tokens.`);
    }
    prices[pair.slice(0, at).trim()] = { input, output };
  }
  return prices;
}

/** What `inputTokens` in and `outputTokens` out cost on a model, in micro-dollars (rounded up). */
export function tokensMicroUsd(price: ModelPrice, inputTokens: number, outputTokens: number): number {
  const long = price.longAbove !== undefined && inputTokens > price.longAbove;
  const input = long ? (price.longInput ?? price.input) : price.input;
  const output = long ? (price.longOutput ?? price.output) : price.output;
  // $ per million tokens × tokens = micro-dollars. The tiny allowance keeps float noise
  // (0.1 × 30 = 3.0000000000000004) from rounding a whole amount up.
  return Math.ceil(input * inputTokens + output * outputTokens - 1e-9);
}

/** Tokens counted for each picture or PDF page sent: more than a full-page photo usually takes. */
export const PICTURE_TOKENS = 5_000;
/** Tokens counted for each message's wrapping. */
const MESSAGE_TOKENS = 8;

/** Tokens a piece of text may take: about 1 per 3 plain (ASCII) characters, and 1 per other character. */
export function textTokens(text: string): number {
  const other = text.match(/[^\x00-\x7f]/g)?.length ?? 0;
  return Math.ceil((text.length - other) / 3) + other;
}

/**
 * An estimate of the input tokens a request's messages take, on the high side: English is usually
 * about 4 characters a token, and scripts such as Devanagari take more tokens per character.
 * Pictures and PDF pages count PICTURE_TOKENS each (their data isn't text, so it isn't counted).
 */
export function estimateInputTokens(messages: ChatMessage[]): number {
  let tokens = 0;
  for (const message of messages) {
    tokens += MESSAGE_TOKENS;
    if (typeof message.content === 'string') {
      tokens += textTokens(message.content);
      continue;
    }
    for (const part of message.content) tokens += part.type === 'text' ? textTokens(part.text) : PICTURE_TOKENS;
  }
  return tokens;
}

/**
 * What an answered request really cost: the provider's reported cost (in US dollars), else its
 * token counts at the model's price; null when the provider said nothing about it.
 */
export function answerMicroUsd(usage: ModelUsage | undefined, model: string, prices: Prices): number | null {
  if (!usage) return null;
  if (typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0) return Math.ceil(usage.cost * 1_000_000);
  return tokensMicroUsd(priceOf(model, prices), usage.inputTokens, usage.outputTokens);
}
