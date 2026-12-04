// Exercises written as numbered steps ("1. Install Python… 2. Open a terminal…") are answered
// step by step: a tick and a short note for each, put together as one answer to submit.

export type PromptSteps = { before: string; steps: string[]; after: string };
export type StepEntry = { done: boolean; note: string };

const ITEM = /^\s*(\d+)[.)]\s*(.*)$/;

/**
 * The first numbered list in an exercise (two or more steps), with the text before and after it.
 * A step's text may go on over more lines (indented), and may start on the line after its number.
 * Null when there is no such list.
 */
export function promptSteps(prompt: string): PromptSteps | null {
  const lines = prompt.split('\n');
  const start = lines.findIndex((l) => ITEM.test(l));
  if (start === -1) return null;
  const steps: string[] = [];
  let end = start;
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    const item = ITEM.exec(line);
    if (item) {
      steps.push(item[2].trim());
      end = i;
    } else if (line.trim() === '') {
      // A blank line: the list goes on only if another step (or its text) follows.
    } else if (steps.length > 0 && (/^\s/.test(line) || steps[steps.length - 1] === '')) {
      steps[steps.length - 1] = `${steps[steps.length - 1]} ${line.trim()}`.trim();
      end = i;
    } else {
      break;
    }
    i++;
  }
  const kept = steps.filter(Boolean);
  if (kept.length < 2) return null;
  return {
    before: lines.slice(0, start).join('\n').trim(),
    steps: kept,
    after: lines.slice(end + 1).join('\n').trim(),
  };
}

/** Whether anything was ticked or written yet. */
export const stepsStarted = (entries: StepEntry[], extra = '') => extra.trim() !== '' || entries.some((e) => e.done || e.note.trim() !== '');

/** The step-by-step answer as one text to submit (and to keep with the attempt). */
export function stepsAnswer(steps: string[], entries: StepEntry[], extra = ''): string {
  const parts = steps.map((step, i) => {
    const entry = entries[i] ?? { done: false, note: '' };
    const note = entry.note.trim();
    return `**Step ${i + 1}: ${step}**\n${entry.done ? '✓ Done' : '○ Not done yet'}${note ? `\n${note}` : ''}`;
  });
  if (extra.trim()) parts.push(`**Anything else**\n${extra.trim()}`);
  return parts.join('\n\n');
}
