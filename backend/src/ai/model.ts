import type { AiConfig } from '../env.ts';

// Talks to the AI model through OpenRouter's chat completions API (OpenAI-compatible), so the
// model can be swapped with an environment variable (AI_MODEL, AI_FAST_MODEL).

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

export type ModelRequest = {
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
  /** Ask for a JSON object as the answer. */
  json?: boolean;
};

/** Sends the messages to a model and returns its answer's text. Tests pass a fake one. */
export type AiModel = (request: ModelRequest) => Promise<string>;

/** Something went wrong that the student should be told about; `status` is the HTTP status to answer with. */
export class AiError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 429 | 502 | 503 | 504 = 502,
  ) {
    super(message);
  }
}

/** Long notes take a while to write; give up after this. */
const TIMEOUT_MS = 180_000;

type Completion = {
  choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
  error?: { message?: string; code?: number | string };
};

export function openRouterModel(config: AiConfig, appURL: string): AiModel {
  return async ({ model, messages, maxTokens, json }) => {
    if (!config.apiKey) throw new AiError('The AI assistant is not set up on this server yet.', 503);
    let res: Response;
    try {
      res = await fetch(`${config.baseURL}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
          // Shown on OpenRouter's dashboard, to tell this app's requests apart.
          'HTTP-Referer': appURL,
          'X-Title': 'StudyMeAI',
        },
        body: JSON.stringify({
          model,
          messages,
          max_tokens: maxTokens,
          ...(json ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new AiError('The AI took too long to answer. Try again, or ask for something shorter.', 504);
      }
      throw new AiError('Could not reach the AI service. Try again in a moment.');
    }

    const body = (await res.json().catch(() => null)) as Completion | null;
    if (!res.ok || !body || body.error) {
      console.error('OpenRouter error:', res.status, body?.error?.message ?? '(no message)');
      if (res.status === 429) throw new AiError('The AI is busy right now. Try again in a minute.', 429);
      if (res.status === 402) throw new AiError('The AI assistant is not available right now. Please try again later.', 503);
      throw new AiError('The AI service had a problem. Try again in a moment.');
    }
    const choice = body.choices?.[0];
    // Hit max_tokens (thinking models spend some on reasoning first): the answer stops mid-way,
    // so it must not be shown as if it were whole.
    if (choice?.finish_reason === 'length') {
      throw new AiError("The AI's answer was cut off before the end. Try again, or ask for something shorter.");
    }
    const text = choice?.message?.content?.trim();
    if (!text) throw new AiError('The AI gave an empty answer. Try again.');
    return text;
  };
}
