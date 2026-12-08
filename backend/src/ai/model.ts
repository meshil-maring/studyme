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

export type ModelRequest = {
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
  /** Ask for a JSON object as the answer. */
  json?: boolean;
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
};

/**
 * Sends the messages to a model and returns its answer. Tests pass a fake one, which may answer
 * with the text alone.
 */
export type AiModel = (request: ModelRequest) => Promise<ModelAnswer | string>;

export const answerOf = (answer: ModelAnswer | string): ModelAnswer => (typeof answer === 'string' ? { text: answer } : answer);

/** Something went wrong that the student should be told about; `status` is the HTTP status to answer with. */
export class AiError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 429 | 502 | 503 | 504 = 502,
    /** Worth asking again in a moment (the provider was busy or had a hiccup). */
    readonly retryable = false,
  ) {
    super(message);
  }
}

/** Long notes take a while to write; give up after this. */
const TIMEOUT_MS = 180_000;

type Completion = {
  model?: string;
  choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  error?: { message?: string; code?: number | string };
};

/** The configured provider (AI_PROVIDER). */
export function createModel(config: AiConfig, appURL: string): AiModel {
  return withRetry(chatCompletionsModel(config, appURL));
}

/** A provider that speaks the OpenAI chat completions API (OpenRouter, or another given its base URL). */
export function chatCompletionsModel(config: AiConfig, appURL: string): AiModel {
  const openRouter = config.provider === 'openrouter';
  return async ({ model, messages, maxTokens, json, signal }) => {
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
        body: JSON.stringify({
          model,
          messages,
          max_tokens: maxTokens,
          ...(json ? { response_format: { type: 'json_object' } } : {}),
          // OpenRouter adds the request's cost to `usage`.
          ...(openRouter ? { usage: { include: true } } : {}),
        }),
        signal: signal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), signal]) : AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      if (signal?.aborted) throw new AiError('Stopped.', 400);
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new AiError('The AI took too long to answer. Try again, or ask for something shorter.', 504);
      }
      throw new AiError('Could not reach the AI service. Try again in a moment.', 502, true);
    }

    const body = (await res.json().catch(() => null)) as Completion | null;
    if (!res.ok || !body || body.error) {
      console.error(`AI provider error (${config.provider}):`, res.status, body?.error?.message ?? '(no message)');
      if (res.status === 429) throw new AiError('The AI is busy right now. Try again in a minute.', 429, true);
      if (res.status === 402 || res.status === 401 || res.status === 403) {
        throw new AiError('The AI assistant is not available right now. Please try again later.', 503);
      }
      throw new AiError('The AI service had a problem. Try again in a moment.', 502, res.status >= 500 || res.ok);
    }
    const choice = body.choices?.[0];
    // Hit max_tokens (thinking models spend some on reasoning first): the answer stops mid-way,
    // so it must not be shown as if it were whole.
    if (choice?.finish_reason === 'length') {
      throw new AiError("The AI's answer was cut off before the end. Try again, or ask for something shorter.");
    }
    const text = choice?.message?.content?.trim();
    if (!text) throw new AiError('The AI gave an empty answer. Try again.', 502, true);
    return {
      text,
      model: body.model,
      usage: body.usage
        ? {
            inputTokens: body.usage.prompt_tokens ?? 0,
            outputTokens: body.usage.completion_tokens ?? 0,
            cost: typeof body.usage.cost === 'number' ? body.usage.cost : null,
          }
        : undefined,
    };
  };
}

/**
 * Asks once more, after a short wait, when the provider was busy or had a hiccup. Not after a
 * timeout (the student has already waited minutes) or a cut-off answer (the same would happen).
 */
export function withRetry(model: AiModel, { retries = 1, delayMs = 1500 } = {}): AiModel {
  return async (request) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await model(request);
      } catch (error) {
        if (!(error instanceof AiError) || !error.retryable || attempt >= retries || request.signal?.aborted) throw error;
        await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
      }
    }
  };
}
