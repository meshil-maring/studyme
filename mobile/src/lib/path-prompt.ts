// Planning a learning path with ChatGPT or Claude (the "ChatGPT or Claude" tab of app/paths/new.tsx).
// The student describes the goal and their time, and this writes the prompt they copy or open in the
// AI app, which plans the path through the StudyMeAI connector (backend/src/mcp/path-tools.ts): it
// drafts the roadmap, shows it, saves it only once the student says yes, then puts the sessions on
// their calendar. The prompt already answers what the connector tells the AI app to ask first
// (level, study days and times, time zone, lesson language), so it can start planning straight away.
import { WEEKDAY_NAMES } from './dates';
import { DURATION_CHOICES, PRACTICE_CHOICES } from './path-plan';
import { clock, duration, WEEKDAY_OPTIONS } from './path-view';
import { windowsTotal, type Level, type TargetLevel, type TimeWindow } from './paths';

/** Goals to tap, each with a level, a target and a length that suit it. */
export const PATH_PROMPT_EXAMPLES: { chip: string; goal: string; level: Level; target: TargetLevel; weeks: number }[] = [
  {
    chip: 'Python from zero',
    goal: 'Learn Python from scratch so I can write my own scripts and small programs',
    level: 'beginner',
    target: 'advanced',
    weeks: 13,
  },
  {
    chip: 'Web development',
    goal: 'Learn JavaScript for web development and build my own website',
    level: 'beginner',
    target: 'intermediate',
    weeks: 8,
  },
  {
    chip: 'Coding interviews',
    goal: 'Get good at data structures and algorithms for coding interviews',
    level: 'intermediate',
    target: 'advanced',
    weeks: 8,
  },
  {
    chip: 'Chemistry exam',
    goal: 'Prepare for my university chemistry exam',
    level: 'intermediate',
    target: 'advanced',
    weeks: 4,
  },
];

/** What to ask next in the same chat, once the path is saved: lessons, practice, progress, changes. */
export const PATH_FOLLOW_UPS = [
  'Write the lessons for the first module of my new learning path.',
  'Add 3 practice exercises to each topic in the first module.',
  'How am I doing on my learning path? What should I revise this week?',
  'I can’t study tomorrow evening. Move that session to 7:00.',
  'Add a project module at the end, and give me two more weeks.',
];

export type PathPromptInput = {
  goal: string;
  level: Level;
  target: TargetLevel;
  /** Study days, 0 = Sunday. */
  days: number[];
  /** When they study on those days. */
  windows: TimeWindow[];
  /** How long it should take, in weeks; 0 = the AI app suggests. */
  weeks: number;
  /** Ways of learning picked, e.g. "Examples first". */
  styles?: string[];
  /** Share of each topic's time for practice; 0.5 (the usual) isn't mentioned. */
  practiceShare?: number;
  /** The language to learn in, e.g. "English"; empty leaves it to the AI app to ask. */
  language?: string;
  /** Titles of the student's notes to follow, e.g. a course outline. */
  notes?: string[];
  /** Anything else, in the student's words. */
  extra?: string;
  /** The phone's time zone, e.g. "Asia/Kolkata", so sessions land at the student's times. */
  timeZone: string | null;
};

/** "a", "a and b", "a, b and c". */
function listWords(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * What the student typed, on one line (typed line breaks would split the prompt's parts): each line
 * they typed ends like a sentence, e.g. "My exam is on 15 March⏎I like analogies" becomes
 * "My exam is on 15 March. I like analogies."
 */
function sentence(text: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  return lines
    .map((l, i) => (i < lines.length - 1 ? (/[.!?,;:]$/.test(l) ? l : `${l}.`) : /[.!?]$/.test(l) ? l : `${l.replace(/[,;:]+$/, '')}.`))
    .join(' ');
}

/** The study days, Monday first: "every day", "Monday to Friday", "Monday, Wednesday and Friday". */
export function daysInWords(days: number[]): string {
  const picked = WEEKDAY_OPTIONS.filter((o) => days.includes(o.day));
  if (picked.length === 7) return 'every day';
  const names = picked.map((o) => WEEKDAY_NAMES[o.day]);
  const at = picked.map((o) => WEEKDAY_OPTIONS.indexOf(o));
  const inARow = at.every((p, i) => i === 0 || p === at[i - 1] + 1);
  return picked.length >= 3 && inARow ? `${names[0]} to ${names[names.length - 1]}` : listWords(names);
}

/** The study times in order, in 24-hour time: "18:00–19:00", "07:00–08:00 and 19:00–20:30". */
export function timesInWords(windows: TimeWindow[]): string {
  return listWords([...windows].sort((a, b) => a.from - b.from).map((w) => `${clock(w.from)}–${clock(w.to)}`));
}

function lengthWords(weeks: number): string {
  if (weeks <= 0) return 'Length: suggest how long it should take.';
  const label = DURATION_CHOICES.find((d) => d.value === weeks)?.label ?? `${weeks} weeks`;
  return `Length: about ${label} (${weeks * 7} days).`;
}

function practiceWords(share: number | undefined): string {
  if (share === undefined || share === 0.5) return '';
  const label = PRACTICE_CHOICES.find((p) => p.value === share)?.label;
  return `Practice: about ${Math.round(share * 100)}% of each topic’s time${label ? ` (${label.toLowerCase()})` : ''}.`;
}

function notesWords(titles: string[]): string {
  const quoted = titles.map((t) => t.trim()).filter(Boolean).map((t) => `"${t}"`);
  if (quoted.length === 0) return '';
  const one = quoted.length === 1;
  return `Read my StudyMe ${one ? 'note' : 'notes'} ${listWords(quoted)} first, and follow ${one ? 'it where it fits' : 'them where they fit'}.`;
}

/** Joins the parts of one line, leaving out empty ones. */
const line = (...parts: string[]) => parts.filter(Boolean).join(' ');

/**
 * What to ask ChatGPT or Claude so they plan the path in the student's account: one line per part
 * (goal, level, time, and so on), then how to go about it. The AI app shows the roadmap first and
 * saves it only when the student says yes (the connector refuses to save one it hasn't shown).
 */
export function pathPrompt(input: PathPromptInput): string {
  const goal = sentence(input.goal) || '[what you want to learn]';
  const time =
    input.days.length > 0 && input.windows.length > 0
      ? `Study time: ${daysInWords(input.days)}, ${timesInWords(input.windows)} (${duration(windowsTotal(input.windows))} a day).`
      : '';
  const styles = (input.styles ?? []).map((s) => s.charAt(0).toLowerCase() + s.slice(1));
  const language = input.language?.trim().replace(/\s+/g, ' ');
  const extra = sentence(input.extra ?? '');
  return [
    'Using StudyMeAI, plan a learning path for me in my StudyMe account.',
    `Goal: ${goal}`,
    `Level: ${input.level} now; I want to reach ${input.target}.`,
    line(time, lengthWords(input.weeks)),
    line(input.timeZone ? `My time zone is ${input.timeZone}.` : '', language ? `Teach me in ${language}.` : ''),
    line(styles.length > 0 ? `How I like to learn: ${listWords(styles)}.` : '', practiceWords(input.practiceShare)),
    notesWords(input.notes ?? []),
    extra ? `Also: ${extra}` : '',
    'Build it up from my level, with practice in every topic, a project at the end of each module and a milestone for each stage.',
    'Show me the roadmap first and wait for my OK before you save it. When I say yes, save it, plan my study sessions on my StudyMe calendar, and give me the link to open it.',
  ]
    .filter(Boolean)
    .join('\n');
}
