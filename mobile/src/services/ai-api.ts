import { useQuery } from '@tanstack/react-query';

import type { PlannedReminder, ReminderTarget } from '@/lib/calendar-plan';
import type { VoiceField, VoiceStyle } from '@/lib/dictation';
import type { HandwritingStyle } from '@/lib/handwriting-ai';
import type { PathPlan, PlanRequest } from '@/lib/path-plan';
import type { AnswerReview, CodeReview, CodeReviewRequest, ExercisesRequest, GeneratedExercise, LessonRequest } from '@/lib/path-practice';
import type { Difficulty, QuestionType, QuizQuestion } from '@/lib/quiz';
import { API_URL } from '@/services/api';

// The AI assistant inside the app (backend/src/ai/). It only writes text: the screens show it
// for the student to check, then save it on the device like anything they wrote themselves.

/** AI tokens: spent today, the daily allowance, what's left, and what the last request cost. */
export type AiUsage = { used: number; limit: number; left: number; cost?: number };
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

/** A message to show the student; `status` 429 = out of AI tokens for today (or the AI is busy). */
export class AiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly usage?: AiUsage,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  // Loaded when needed, so screens that only might use the assistant don't load the sign-in client.
  const { authFetchOptions } = await import('@/services/auth-client');
  const { credentials, headers } = await authFetchOptions();
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/ai${path}`, {
      ...init,
      credentials,
      headers: { ...headers, 'Content-Type': 'application/json' },
    });
  } catch {
    throw new AiRequestError('Could not reach StudyMeAI. Check your internet connection and try again.', 0);
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: string; usage?: AiUsage }) | null;
  if (!res.ok || !body) {
    const message =
      body?.error ?? (res.status === 401 ? 'Your session ended. Please sign in again.' : `The server said ${res.status}.`);
    throw new AiRequestError(message, res.status, body?.usage);
  }
  return body;
}

/** Whether the server has the assistant set up, and how many requests are left today. */
export function fetchAiStatus(): Promise<AiStatus> {
  return call<AiStatus>('');
}

/**
 * Runs an AI action. Actions the server keeps answers for may answer the same request from that
 * (`cached: true`, no AI tokens used); `fresh` asks the AI for a new answer instead.
 */
export function runAi<A extends AiAction>(
  action: A,
  input: Actions[A]['input'],
  { fresh = false }: { fresh?: boolean } = {},
): Promise<Actions[A]['output'] & { usage: AiUsage; cached?: boolean }> {
  return call(`/${action}${fresh ? '?fresh=1' : ''}`, { method: 'POST', body: JSON.stringify(input) });
}

/** The query key for fetchAiStatus, per signed-in user. */
export const aiStatusKey = (userId: string | null) => ['ai-status', userId] as const;

/** Whether the AI assistant is set up, and the signed-in user's AI tokens left today. Off for guests. */
export function useAiStatus(userId: string | null) {
  return useQuery({ queryKey: aiStatusKey(userId), queryFn: fetchAiStatus, enabled: userId !== null, retry: 1 });
}
