// A note's extra tabs, next to its text: "Key points", "Questions & answers", "Quiz" or any title. A
// Q&A tab's text is "Q: …" then "A: …" (an answer may run over several lines), a blank line between
// pairs; a Quiz tab's is JSON (lib/tab-quiz.ts). The server writes them the same way for AI apps
// (backend/src/mcp/tabs.ts).

import { mendLatex } from '@/lib/math-text';
import { typesetPlainMath } from '@/lib/plain-math';
import { rightAnswer } from '@/lib/quiz';
import { parseTabQuiz } from '@/lib/tab-quiz';

export type TabKind = 'key_points' | 'qa' | 'quiz' | 'custom';

export type NoteTab = {
  id: string;
  noteId: string;
  kind: TabKind;
  title: string;
  body: string;
  position: number;
  /** null = made in the app; else the AI app's name. */
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type QuestionAnswer = { question: string; answer: string };

export const MAX_TABS_PER_NOTE = 10;

export const TAB_KINDS: { kind: TabKind; title: string; hint: string }[] = [
  { kind: 'key_points', title: 'Key points', hint: 'The most important points, short' },
  { kind: 'qa', title: 'Questions & answers', hint: 'Test yourself: answers stay hidden until tapped' },
  { kind: 'quiz', title: 'Quiz', hint: 'Fill in the blank, multiple choice and more: answer, then check' },
  { kind: 'custom', title: '', hint: 'Any page, e.g. Formulas or Past exam questions' },
];

export const defaultTabTitle = (kind: TabKind) => TAB_KINDS.find((k) => k.kind === kind)?.title ?? '';

export function formatQuestions(items: QuestionAnswer[]): string {
  return items
    .filter((qa) => qa.question.trim() || qa.answer.trim())
    .map((qa) => `Q: ${qa.question.replace(/\s*\n\s*/g, ' ').trim()}\nA: ${qa.answer.trim()}`)
    .join('\n\n');
}

export function parseQuestions(body: string): QuestionAnswer[] {
  const out: QuestionAnswer[] = [];
  let current: QuestionAnswer | null = null;
  let inAnswer = false;
  for (const line of mendLatex(body).split('\n')) {
    const q = /^\s*Q:\s?(.*)$/.exec(line);
    const a = /^\s*A:\s?(.*)$/.exec(line);
    if (q) {
      if (current) out.push(current);
      current = { question: q[1].trim(), answer: '' };
      inAnswer = false;
    } else if (a && current && !inAnswer) {
      current.answer = a[1];
      inAnswer = true;
    } else if (current && inAnswer) {
      current.answer += `\n${line}`;
    } else if (current && line.trim()) {
      current.question += ` ${line.trim()}`;
    }
  }
  if (current) out.push(current);
  return out.map((qa) => ({ question: qa.question.trim(), answer: qa.answer.trim() })).filter((qa) => qa.question);
}

/** "7. " at the start of a question: the reader numbers its exercises itself. */
const QUESTION_NUMBER = /^\s*(?:\*\*)?(?:Q\s*)?\d+[.)](?:\*\*)?\s+/i;

/**
 * A tab's text for the textbook reader. A Q&A tab's questions become numbered exercises (without
 * a number of their own in front), each answer folded inside until opened. Maths written as plain
 * text ("Mean = Σfx / Σf") is typeset, the way it is in notes.
 */
export function tabTextbookBody(tab: Pick<NoteTab, 'kind' | 'body'>): string {
  if (tab.kind === 'quiz') {
    // The app shows a Quiz tab to answer (components/notes/note-tabs.tsx); as text, each question
    // with its right answer folded.
    return parseTabQuiz(tab.body)
      .questions.map((q) => {
        const options = q.type === 'mcq' ? `\n\n${q.options.map((o) => `- ${o}`).join('\n')}` : '';
        return `:::exercise\n${typesetPlainMath(q.question)}${options}\n\n:::answer\n${typesetPlainMath(rightAnswer(q))}\n:::\n:::`;
      })
      .join('\n\n');
  }
  if (tab.kind !== 'qa') return typesetPlainMath(tab.body);
  return parseQuestions(tab.body)
    .map((qa) => {
      const question = typesetPlainMath(qa.question.replace(QUESTION_NUMBER, ''));
      const answer = typesetPlainMath(qa.answer);
      return `:::exercise\n${question}\n${answer ? `\n:::answer\n${answer}\n:::\n` : ''}:::`;
    })
    .join('\n\n');
}

export function tabBodyFromTextbook(tab: Pick<NoteTab, 'kind' | 'body'>, text: string): string | null {
  // A Quiz tab is changed in its own editor, never as text.
  if (tab.kind === 'quiz') return null;
  if (tab.kind !== 'qa') return text;
  // The questions' own numbers, put back in front of them.
  const numbers = parseQuestions(tab.body).map((qa) => QUESTION_NUMBER.exec(qa.question)?.[0] ?? '');
  const items: QuestionAnswer[] = [];
  const lines = text.split('\n');
  let i = 0;
  const until = (stop: (line: string) => boolean) => {
    const out: string[] = [];
    while (i < lines.length && !stop(lines[i])) out.push(lines[i++]);
    return out.join('\n').trim();
  };
  while (i < lines.length) {
    if (!lines[i].trim()) {
      i++;
      continue;
    }
    if (lines[i].trim() !== ':::exercise') return null;
    i++;
    const question = until((line) => /^:::\s*(answer)?\s*$/.test(line.trim()));
    let answer = '';
    if (lines[i]?.trim() === ':::answer') {
      i++;
      answer = until((line) => line.trim() === ':::');
      i++;
    }
    if (lines[i]?.trim() !== ':::') return null;
    i++;
    items.push({ question: (numbers[items.length] ?? '') + question, answer });
  }
  return formatQuestions(items);
}
