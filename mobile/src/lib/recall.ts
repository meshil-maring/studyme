import type { FavoriteCard } from '@/data/types';
import { showTime } from '@/lib/path-view';
import { toPlainText } from '@/lib/rich-text';

/**
 * Active recall: you type the answer from memory before turning the card over, then see
 * how close you got. This compares what was typed with the card's answer, word by word,
 * forgiving case, punctuation, word order and small typos. It is a guide, not a grade:
 * you still rate the card yourself.
 */

export type RecallVerdict = 'match' | 'close' | 'off';

export type RecallResult = {
  verdict: RecallVerdict;
  /** Share of the answer's key words found in what was typed, 0 to 1. */
  score: number;
  /** Key words of the answer that weren't typed (a few, in the answer's order). */
  missed: string[];
};

/** Common little words that don't show whether you knew the answer. */
const STOP_WORDS = new Set(
  (
    'a an the and or but of to in on at by for with from as is are was were be been being it its ' +
    'this that these those there their they them he she his her we you your i my our which who whom ' +
    'what when where why how than then so if not no do does did has have had can could will would ' +
    'should may might must also into onto about over under up down out'
  ).split(' '),
);

const MATCH_AT = 0.8;
const CLOSE_AT = 0.4;
const MAX_MISSED = 5;

/** Lower case words, without formatting, punctuation or accents. */
export function recallWords(text: string): string[] {
  return toPlainText(text)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** The words that carry the answer: no little words, unless that's all there is. */
function keyWords(words: string[]): string[] {
  const keys = words.filter((w) => !STOP_WORDS.has(w));
  return keys.length > 0 ? keys : words;
}

/** At most one letter added, removed or changed (a small typo). */
function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** Same word, a plural or other ending ("cell" / "cells"), or a typo in a longer word. */
function sameWord(expected: string, typed: string): boolean {
  if (expected === typed) return true;
  const shorter = expected.length < typed.length ? expected : typed;
  const longer = shorter === expected ? typed : expected;
  if (shorter.length >= 4 && longer.startsWith(shorter) && longer.length - shorter.length <= 3) return true;
  return expected.length >= 5 && oneEditApart(expected, typed);
}

/** How close a typed answer is to the card's answer. */
export function compareRecall(typed: string, answer: string): RecallResult {
  const typedWords = recallWords(typed);
  const answerWords = recallWords(answer);
  if (typedWords.length === 0) return { verdict: 'off', score: 0, missed: unique(keyWords(answerWords)).slice(0, MAX_MISSED) };
  if (answerWords.length === 0) return { verdict: 'off', score: 0, missed: [] };
  if (typedWords.join(' ') === answerWords.join(' ')) return { verdict: 'match', score: 1, missed: [] };

  const expected = unique(keyWords(answerWords));
  const found = expected.filter((word) => typedWords.some((t) => sameWord(word, t)));
  const score = found.length / expected.length;
  const missed = expected.filter((word) => !found.includes(word)).slice(0, MAX_MISSED);
  const verdict: RecallVerdict = score >= MATCH_AT ? 'match' : score >= CLOSE_AT ? 'close' : 'off';
  return { verdict, score, missed };
}

function unique(words: string[]): string[] {
  return [...new Set(words)];
}

export const RECALL_LABELS: Record<RecallVerdict, string> = {
  match: 'Spot on',
  close: 'Partly right',
  off: 'Not quite',
};

/** The rating that usually fits, shown as a hint next to the rating buttons. */
export const RECALL_SUGGESTED_RATING = { match: 'easy', close: 'ok', off: 'hard' } as const;

// --- Recall me -----------------------------------------------------------------------
// While studying, "Recall me" brings a card back after a while: soon (a few minutes, in the same
// session too) or in a few days. A phone reminder goes off then (services/notifications.ts).

export type RecallDelay = { key: string; label: string; minutes: number };

const DAY_MINUTES = 24 * 60;

export const RECALL_DELAYS: RecallDelay[] = [
  { key: '1m', label: '1 min', minutes: 1 },
  { key: '5m', label: '5 min', minutes: 5 },
  { key: '10m', label: '10 min', minutes: 10 },
  { key: '1d', label: '1 day', minutes: DAY_MINUTES },
  { key: '3d', label: '3 days', minutes: 3 * DAY_MINUTES },
  { key: '7d', label: '7 days', minutes: 7 * DAY_MINUTES },
];

/** Delays this short also bring the card back later in the session it was asked for in. */
export const IN_SESSION_MAX_MINUTES = 10;

/** Milliseconds from `now` until `at`; 0 once it has passed. */
export function msUntil(at: Date, now: Date = new Date()): number {
  return Math.max(0, at.getTime() - now.getTime());
}

/** When a card asked to come back after `delay` should come back. */
export function recallTime(delay: RecallDelay, now: Date = new Date()): Date {
  return new Date(now.getTime() + delay.minutes * 60_000);
}

/** Whether a card's recall time has come. */
export function isRecallDue(recallAt: string | null | undefined, now: Date = new Date()): boolean {
  return !!recallAt && new Date(recallAt).getTime() <= now.getTime();
}

/** "3:05 pm" or "15:05". */
export function clockTime(date: Date): string {
  return showTime(date.getHours() * 60 + date.getMinutes());
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** The day a recall falls on, for headings: "Today", "Tomorrow", "Friday", "Mon, Dec 14". */
export function recallDayLabel(at: Date, now: Date = new Date()): string {
  const days = Math.round((startOfDay(at) - startOfDay(now)) / (24 * 60 * 60 * 1000));
  if (days <= 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days < 7) return at.toLocaleDateString([], { weekday: 'long' });
  return at.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

/** When it comes back, said shortly: "now", "in 4 min", "today 3:05 PM", "Tomorrow 9:00 AM". */
export function recallWhen(at: Date, now: Date = new Date()): string {
  const ms = at.getTime() - now.getTime();
  if (ms <= 0) return 'now';
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `in ${minutes} min`;
  const day = recallDayLabel(at, now);
  return `${day === 'Today' ? 'today' : day} ${clockTime(at)}`;
}

export type RecallSection = { key: string; title: string; due: boolean; data: FavoriteCard[] };

/** Ready now first, then the cards still to come, a heading per day. */
export function recallSections(cards: FavoriteCard[], now: Date): RecallSection[] {
  const ready: FavoriteCard[] = [];
  const days = new Map<string, RecallSection>();
  for (const card of cards) {
    if (!card.recallAt) continue;
    if (isRecallDue(card.recallAt, now)) {
      ready.push(card);
      continue;
    }
    const title = recallDayLabel(new Date(card.recallAt), now);
    const section = days.get(title) ?? { key: title, title, due: false, data: [] };
    section.data.push(card);
    days.set(title, section);
  }
  const sections = [...days.values()];
  return ready.length > 0 ? [{ key: 'ready', title: 'Ready to recall', due: true, data: ready }, ...sections] : sections;
}

/** What a reminder says for cards whose recall time has come, and where tapping it goes. */
export function recallMessage(cards: { id: string; deckId: string; front: string }[]): {
  title: string;
  body: string;
  url: string;
} {
  if (cards.length === 1) {
    const front = cards[0].front.replace(/\s+/g, ' ').trim();
    return {
      title: 'Time to recall',
      body: front.length > 120 ? `${front.slice(0, 117)}…` : front,
      url: `/study/${cards[0].deckId}?cards=${cards[0].id}`,
    };
  }
  return {
    title: `${cards.length} cards to recall`,
    body: 'Try to answer each from memory before you turn it over.',
    url: '/revise?recall=1',
  };
}
