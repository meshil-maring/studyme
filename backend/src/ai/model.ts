import type { AiConfig } from '../env.ts';

// The AI provider, behind one function type (AiModel) so the rest of the server never knows which
// one it is. Both providers speak the OpenAI chat completions API:
// - openrouter (default): one key, any model ("anthropic/…", "openai/…", "google/…"), and it
//   reports each request's cost.
// - openai: any other OpenAI-compatible API (OpenAI itself, Groq, Together, a local Ollama, …),
//   given its base URL. Cost is then not known (recorded as null).
// The model names come from the environment (AI_MODEL, AI_FAST_MODEL, AI_VISION_MODEL).

/**
 * One part of a message that has pictures as well as words, for actions that read pictures (see
 * Action.vision). A picture is a data: URL; `detail: 'high'` asks models that can read pictures at
 * lower detail (OpenAI's) to read the small print, which handwriting needs.
 */
export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } }
  /**
   * A document, as a data: URL (one page of a student's PDF, src/handwriting). OpenRouter hands it
   * to models that read PDFs themselves (Claude, Gemini, GPT-4o and later); OpenAI's API takes the
   * same part. Models that can't read PDFs refuse it.
   */
  | { type: 'file'; file: { filename: string; file_data: string } };

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string | ContentPart[] };

/**
 * How much a thinking model may think before it answers: OpenRouter's `reasoning.effort`
 * (openrouter.ai/docs/use-cases/reasoning-tokens). Its thinking counts against maxTokens.
 */
export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export type ModelRequest = {
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
  /** Ask for a JSON object as the answer. */
  json?: boolean;
  /** How much to think first (OpenRouter only; other providers don't get it). Unset: the model's default. */
  reasoningEffort?: ReasoningEffort;
  /** Stops the request (a student cancelled the import it belongs to); it is then not retried. */
  signal?: AbortSignal;
};

/** What a request used, as the provider reported it. */
export type ModelUsage = {
  inputTokens: number;
  outputTokens: number;
  /** In US dollars; null when the provider doesn't say. */
  cost: number | null;
};

export type ModelAnswer = {
  text: string;
  usage?: ModelUsage;
  /** The model that actually answered (a router may pick another), if the provider says. */
  model?: string;
  /**
   * Earlier tries of this request that the provider charged for but whose answers couldn't be used
   * (withRetry asked again): logged as failed requests, so the AI ceiling counts what they cost.
   */
  earlier?: PaidFailure[];
};

/** An answer the provider charged for that couldn't be used (cut off, empty), and why. */
export type PaidFailure = { usage: ModelUsage; model?: string; error: string };

/**
 * Sends the messages to a model and returns its answer. Tests pass a fake one, which may answer
 * with the text alone.
 */
export type AiModel = (request: ModelRequest) => Promise<ModelAnswer | string>;

export const answerOf = (answer: ModelAnswer | string): ModelAnswer => (typeof answer === 'string' ? { text: answer } : answer);

/** Something went wrong that the student should be told about; `status` is the HTTP status to answer with. */
export class AiError extends Error {
  /** Earlier tries of the same request that the provider charged for, as on ModelAnswer. */
  earlier: PaidFailure[] = [];

  constructor(
    message: string,
    readonly status: 400 | 429 | 502 | 503 | 504 = 502,
    /** Worth asking again in a moment (the provider was busy or had a hiccup). */
    readonly retryable = false,
    /** What the provider charged for this answer, when one came but can't be used (cut off, empty). */
    readonly paid?: { usage: ModelUsage; model?: string },
  ) {
    super(message);
  }
}

/** Every try an error stands for that the provider charged for: the earlier ones, then its own. */
export const paidFailures = (error: AiError): PaidFailure[] =>
  error.paid ? [...error.earlier, { ...error.paid, error: error.message }] : error.earlier;

/**
 * What a failed request cost us, for the log: its answer, when one came but couldn't be used (it
 * didn't parse), else what the model's error says the provider charged. A student pays nothing for it.
 */
export function failedSpend(answer: ModelAnswer | null, error: unknown): { usage?: ModelUsage; model?: string; earlier?: PaidFailure[] } {
  if (answer) return { usage: answer.usage, model: answer.model, earlier: answer.earlier };
  if (error instanceof AiError) return { usage: error.paid?.usage, model: error.paid?.model, earlier: error.earlier };
  return {};
}

/**
 * What a student is told when an answer stops at its length limit. npm run ai:caps finds cut-off answers in
 * the request log by this text (outputTokensByAction), so a new wording must still count the old one.
 */
export const CUT_OFF_MESSAGE = "The AI's answer was cut off before the end. Try again, or ask for something shorter.";

/** Long notes take a while to write; give up after this. */
const TIMEOUT_MS = 180_000;

type Completion = {
  model?: string;
  choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  error?: { message?: string; code?: number | string };
};

/**
 * The chat completions request body for a request. npm run moderation:probe sends the same, with one
 * change at a time (src/account/moderation-probe.ts).
 */
export function requestBody({ model, messages, maxTokens, json, reasoningEffort }: ModelRequest, openRouter: boolean) {
  return {
    model,
    messages,
    max_tokens: maxTokens,
    ...(json ? { response_format: { type: 'json_object' } } : {}),
    // OpenRouter adds the request's cost to `usage`.
    ...(openRouter ? { usage: { include: true } } : {}),
    ...(openRouter && reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
  };
}

/** The configured provider (AI_PROVIDER). */
export function createModel(config: AiConfig, appURL: string): AiModel {
  return withRetry(chatCompletionsModel(config, appURL));
}

/** A provider that speaks the OpenAI chat completions API (OpenRouter, or another given its base URL). */
export function chatCompletionsModel(config: AiConfig, appURL: string): AiModel {
  const openRouter = config.provider === 'openrouter';
  return async ({ model, messages, maxTokens, json, reasoningEffort, signal }) => {
    if (!config.apiKey) throw new AiError('The AI assistant is not set up on this server yet.', 503);
    if (signal?.aborted) throw new AiError('Stopped.', 400);
    let res: Response;
    try {
      res = await fetch(`${config.baseURL}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
          // Shown on OpenRouter's dashboard, to tell this app's requests apart.
          ...(openRouter ? { 'HTTP-Referer': appURL, 'X-Title': 'StudyMeAI' } : {}),
        },
        body: JSON.stringify(requestBody({ model, messages, maxTokens, json, reasoningEffort }, openRouter)),
        signal: signal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), signal]) : AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      if (signal?.aborted) throw new AiError('Stopped.', 400);
      if (error instanceof Error && error.name === 'TimeoutError') {
        // docs/pilot-checklist.md (section 5) counts timeouts in ai_requests by this text: change both together.
        throw new AiError('The AI took too long to answer. Try again, or ask for something shorter.', 504);
      }
      throw new AiError('Could not reach the AI service. Try again in a moment.', 502, true);
    }

    const body = (await res.json().catch(() => null)) as Completion | null;
    // What the provider says this request used. An answer that can't be used was still paid for, so
    // its error carries this too, to be logged (failedSpend).
    const usage: ModelUsage | undefined = body?.usage
      ? {
          inputTokens: body.usage.prompt_tokens ?? 0,
          outputTokens: body.usage.completion_tokens ?? 0,
          cost: typeof body.usage.cost === 'number' ? body.usage.cost : null,
        }
      : undefined;
    const paid = usage ? { usage, model: body?.model } : undefined;
    if (!res.ok || !body || body.error) {
      console.error(`AI provider error (${config.provider}):`, res.status, body?.error?.message ?? '(no message)');
      if (res.status === 429) throw new AiError('The AI is busy right now. Try again in a minute.', 429, true, paid);
      if (res.status === 402 || res.status === 401 || res.status === 403) {
        throw new AiError('The AI assistant is not available right now. Please try again later.', 503, false, paid);
      }
      throw new AiError('The AI service had a problem. Try again in a moment.', 502, res.status >= 500 || res.ok, paid);
    }
    const choice = body.choices?.[0];
    // Hit max_tokens (thinking models spend some on reasoning first): the answer stops mid-way,
    // so it must not be shown as if it were whole.
    if (choice?.finish_reason === 'length') {
      throw new AiError(CUT_OFF_MESSAGE, 502, false, paid);
    }
    const text = choice?.message?.content?.trim();
    if (!text) throw new AiError('The AI gave an empty answer. Try again.', 502, true, paid);
    return { text, model: body.model, usage };
  };
}

/**
 * Asks once more, after a short wait, when the provider was busy or had a hiccup. Not after a
 * timeout (the student has already waited minutes) or a cut-off answer (the same would happen).
 * A try the provider charged for (an empty answer) goes with the result, in `earlier`, to be logged.
 */
export function withRetry(model: AiModel, { retries = 1, delayMs = 1500 } = {}): AiModel {
  return async (request) => {
    let earlier: PaidFailure[] = [];
    for (let attempt = 0; ; attempt++) {
      try {
        const answer = await model(request);
        if (earlier.length === 0) return answer;
        const whole = answerOf(answer);
        return { ...whole, earlier: [...earlier, ...(whole.earlier ?? [])] };
      } catch (error) {
        if (!(error instanceof AiError)) throw error;
        error.earlier = [...earlier, ...error.earlier];
        if (!error.retryable || attempt >= retries || request.signal?.aborted) throw error;
        earlier = paidFailures(error);
        await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
      }
    }
  };
}
