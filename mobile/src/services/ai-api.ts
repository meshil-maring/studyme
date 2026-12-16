import { useQuery } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';

import type { PlannedReminder, ReminderTarget } from '@/lib/calendar-plan';
import type { VoiceField, VoiceStyle } from '@/lib/dictation';
import type { HandwritingStyle } from '@/lib/handwriting-ai';
import { confirm } from '@/lib/confirm';
import type { PathPlan, PlanRequest } from '@/lib/path-plan';
import type { AnswerReview, CodeReview, CodeReviewRequest, ExercisesRequest, GeneratedExercise, LessonRequest } from '@/lib/path-practice';
import type { Difficulty, QuestionType, QuizQuestion } from '@/lib/quiz';
import { API_URL } from '@/services/api';
import { startWaiting } from '@/services/ai-waiting';
import { signedInFetchOptions } from '@/services/auth-fetch';

// The AI assistant inside the app (backend/src/ai/). It only writes text: the screens show it
// for the student to check, then save it on the device like anything they wrote themselves.

/**
 * AI credits: used today, the plan's daily allowance (`limit`), what's left of it, what the last
 * request cost, the credits carried over from earlier days (null on a plan without rollover; missing
 * from a server before plans) and when the next day's credits come (midnight India time). `ceiling`:
 * what StudyMeAI's monthly AI budget running out does to the student's AI, while it does.
 */
export type AiUsage = {
  used: number;
  limit: number;
  left: number;
  /** Credits earned today by watching rewarded ads, on top of `limit` (and counted in `left`). Missing from older servers. */
  bonus?: number;
  cost?: number;
  rollover?: number | null;
  resetsAt?: string;
  ceiling?: AiCeiling;
};

/**
 * StudyMeAI's AI budget for the month has run out (backend src/ai/ceiling.ts): until `resumesAt`, the
 * AI answers with its lighter, faster model (`fast`: free trials and plans given by an admin), or
 * is paused (`paused`: the free plan). `message` says so, to show as it is. Missing the rest of the
 * time, and from servers before it.
 */
export type AiCeiling = { kind: 'fast' | 'paused'; message: string; resumesAt: string };
export type AiStatus = { enabled: boolean; actions: string[]; usage: AiUsage };

export type EnhanceMode = 'improve' | 'simplify' | 'expand' | 'shorten' | 'fix' | 'examples' | 'custom';
export type NoteLength = 'short' | 'medium' | 'detailed';

/** What the AI did with selected text: a new version of it, flashcards, or an answer to read. */
export type SelectionAnswer =
  | { kind: 'rewrite'; text: string }
  | { kind: 'answer'; text: string }
  | { kind: 'flashcards'; cards: { front: string; back: string }[] };

/** What each action is given, and what it answers (besides `usage`). */
/**
 * Where a study assistant answer came from: all from the student's notes, their notes plus general
 * knowledge, general knowledge only, or not in the notes they asked about.
 */
export type ChatBasis = 'notes' | 'mixed' | 'general' | 'not_found';

/** Ways to explain a flashcard again (explain_card). */
export type ExplainStyle = 'simpler' | 'example' | 'analogy' | 'mnemonic' | 'why';

export type SummaryFormat = 'quick' | 'detailed' | 'exam' | 'key_points' | 'definitions' | 'last_minute';
export type SummaryLength = 'short' | 'medium' | 'long';

type Actions = {
  make_note: {
    input: { topic: string; source?: string; level?: string; length: NoteLength; instructions?: string };
    output: { title: string; body: string };
  };
  enhance_note: {
    input: { title: string; body: string; mode: EnhanceMode; instructions?: string };
    output: { body: string };
  };
  ask_selection: {
    input: { title: string; body?: string; passage: string; request: string };
    output: SelectionAnswer;
  };
  summarize: {
    input: {
      title: string;
      body: string;
      format: SummaryFormat;
      length: SummaryLength;
      source: 'note' | 'folder';
      instructions?: string;
    };
    output: { body: string };
  };
  quiz: {
    input: {
      title: string;
      body: string;
      source: 'note' | 'folder' | 'notes';
      types: QuestionType[];
      count: number;
      difficulty: Difficulty;
      instructions?: string;
    };
    output: { questions: QuizQuestion[]; dropped: number };
  };
  learning_insights: {
    input: { stats: Record<string, unknown> };
    output: { summary: string; suggestions: string[] };
  };
  chat: {
    input: {
      messages: { role: 'user' | 'assistant'; content: string }[];
      sources: { ref: string; title: string; body: string }[];
      scope?: string;
      /** Where the student is in a learning path (lib/path-assistant.ts journeyContext). */
      journey?: string;
    };
    output: { answer: string; sources: string[]; basis: ChatBasis };
  };
  flashcards: {
    input: { title: string; body: string; count: number; instructions?: string };
    output: { cards: { front: string; back: string }[] };
  };
  explain_card: {
    input: { front: string; back: string; deck?: string; style: ExplainStyle };
    output: { text: string };
  };
  related_cards: {
    input: { deck: string; weak: { front: string; back: string }[]; existing: string[]; count: number };
    output: { cards: { front: string; back: string }[] };
  };
  topic_cards: {
    input: { topic: string; level?: string; count: number; existing: string[]; instructions?: string };
    output: { cards: { front: string; back: string }[] };
  };
  key_points: { input: { title: string; body: string; instructions?: string }; output: { body: string } };
  questions: {
    input: { title: string; body: string; count: number; instructions?: string };
    output: { body: string; count: number };
  };
  path_plan: {
    input: PlanRequest;
    output: { plan: PathPlan; totals: { topics: number; minutes: number } };
  };
  path_lesson: { input: LessonRequest; output: { body: string; keyPoints: string[] } };
  path_exercises: { input: ExercisesRequest; output: { exercises: GeneratedExercise[]; dropped: number } };
  path_code_review: { input: CodeReviewRequest; output: CodeReview };
  path_insights: { input: { snapshot: Record<string, unknown> }; output: { summary: string; suggestions: string[] } };
  path_review_answer: {
    input: { exercise: { kind: string; title: string; prompt: string; rubric: string[] }; answer: string };
    output: AnswerReview;
  };
  /** Reminders and exams for the Calendar from the student's own words (lib/calendar-plan.ts). */
  plan_reminders: {
    input: {
      request: string;
      /** The phone's date, YYYY-MM-DD, and time (minutes after midnight). */
      today: string;
      now?: number;
      /** The day open on the Calendar, for a request that names no day. */
      day?: string;
      things: ReminderTarget[];
    };
    output: { reminders: PlannedReminder[]; message: string; dropped: number };
  };
  /**
   * Voice typing (components/ui/voice-input.tsx): what was heard, tidied up, made into study notes
   * (`field: 'note'` only) or written in another language (`to`, needed for `style: 'words'`).
   */
  voice_text: {
    input: { text: string; style: VoiceStyle; field: VoiceField; spoken?: string; to?: string };
    output: { text: string };
  };
  /**
   * Typing out a handwritten note (app/handwriting-ai.tsx): some of its pages as the note saves them
   * (lib/ink.ts serializeSheets), a few at a time (lib/handwriting-ai.ts handwritingParts).
   */
  read_handwriting: {
    input: { title: string; ink: string; firstPage: number; pageCount: number; style: HandwritingStyle; instructions?: string };
    output: { body: string };
  };
};
export type AiAction = keyof Actions;

/**
 * A message to show the student. `status` 429 is not enough AI credits left today (`code`
 * 'out_of_credits', with `lighter`: the credits the lighter version needs, when it would fit), or too
 * many requests at once; 0 is no connection.
 */
export class AiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly usage?: AiUsage,
    readonly code?: string,
    readonly lighter?: number,
  ) {
    super(message);
  }
}

type ErrorBody = { error?: string; usage?: AiUsage; code?: string; lighter?: { needed?: unknown } };

async function call<T>(path: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<T> {
  // Loaded when needed, so screens that only might use this don't load the sign-in client.
  const { credentials, headers } = await signedInFetchOptions();
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/ai${path}`, {
      ...init,
      credentials,
      headers: { ...headers, 'Content-Type': 'application/json', ...init.headers },
    });
  } catch {
    throw new AiRequestError('Could not reach StudyMeAI. Check your internet connection and try again.', 0);
  }
  const body = (await res.json().catch(() => null)) as (T & ErrorBody) | null;
  // Answered, but the answer didn't arrive whole (the connection dropped while it came): like no answer
  // at all (status 0), so asking again sends the same key and gets it without paying twice.
  if (res.ok && !body) throw new AiRequestError("The answer didn't arrive in full. Check your internet connection and try again.", 0);
  if (!res.ok || !body) {
    const message =
      body?.error ?? (res.status === 401 ? 'Your session ended. Please sign in again.' : `The server said ${res.status}.`);
    const lighter = typeof body?.lighter?.needed === 'number' ? body.lighter.needed : undefined;
    throw new AiRequestError(message, res.status, body?.usage, body?.code, lighter);
  }
  return body;
}

/** Whether the server has the assistant set up, and the AI credits left today. */
export function fetchAiStatus(): Promise<AiStatus> {
  return call<AiStatus>('');
}

// --- asking again without paying twice ---------------------------------------------------------
// Each request goes with an Idempotency-Key (backend README, "AI credits"). When its answer doesn't
// arrive (no connection, or the connection dropped while the AI wrote), the server may still have
// answered it and taken its credits. Sending the same request again with the same key then gets
// that answer without paying again, or "still being answered": then runAi keeps asking until the
// answer is there (answerOnceReady). The server keeps keys for a day; the app for an hour, and only
// for requests that may have run.

const KEEP_KEYS_MS = 60 * 60 * 1000;
const keptKeys = new Map<string, { key: string; at: number }>();

/** A short fingerprint of a request: its path, its length and an FNV-1a hash of it. */
export function requestPrint(path: string, body: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < body.length; i++) {
    hash ^= body.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${path}#${body.length}#${(hash >>> 0).toString(36)}`;
}

/** The key kept for this request, or a new one. */
function keyFor(print: string, now = Date.now()): string {
  for (const [kept, { at }] of keptKeys) if (now - at > KEEP_KEYS_MS) keptKeys.delete(kept);
  const kept = keptKeys.get(print);
  if (kept) return kept.key;
  const key = randomUUID();
  keptKeys.set(print, { key, at: now });
  return key;
}

/** Too many requests in a minute (429 without a code; out of AI credits has one): nothing about the request itself. */
const tooManyAtOnce = (e: AiRequestError) => e.status === 429 && !e.code;

/**
 * Whether a request that failed like this may still have run on the server, so its key is kept. One
 * refused for too many at once may have been sent before, and run then.
 */
const mayHaveRun = (e: unknown) =>
  e instanceof AiRequestError &&
  (e.status === 0 || e.status === 408 || (e.status >= 502 && e.status <= 504) || e.code === 'still_running' || tooManyAtOnce(e));

// How long a request still being answered is waited for: the server gives the AI three minutes. Past
// that, it stopped while answering (a restart), and the student is told instead.
const WAIT_MS = 4 * 60 * 1000;
/** The time before asking again: 5 s, 10 s, then every 15 s, well inside the server's 10 requests a minute. */
const waitBefore = (attempt: number) => Math.min(5000 * attempt, 15_000);
/** Times in a row the server can't be reached while waiting, before the student is told. */
const MAX_UNREACHED = 3;

/**
 * Sends a request; while the server is still answering the same one, sent before (the connection
 * dropped, or the student left and came back), asks again until its answer is there. Meanwhile the
 * screen says so, with the server's message (useStillAnswering).
 */
async function answerOnceReady<T>(action: AiAction, send: () => Promise<T>): Promise<T> {
  let running: AiRequestError;
  try {
    return await send();
  } catch (e) {
    if (!(e instanceof AiRequestError && e.code === 'still_running')) throw e;
    running = e;
  }
  const until = Date.now() + WAIT_MS;
  const stopWaiting = startWaiting(action, running.message);
  let unreached = 0;
  try {
    for (let attempt = 1; ; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, waitBefore(attempt)));
      try {
        return await send();
      } catch (e) {
        if (!(e instanceof AiRequestError)) throw e;
        unreached = e.status === 0 ? unreached + 1 : 0;
        const wait = e.code === 'still_running' || tooManyAtOnce(e) || (e.status === 0 && unreached < MAX_UNREACHED);
        if (!wait) throw e;
        // Checked after asking, so an app that slept in the background past the time still asks once more.
        if (Date.now() >= until) throw running;
      }
    }
  } finally {
    stopWaiting();
  }
}

/**
 * Runs an AI action. Actions the server keeps answers for may answer the same request from that
 * (`cached: true`, no AI credits used); `fresh` asks the AI for a new answer instead. `model: 'fast'`
 * asks for the lighter version of an action that normally uses the smart model.
 *
 * When there aren't enough AI credits left but the lighter version would fit, the student is asked
 * whether to use it (unless `offerLighter` is false); no, and the server's message is thrown.
 *
 * A request the server is still answering is waited for (answerOnceReady), so it can take a few minutes.
 */
export async function runAi<A extends AiAction>(
  action: A,
  input: Actions[A]['input'],
  { fresh = false, model, offerLighter = true }: { fresh?: boolean; model?: 'fast'; offerLighter?: boolean } = {},
): Promise<Actions[A]['output'] & { usage: AiUsage; cached?: boolean }> {
  const query = [fresh ? 'fresh=1' : '', model ? `model=${model}` : ''].filter(Boolean).join('&');
  const path = `/${action}${query ? `?${query}` : ''}`;
  const body = JSON.stringify(input);
  const print = requestPrint(path, body);
  const send = (key: string) =>
    answerOnceReady(action, () =>
      call<Actions[A]['output'] & { usage: AiUsage; cached?: boolean }>(path, { method: 'POST', body, headers: { 'Idempotency-Key': key } }),
    );
  try {
    let result;
    try {
      result = await send(keyFor(print));
    } catch (e) {
      // The key went with another request (only when two fingerprints match): this one gets its own.
      if (!(e instanceof AiRequestError && e.code === 'key_reused')) throw e;
      keptKeys.delete(print);
      result = await send(keyFor(print));
    }
    keptKeys.delete(print);
    return result;
  } catch (e) {
    if (!mayHaveRun(e)) keptKeys.delete(print);
    if (offerLighter && model !== 'fast' && e instanceof AiRequestError && e.code === 'out_of_credits' && e.lighter !== undefined) {
      // The server's message leaves the lighter version out (older app builds show it and can't ask for it).
      const offer = `The lighter version needs ${e.lighter} AI ${e.lighter === 1 ? 'credit' : 'credits'}. Use it instead?`;
      if (await confirm('Not enough AI credits', `${e.message}\n\n${offer}`, 'Use the lighter version', 'default')) {
        return runAi(action, input, { fresh, model: 'fast', offerLighter: false });
      }
    }
    throw e;
  }
}

/** The query key for fetchAiStatus, per signed-in user. */
export const aiStatusKey = (userId: string | null) => ['ai-status', userId] as const;

/** Whether the AI assistant is set up, and the signed-in user's AI credits left today. Off for guests. */
export function useAiStatus(userId: string | null) {
  return useQuery({ queryKey: aiStatusKey(userId), queryFn: fetchAiStatus, enabled: userId !== null, retry: 1 });
}
