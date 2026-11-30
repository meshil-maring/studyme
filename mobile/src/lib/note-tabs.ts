// A note's extra tabs, next to its text: "Key points", "Questions & answers" or any title. A Q&A
// tab's text is "Q: …" then "A: …" (an answer may run over several lines), a blank line between
// pairs; the server writes it the same way for AI apps (backend/src/mcp/tabs.ts).

export type TabKind = 'key_points' | 'qa' | 'custom';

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
  for (const line of body.split('\n')) {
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
