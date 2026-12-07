// The Calendar (app/calendar.tsx): everything in the app that has a day, put together day by day.
// - the student's own reminders, exams and study sessions (lib/calendar-reminders.ts), each repeat
//   on its day
// - learning-path sessions of active paths (lib/paths.ts)
// - "Recall me" cards, at the minute they come back (lib/recall.ts); those waiting from earlier
//   days are on today
// - flashcards and Memories questions coming due by spaced repetition (lib/srs.ts), counted as if
//   nothing is studied before then: today has everything due by today, a later day what comes due
//   on it
// - what was studied on past days (study_days)
// Worked out each time from what is stored, like the statistics: nothing here is saved.
import type { IconName } from '@/components/ui';

import {
  daysAway,
  isDoneOn,
  LINKS,
  nextOccurrence,
  occurrences,
  repeatWords,
  sessionLength,
  sessionSpan,
  type CalendarReminder,
} from './calendar-reminders';
import { addDays, dayKey, fromDayKey, monthStart } from './dates';
import { sessionUrl } from './path-alerts';
import { duration, SESSION_KINDS } from './path-view';
import type { PathSession } from './paths';
import { isRecallDue, recallMessage } from './recall';

/** 'study' is the student's own study session; 'session' a learning path's. */
export type AgendaKind = 'exam' | 'reminder' | 'study' | 'session' | 'recall' | 'due' | 'memories' | 'studied';
export type AgendaTone = 'primary' | 'calm' | 'cta' | 'alert' | 'warning';

export type AgendaItem = {
  /** Unique within its day. */
  key: string;
  kind: AgendaKind;
  day: string;
  /** Minutes after midnight; null = all day. */
  minute: number | null;
  /** A session's end, in minutes after midnight. */
  until?: number;
  title: string;
  detail: string;
  icon: IconName;
  tone: AgendaTone;
  /** What tapping it opens; null = nothing to open (it's only to know about). */
  href: string | null;
  /** Ticked off, or a session studied. */
  done: boolean;
  /** A missed or skipped session. */
  faded: boolean;
  /** The reminder, exam or study session it is (for its actions). */
  reminder?: CalendarReminder;
  /** The session it is. */
  session?: PathSession;
};

/** A "Recall me" card waiting to come back. */
export type RecallEntry = { id: string; deckId: string; deckName: string; front: string; recallAt: string };

/** What the Calendar is made from (data/calendar.ts loads it). */
export type CalendarSource = {
  reminders: CalendarReminder[];
  /** Active paths' sessions. */
  sessions: PathSession[];
  pathTitle: (pathId: string) => string;
  topicTitle: (nodeId: string | null) => string | null;
  recalls: RecallEntry[];
  /** Each reviewed flashcard's next due day (spaced repetition). */
  cardDue: string[];
  /** Each answered Memories question's next due day. */
  memoryDue: string[];
  /** Memories questions never answered that are today's to start. */
  memoryFresh: number;
  /** Study per day. */
  studied: ReadonlyMap<string, { cards: number; seconds: number }>;
};

/** What can be shown or hidden on the Calendar, each a few kinds of item. */
export type CalendarFilter = 'study' | 'reminders' | 'paths' | 'recall' | 'reviews' | 'studied';

export const CALENDAR_FILTERS: { key: CalendarFilter; label: string; icon: IconName; kinds: AgendaKind[] }[] = [
  { key: 'study', label: 'Study sessions', icon: 'book-outline', kinds: ['study'] },
  { key: 'reminders', label: 'Reminders', icon: 'alarm-outline', kinds: ['exam', 'reminder'] },
  { key: 'paths', label: 'Paths', icon: 'map-outline', kinds: ['session'] },
  { key: 'recall', label: 'Recall me', icon: 'refresh-circle-outline', kinds: ['recall'] },
  { key: 'reviews', label: 'Reviews due', icon: 'albums-outline', kinds: ['due', 'memories'] },
  { key: 'studied', label: 'Studied', icon: 'checkmark-done-outline', kinds: ['studied'] },
];

export const ALL_FILTERS: CalendarFilter[] = CALENDAR_FILTERS.map((f) => f.key);

/** Filters added after the shown ones were saved as a list: shown, as they weren't there to hide. */
const NEWER_THAN_LIST: CalendarFilter[] = ['study'];

/**
 * Saved filters read back: those not hidden, in order. They're saved as the hidden ones
 * ({ hidden: [...] }), so a filter added later shows; an older app saved the shown ones as a list.
 * All of them when what's saved is neither.
 */
export function tidyFilters(value: unknown): CalendarFilter[] {
  if (Array.isArray(value)) return ALL_FILTERS.filter((f) => value.includes(f) || NEWER_THAN_LIST.includes(f));
  const hidden = value && typeof value === 'object' ? (value as { hidden?: unknown }).hidden : undefined;
  return Array.isArray(hidden) ? ALL_FILTERS.filter((f) => !hidden.includes(f)) : [...ALL_FILTERS];
}

/** How the shown filters are saved: as the hidden ones (see tidyFilters). */
export const savedFilters = (shown: readonly CalendarFilter[]) => ({ hidden: ALL_FILTERS.filter((f) => !shown.includes(f)) });

/** The kinds the chosen filters show. */
export function shownKinds(filters: readonly CalendarFilter[]): Set<AgendaKind> {
  return new Set(CALENDAR_FILTERS.filter((f) => filters.includes(f.key)).flatMap((f) => f.kinds));
}

/** The colour each kind is marked with, on the month and in the list. */
export const KIND_TONES: Record<AgendaKind, AgendaTone> = {
  exam: 'alert',
  reminder: 'primary',
  study: 'calm',
  session: 'calm',
  recall: 'cta',
  due: 'warning',
  memories: 'warning',
  studied: 'calm',
};

const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

const oneLine = (text: string, max = 80) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** Order within a day: all-day items first, then by time; what was studied comes last. */
const ORDER: Record<AgendaKind, number> = { exam: 0, reminder: 1, study: 2, due: 3, memories: 4, recall: 5, session: 6, studied: 7 };

function compareItems(a: AgendaItem, b: AgendaItem): number {
  const band = (i: AgendaItem) => (i.kind === 'studied' ? 2 : i.minute === null ? 0 : 1);
  return band(a) - band(b) || (a.minute ?? 0) - (b.minute ?? 0) || ORDER[a.kind] - ORDER[b.kind] || a.title.localeCompare(b.title);
}

/** A study session on its day: from its start to its end, what it opens and how it repeats. */
function studyItem(r: CalendarReminder, day: string): AgendaItem {
  const span = sessionSpan(r);
  const about = r.link && r.link.title.trim().toLowerCase() !== r.title.trim().toLowerCase() ? r.link.title : '';
  return {
    key: `reminder:${r.id}`,
    kind: 'study',
    day,
    minute: r.minute,
    ...(span ? { until: span.to } : {}),
    title: r.title,
    detail: ['Study session', span ? sessionLength(span.from, span.to) : '', about, repeatWords(r)].filter(Boolean).join(' · '),
    icon: r.link ? LINKS[r.link.kind].icon : 'book-outline',
    tone: 'calm',
    href: null,
    done: isDoneOn(r, day),
    faded: false,
    reminder: r,
  };
}

function reminderItem(r: CalendarReminder, day: string, today: string, now: Date): AgendaItem {
  if (r.kind === 'study') return studyItem(r, day);
  const exam = r.kind === 'exam';
  const done = isDoneOn(r, day);
  const about = r.link?.title ?? '';
  const detail = exam
    ? ['Exam', day >= today && !done ? daysAway(day, now) : '', about].filter(Boolean).join(' · ')
    : [about, repeatWords(r), r.parentId ? 'Revision' : ''].filter(Boolean).join(' · ');
  return {
    key: `reminder:${r.id}`,
    kind: exam ? 'exam' : 'reminder',
    day,
    minute: r.minute,
    title: r.title,
    detail: detail || oneLine(r.details) || 'Reminder',
    icon: exam ? 'school-outline' : r.link ? LINKS[r.link.kind].icon : 'alarm-outline',
    tone: exam ? 'alert' : 'primary',
    href: null,
    done,
    faded: false,
    reminder: r,
  };
}

function sessionItem(s: PathSession, source: CalendarSource): AgendaItem {
  const kind = SESSION_KINDS[s.kind];
  const topic = source.topicTitle(s.nodeId);
  const status = s.status === 'done' ? 'Done' : s.status === 'missed' ? 'Missed' : s.status === 'skipped' ? 'Skipped' : s.edited ? 'Moved' : '';
  return {
    key: `session:${s.id}`,
    kind: 'session',
    day: s.day,
    minute: s.startMinute,
    until: s.startMinute + s.minutes,
    title: `${kind.label}${topic ? `: ${topic}` : ''}`,
    detail: [source.pathTitle(s.pathId), `${s.minutes} min`, status].filter(Boolean).join(' · '),
    icon: kind.icon,
    tone: 'calm',
    // One still to come opens its topic; the rest, the path's schedule (to see, move or replan).
    href: s.status === 'planned' ? sessionUrl(s) : `/paths/${s.pathId}/schedule`,
    done: s.status === 'done',
    faded: s.status === 'missed' || s.status === 'skipped',
    session: s,
  };
}

function recallItem(cards: RecallEntry[], day: string, minute: number | null, now: Date): AgendaItem {
  const ready = cards.every((c) => isRecallDue(c.recallAt, now));
  const decks = [...new Set(cards.map((c) => c.deckName))];
  return {
    key: `recall:${minute ?? 'waiting'}`,
    kind: 'recall',
    day,
    minute,
    title: cards.length === 1 ? oneLine(cards[0].front) : `Recall ${count(cards.length, 'card')}`,
    detail: [decks.slice(0, 2).join(', ') + (decks.length > 2 ? ` +${decks.length - 2}` : ''), ready ? 'Ready now' : 'Recall me'].filter(Boolean).join(' · '),
    icon: ready ? 'alarm' : 'alarm-outline',
    tone: 'cta',
    // Ready ones are studied straight away; those still to come are on the Recall me screen.
    href: ready ? recallMessage(cards).url : '/recall',
    done: false,
    faded: false,
  };
}

/** Each day from `from` to `to` (YYYY-MM-DD) that has something, with its items in order. */
export function calendarAgenda(source: CalendarSource, from: string, to: string, now: Date): Map<string, AgendaItem[]> {
  const today = dayKey(now);
  const days = new Map<string, AgendaItem[]>();
  const add = (item: AgendaItem) => {
    if (item.day < from || item.day > to) return;
    const list = days.get(item.day);
    if (list) list.push(item);
    else days.set(item.day, [item]);
  };
  const hasToday = today >= from && today <= to;

  for (const r of source.reminders) for (const day of occurrences(r, from, to)) add(reminderItem(r, day, today, now));

  for (const s of source.sessions) {
    // Like a path's schedule: a skipped session drops out once its day has passed.
    if (s.status === 'skipped' && s.day < today) continue;
    add(sessionItem(s, source));
  }

  // "Recall me", one item per minute; those waiting since an earlier day together on today.
  const groups = new Map<string, { day: string; minute: number | null; cards: RecallEntry[] }>();
  for (const card of source.recalls) {
    const at = new Date(card.recallAt);
    if (!Number.isFinite(at.getTime())) continue;
    let day = dayKey(at);
    let minute: number | null = at.getHours() * 60 + at.getMinutes();
    if (day < today && isRecallDue(card.recallAt, now)) {
      day = today;
      minute = null;
    }
    const key = `${day}@${minute}`;
    const group = groups.get(key) ?? { day, minute, cards: [] };
    group.cards.push(card);
    groups.set(key, group);
  }
  for (const { day, minute, cards } of groups.values()) add(recallItem(cards, day, minute, now));

  // Flashcards and Memories coming due.
  const comingDue = (dueDays: string[]) => {
    const byDay = new Map<string, number>();
    let byToday = 0;
    for (const due of dueDays) {
      if (due <= today) byToday += 1;
      else if (due >= from && due <= to) byDay.set(due, (byDay.get(due) ?? 0) + 1);
    }
    return { byToday, byDay };
  };
  const cards = comingDue(source.cardDue);
  if (hasToday && cards.byToday > 0) {
    add({
      key: 'due',
      kind: 'due',
      day: today,
      minute: null,
      title: `${count(cards.byToday, 'flashcard')} due`,
      detail: 'Revise them today, while they still come back easily',
      icon: 'albums-outline',
      tone: 'warning',
      href: '/revise?due=1',
      done: false,
      faded: false,
    });
  }
  for (const [day, n] of cards.byDay) {
    add({
      key: 'due',
      kind: 'due',
      day,
      minute: null,
      title: `${count(n, 'flashcard')} ${n === 1 ? 'comes' : 'come'} due`,
      detail: 'Spaced repetition brings them back on this day',
      icon: 'albums-outline',
      tone: 'warning',
      href: null,
      done: false,
      faded: false,
    });
  }
  const memories = comingDue(source.memoryDue);
  if (hasToday && memories.byToday + source.memoryFresh > 0) {
    add({
      key: 'memories',
      kind: 'memories',
      day: today,
      minute: null,
      title: `${count(memories.byToday + source.memoryFresh, 'Memories question')} to answer`,
      detail: [memories.byToday > 0 ? `${memories.byToday} coming back` : '', source.memoryFresh > 0 ? `${source.memoryFresh} new` : ''].filter(Boolean).join(' · '),
      icon: 'repeat-outline',
      tone: 'warning',
      href: '/memories',
      done: false,
      faded: false,
    });
  }
  for (const [day, n] of memories.byDay) {
    add({
      key: 'memories',
      kind: 'memories',
      day,
      minute: null,
      title: `${count(n, 'Memories question')} ${n === 1 ? 'comes' : 'come'} back`,
      detail: 'Answer them on this day to keep them',
      icon: 'repeat-outline',
      tone: 'warning',
      href: null,
      done: false,
      faded: false,
    });
  }

  // What was studied, up to today.
  for (const [day, s] of source.studied) {
    if (day > today) continue;
    const minutes = Math.round(s.seconds / 60);
    if (minutes < 1 && s.cards === 0) continue;
    add({
      key: 'studied',
      kind: 'studied',
      day,
      minute: null,
      title: minutes > 0 ? `Studied ${duration(minutes)}` : `Reviewed ${count(s.cards, 'card')}`,
      detail: minutes > 0 && s.cards > 0 ? `${count(s.cards, 'card')} reviewed` : 'Counts towards your streak',
      icon: 'checkmark-done-outline',
      tone: 'calm',
      href: '/consistency',
      done: true,
      faded: false,
    });
  }

  for (const list of days.values()) list.sort(compareItems);
  return days;
}

/** The colours of a day's marks on the month, most important first, each once (at most four). */
export function dayMarks(items: AgendaItem[]): AgendaTone[] {
  const kinds = [...new Set(items.filter((i) => i.kind !== 'studied').map((i) => i.kind))].sort((a, b) => ORDER[a] - ORDER[b]);
  return [...new Set(kinds.map((k) => KIND_TONES[k]))].slice(0, 4);
}

/** A month's days in weeks from Sunday, with null before the 1st and after the last day. */
export function monthCells(month: Date): (string | null)[] {
  const first = monthStart(month);
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: first.getDay() }, () => null),
    ...Array.from({ length: days }, (_, i) => dayKey(addDays(first, i))),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

/** The first and last day of the month `day` is in. */
export function monthRange(day: string): { from: string; to: string } {
  const first = monthStart(fromDayKey(day));
  return { from: dayKey(first), to: dayKey(new Date(first.getFullYear(), first.getMonth() + 1, 0)) };
}

/** Exams to come in the next `days` days that aren't ticked off, the soonest first. */
export function examsAhead(reminders: CalendarReminder[], now: Date, days = 30): { reminder: CalendarReminder; day: string }[] {
  const today = dayKey(now);
  const last = dayKey(addDays(now, days));
  return reminders
    .filter((r) => r.kind === 'exam')
    .map((r) => ({ reminder: r, day: nextOccurrence(r, today) }))
    .filter((x): x is { reminder: CalendarReminder; day: string } => x.day !== null && x.day <= last && !isDoneOn(x.reminder, x.day))
    .sort((a, b) => a.day.localeCompare(b.day) || (a.reminder.minute ?? -1) - (b.reminder.minute ?? -1));
}
