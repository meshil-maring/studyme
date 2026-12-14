// Achievements, experience points (XP) and levels, worked out from the study history. Nothing is
// stored, so every device arrives at the same answer: each is earned exactly once, on the day the
// history first reaches it.
import type { StudyData, Win } from '@/data/analytics';

import { completedChallenges } from './consistency';
import { addDays, dayKey, fromDayKey, WEEKDAY_NAMES, weekStart } from './dates';
import { goalDays, goalsOn } from './goals';
import type { SkipStep } from './paths';
import { dayStreakReached, goalStreaks, type Streaks } from './streaks';

export type Category = 'streak' | 'time' | 'cards' | 'paths' | 'practice' | 'quiz' | 'consistency' | 'challenge';

export const CATEGORY_NAMES: Record<Category, string> = {
  streak: 'Streaks',
  time: 'Study time',
  cards: 'Flashcards',
  paths: 'Learning paths',
  practice: 'Practice',
  quiz: 'Quizzes',
  consistency: 'Consistency',
  challenge: 'Challenges',
};

export type Achievement = {
  id: string;
  title: string;
  category: Category;
  target: number;
  value: number;
  /** The day it was earned, or null. */
  earnedOn: string | null;
  /** The top one in its category, for the most dedicated: worth far more XP. */
  unbreakable?: boolean;
};

/**
 * XP for each thing. The point is studying regularly, so that earns the most: every real study day
 * adds a streak bonus that grows with the streak, and meeting the daily goal adds more. Cards and
 * minutes beyond a day's limit add nothing, so cramming once doesn't beat a little every day, and
 * ticking things off without studying earns nothing.
 */
export const XP = {
  card: 1,
  cardsPerDay: 150,
  minute: 1,
  minutesPerDay: 120,
  /** Per streak day (daily goal reached), times the day's place in the streak (up to `streakDays`). */
  streakDay: 3,
  streakDays: 10,
  goalDay: 15,
  challenge: 25,
  achievement: 50,
  unbreakable: 500,
  /** A quiz: the base plus up to `quizScore` for the score. Once per quiz a day. */
  quiz: 5,
  quizScore: 15,
  /** An exercise solved without seeing the solution, the first time. */
  exercise: { easy: 10, medium: 20, hard: 30 } as Record<string, number>,
  topic: 20,
  project: 50,
  /** A planned path session done. */
  session: 10,
  /** A path finished with at least this share of its topics done. */
  path: 150,
  pathDoneShare: 0.8,
  /** Lost: a planned path session missed. Not when a session making up for it is done, or the path
   * was studied that day for at least `missedExcuseMinutes` anyway. */
  missedSession: -5,
  /** Lost: a step of a path topic skipped; back when the skip is undone or the step is done. */
  skippedStep: { learn: -5, practise: -10, quiz: -10 } as Record<SkipStep, number>,
  /** Lost: a streak of `lostStreakDays` or more ended (a freeze covering the day saves it). */
  lostStreak: -20,
  lostStreakDays: 3,
  missedExcuseMinutes: 10,
} as const;

/** What skipping a step costs, in words: "5 to 10". */
export const SKIP_COST = (() => {
  const costs = Object.values(XP.skippedStep).map(Math.abs);
  return `${Math.min(...costs)} to ${Math.max(...costs)}`;
})();

/** The streak bonus for a real study day at `place` in the streak (1 = its first day). */
export const streakBonus = (place: number) => Math.min(place, XP.streakDays) * XP.streakDay;

export const quizXp = (percent: number) => XP.quiz + Math.round((XP.quizScore * Math.max(0, Math.min(100, percent))) / 100);
export const exerciseXp = (difficulty: string) => XP.exercise[difficulty] ?? XP.exercise.medium;

export type XpSource = 'streak' | 'goals' | 'cards' | 'time' | 'paths' | 'practice' | 'quizzes' | 'challenges' | 'badges' | 'missed' | 'skipped' | 'lostStreak';

export const XP_SOURCES: Record<XpSource, string> = {
  streak: 'Streak bonus',
  goals: 'Daily goals met',
  cards: 'Flashcards',
  time: 'Study time',
  paths: 'Learning paths',
  practice: 'Practice',
  quizzes: 'Quizzes',
  challenges: 'Challenges',
  badges: 'Badges',
  missed: 'Missed study sessions',
  skipped: 'Steps skipped',
  lostStreak: 'Streaks lost',
};

/** The sources that take XP away. */
export const XP_LOSSES: XpSource[] = ['missed', 'skipped', 'lostStreak'];

/** For a lost streak, `streak` is how many days it had reached. */
type Earning = { day: string; source: XpSource; xp: number; kind?: Win['kind']; streak?: number };

/** XP taken away on `day` (`xp` is negative). */
export type XpLoss = { day: string; source: XpSource; xp: number; streak?: number };

/**
 * The wins that count: a topic only when finished on a day of study, a missed session only when
 * the path wasn't studied that day anyway.
 */
function countedWins(data: StudyData): Win[] {
  const pathDay = new Map<string, number>();
  for (const t of data.time) if (t.pathId) pathDay.set(`${t.pathId}:${t.day}`, (pathDay.get(`${t.pathId}:${t.day}`) ?? 0) + t.seconds);
  for (const w of data.wins) if (w.kind === 'session' && w.pathId) pathDay.set(`${w.pathId}:${w.day}`, Infinity);
  return data.wins.filter((w) => {
    if (w.kind === 'topic' || w.kind === 'project') return data.activity.has(w.day);
    if (w.kind === 'missed') return (pathDay.get(`${w.pathId}:${w.day}`) ?? 0) < XP.missedExcuseMinutes * 60;
    return true;
  });
}

/** The XP each win earns: a quiz at most once a day (its best score), an exercise only once. */
function winEarnings(wins: Win[]): Earning[] {
  const out: Earning[] = [];
  const bestQuiz = new Map<string, Earning>();
  const solved = new Set<string>();
  for (const win of wins) {
    if (win.kind === 'quiz') {
      const key = `${win.id}:${win.day}`;
      const xp = quizXp(win.percent ?? 0);
      const before = bestQuiz.get(key);
      if (!before) {
        const earning = { day: win.day, source: 'quizzes' as const, xp, kind: win.kind };
        bestQuiz.set(key, earning);
        out.push(earning);
      } else before.xp = Math.max(before.xp, xp);
    } else if (win.kind === 'exercise') {
      if (solved.has(win.id)) continue;
      solved.add(win.id);
      out.push({ day: win.day, source: 'practice', xp: exerciseXp(win.difficulty ?? 'medium'), kind: win.kind });
    } else if (win.kind === 'missed') {
      out.push({ day: win.day, source: 'missed', xp: XP.missedSession, kind: win.kind });
    } else if (win.kind === 'skipped') {
      if (win.step) out.push({ day: win.day, source: 'skipped', xp: XP.skippedStep[win.step], kind: win.kind });
    } else {
      const xp = win.kind === 'topic' ? XP.topic : win.kind === 'project' ? XP.project : win.kind === 'session' ? XP.session : XP.path;
      out.push({ day: win.day, source: 'paths', xp, kind: win.kind });
    }
  }
  return out;
}

export type XpSummary = {
  level: number;
  points: number;
  /** The points the level started at, and the next one starts at. */
  from: number;
  next: number;
  today: number;
  week: number;
  /** Per source; the losses are negative. */
  bySource: Record<XpSource, number>;
  /** XP lost this week (negative or 0). */
  lostThisWeek: number;
  /** What lost it, oldest first (see lossLines). */
  lossesThisWeek: XpLoss[];
  /** Where today stands, to nudge a study day. */
  todayPlan: {
    /** Today's study reached the daily goal, so today counts for the streak. */
    goalMet: boolean;
    goalMinutes: number;
    /** Minutes still to study today to reach the goal. */
    minutesLeft: number;
    /** The streak bonus today's study earns (or earned), and tomorrow's if the streak goes on. */
    streakBonus: number;
    tomorrowBonus: number;
    /** A streak of `XP.lostStreakDays`+ that ends tonight without study (no freeze left). */
    atRisk: number | null;
  };
};

/** The points needed to reach a level: 0, 100, 300, 600, 1000 … */
export const pointsForLevel = (level: number) => 50 * level * (level - 1);

export function levelFor(points: number) {
  let level = 1;
  while (points >= pointsForLevel(level + 1)) level += 1;
  return { level, points, from: pointsForLevel(level), next: pointsForLevel(level + 1) };
}

/** The first day a running total of `amounts` reaches `target`. `amounts` is oldest first. */
function dayReached(amounts: [day: string, amount: number][], target: number): string | null {
  let total = 0;
  for (const [day, amount] of amounts) {
    total += amount;
    if (total >= target) return day;
  }
  return null;
}

/**
 * The streaks of `XP.lostStreakDays` or more that were lost: the day each was lost (the first missed
 * day no freeze covered), and how long it had been.
 */
function lostStreaks(streak: Streaks, todayKey: string): { day: string; length: number }[] {
  const frozen = new Set(streak.frozen);
  const lost: { day: string; length: number }[] = [];
  for (const run of streak.runs) {
    if (run.studied.length < XP.lostStreakDays) continue;
    let day = dayKey(addDays(fromDayKey(run.end), 1));
    while (frozen.has(day)) day = dayKey(addDays(fromDayKey(day), 1));
    // Today isn't missed until it is over.
    if (day < todayKey) lost.push({ day, length: run.studied.length });
  }
  return lost;
}

export function achievements(data: StudyData, today: Date) {
  const days = [...data.activity.values()].sort((a, b) => a.day.localeCompare(b.day));
  const streak = goalStreaks(data.activity, data.goals, today);
  const met = goalDays(data.activity, data.goals);
  const challenges = completedChallenges(data.activity);
  const studyDays = days.map((d): [string, number] => [d.day, 1]);
  const time = days.map((d): [string, number] => [d.day, d.seconds / 3600]);
  const cards = days.map((d): [string, number] => [d.day, d.cards]);
  const wins = winEarnings(countedWins(data));
  const total = (amounts: [string, number][]) => amounts.reduce((sum, [, n]) => sum + n, 0);
  const each = (list: { day: string }[]) => list.map((w): [string, number] => [w.day, 1]);
  const kinds = (...k: Win['kind'][]) => data.wins.filter((w) => k.includes(w.kind));
  const firstSolves = wins.filter((w) => w.source === 'practice');
  const quizDays = wins.filter((w) => w.source === 'quizzes');

  const counted = (
    category: Category,
    amounts: [string, number][],
    list: [id: string, title: string, target: number, unbreakable?: 'unbreakable'][],
  ): Achievement[] =>
    list.map(([id, title, target, top]) => ({
      id,
      title,
      category,
      target,
      value: Math.min(target, Math.floor(total(amounts))),
      earnedOn: dayReached(amounts, target),
      ...(top ? { unbreakable: true } : {}),
    }));

  const U = 'unbreakable' as const;
  const list: Achievement[] = [
    ...counted('consistency', studyDays, [
      ['first-session', 'First study session', 1],
      ['days-100', 'Studied on 100 days', 100],
    ]),
    ...([3, 7, 30, 100, 180, 365] as const).map(
      (target): Achievement => ({
        id: `streak-${target}`,
        title: target === 365 ? 'Unbreakable: 365-day streak' : `${target}-day streak`,
        category: 'streak',
        target,
        value: Math.min(target, streak.longest),
        earnedOn: dayStreakReached(streak.runs, target),
        ...(target === 365 ? { unbreakable: true } : {}),
      }),
    ),
    ...counted('time', time, [
      ['time-1', '1 hour of study', 1],
      ['time-10', '10 hours of study', 10],
      ['time-50', '50 hours of study', 50],
      ['time-100', '100 hours of study', 100],
      ['time-500', 'Unbreakable: 500 hours of study', 500, U],
    ]),
    ...counted('cards', cards, [
      ['cards-100', 'First 100 flashcards reviewed', 100],
      ['cards-500', '500 flashcards reviewed', 500],
      ['cards-1000', '1,000 flashcards reviewed', 1000],
      ['cards-5000', '5,000 flashcards reviewed', 5000],
      ['cards-10000', 'Unbreakable: 10,000 flashcards reviewed', 10000, U],
    ]),
    ...counted('paths', each(kinds('topic', 'project')), [
      ['topics-1', 'First path topic finished', 1],
      ['topics-25', '25 path topics finished', 25],
      ['topics-100', '100 path topics finished', 100],
    ]),
    ...counted('paths', each(kinds('session')), [
      ['sessions-10', '10 planned sessions done', 10],
      ['sessions-100', '100 planned sessions done', 100],
    ]),
    ...counted('paths', each(kinds('path')), [
      ['paths-1', 'First learning path finished', 1],
      ['paths-10', 'Unbreakable: 10 learning paths finished', 10, U],
    ]),
    ...counted('practice', each(firstSolves), [
      ['exercises-1', 'First exercise solved on your own', 1],
      ['exercises-25', '25 exercises solved on your own', 25],
      ['exercises-100', '100 exercises solved on your own', 100],
      ['exercises-500', 'Unbreakable: 500 exercises solved on your own', 500, U],
    ]),
    ...counted('quiz', each(quizDays), [
      ['quizzes-1', 'First quiz finished', 1],
      ['quizzes-10', '10 quizzes finished', 10],
      ['quizzes-50', '50 quizzes finished', 50],
      ['quizzes-250', 'Unbreakable: 250 quizzes finished', 250, U],
    ]),
    ...counted('quiz', each(kinds('quiz').filter((w) => (w.percent ?? 0) >= 100)), [
      ['quiz-perfect', 'A perfect quiz score', 1],
      ['quiz-perfect-10', '10 perfect quiz scores', 10],
    ]),
    ...counted('consistency', met.map((day): [string, number] => [day, 1]), [
      ['goal-10', 'Daily goal met 10 times', 10],
      ['goal-50', 'Daily goal met 50 times', 50],
      ['goal-100', 'Daily goal met 100 times', 100],
      ['goal-365', 'Unbreakable: daily goal met 365 times', 365, U],
    ]),
    ...counted('challenge', challenges.map((c): [string, number] => [c.day, 1]), [
      ['challenge-1', 'First challenge completed', 1],
      ['challenge-10', '10 challenges completed', 10],
      ['challenge-50', '50 challenges completed', 50],
      ['challenge-100', 'Unbreakable: 100 challenges completed', 100, U],
    ]),
  ];

  const earned = list
    .filter((a) => a.earnedOn !== null)
    .sort((a, b) => b.earnedOn!.localeCompare(a.earnedOn!));

  const earnings: Earning[] = [
    ...days.flatMap((d): Earning[] => [
      { day: d.day, source: 'cards', xp: Math.min(d.cards, XP.cardsPerDay) * XP.card },
      { day: d.day, source: 'time', xp: Math.min(XP.minutesPerDay, Math.floor(d.seconds / 60)) * XP.minute },
    ]),
    ...streak.runs.flatMap((run) =>
      run.studied.map((day, i): Earning => ({ day, source: 'streak', xp: streakBonus(i + 1) })),
    ),
    ...met.map((day): Earning => ({ day, source: 'goals', xp: XP.goalDay })),
    ...challenges.map((c): Earning => ({ day: c.day, source: 'challenges', xp: XP.challenge })),
    ...earned.map((a): Earning => ({ day: a.earnedOn!, source: 'badges', xp: a.unbreakable ? XP.unbreakable : XP.achievement })),
    ...wins,
    ...lostStreaks(streak, dayKey(today)).map(({ day, length }): Earning => ({ day, source: 'lostStreak', xp: XP.lostStreak, streak: length })),
  ];

  const todayKey = dayKey(today);
  const weekKey = dayKey(weekStart(today));
  const bySource = Object.fromEntries(Object.keys(XP_SOURCES).map((s) => [s, 0])) as Record<XpSource, number>;
  let points = 0;
  let todayXp = 0;
  let week = 0;
  const losses: XpLoss[] = [];
  // Each level the first day it stood at the end of a day (a level lost and regained is listed once).
  const levels: LevelReached[] = [];
  let highest = 1;
  let day: string | null = null;
  const endOfDay = () => {
    const level = levelFor(points).level;
    for (; highest < level; highest += 1) levels.push({ level: highest + 1, day: day! });
  };
  // Oldest first, so XP never goes below 0 on the way (a loss can't be saved up against).
  for (const e of earnings.sort((a, b) => a.day.localeCompare(b.day) || b.xp - a.xp)) {
    if (e.day > todayKey) continue;
    if (day !== null && e.day !== day) endOfDay();
    day = e.day;
    const xp = Math.max(e.xp, -points);
    points += xp;
    bySource[e.source] += xp;
    if (e.day === todayKey) todayXp += xp;
    if (e.day >= weekKey) week += xp;
    if (xp < 0) losses.push({ day: e.day, source: e.source, xp, ...(e.streak ? { streak: e.streak } : {}) });
  }
  if (day !== null) endOfDay();
  const lossesThisWeek = losses.filter((l) => l.day >= weekKey);
  const lostThisWeek = lossesThisWeek.reduce((sum, l) => sum + l.xp, 0);
  const goalMinutes = goalsOn(data.goals, todayKey).dailyMinutes;
  const goalMet = met.includes(todayKey);
  // Today's place in the streak: the streak so far (which includes today once the goal is met), plus today.
  const place = goalMet ? streak.current : streak.current + 1;
  const todayPlan = {
    goalMet,
    goalMinutes,
    minutesLeft: Math.max(0, Math.ceil(goalMinutes - (data.activity.get(todayKey)?.seconds ?? 0) / 60)),
    streakBonus: streakBonus(Math.max(1, place)),
    tomorrowBonus: streakBonus(Math.max(1, place) + 1),
    atRisk: !goalMet && streak.freezes === 0 && streak.current >= XP.lostStreakDays ? streak.current : null,
  };
  const level: XpSummary = { ...levelFor(points), today: todayXp, week, bySource, lostThisWeek, lossesThisWeek, todayPlan };

  const totals = {
    studySeconds: days.reduce((sum, d) => sum + d.seconds, 0),
    studyDays: days.length,
    cards: days.reduce((sum, d) => sum + d.cards, 0),
    currentStreak: streak.current,
    longestStreak: streak.longest,
    goalDays: met.length,
    topics: kinds('topic', 'project').length,
    sessions: kinds('session').length,
    paths: kinds('path').length,
    exercises: firstSolves.length,
    quizzes: kinds('quiz').length,
    challenges: challenges.length,
  };

  return { list, earned, challenges, level, totals, losses, levels };
}

/** A level first reached (at the end of `day`), for the Notifications list. */
export type LevelReached = { level: number; day: string };

export type PathXpPart = 'topics' | 'sessions' | 'finished' | 'practice' | 'quizzes' | 'time' | 'cards' | 'missed' | 'skipped';

export const PATH_XP_PARTS: Record<PathXpPart, string> = {
  topics: 'Topics finished',
  sessions: 'Planned sessions done',
  finished: 'Path finished',
  practice: 'Exercises solved on your own',
  quizzes: 'Topic quizzes',
  time: 'Study time',
  cards: 'Flashcards reviewed',
  missed: 'Missed sessions',
  skipped: 'Steps skipped',
};

export type PathXp = { total: number; week: number; parts: Record<PathXpPart, number> };

/**
 * The XP one learning path has earned: its topics, sessions, exercises and quizzes, the time spent
 * on it (up to the daily limit) and its flashcards, less its missed sessions and skipped steps. Streak, goal and badge
 * XP belong to studying as a whole, so they aren't shared out among paths.
 */
export function pathXp(data: StudyData, pathId: string, today: Date): PathXp {
  const deckId = data.pathDecks.get(pathId);
  const parts = Object.fromEntries(Object.keys(PATH_XP_PARTS).map((k) => [k, 0])) as Record<PathXpPart, number>;
  const todayKey = dayKey(today);
  const weekKey = dayKey(weekStart(today));
  let week = 0;
  const add = (part: PathXpPart, day: string, xp: number) => {
    if (day > todayKey) return;
    parts[part] += xp;
    if (day >= weekKey) week += xp;
  };

  const partOf: Record<Win['kind'], PathXpPart> = {
    topic: 'topics',
    project: 'topics',
    session: 'sessions',
    path: 'finished',
    exercise: 'practice',
    quiz: 'quizzes',
    missed: 'missed',
    skipped: 'skipped',
  };
  for (const e of winEarnings(countedWins(data).filter((w) => w.pathId === pathId))) add(partOf[e.kind!], e.day, e.xp);

  const seconds = new Map<string, number>();
  for (const t of data.time) if (t.pathId === pathId) seconds.set(t.day, (seconds.get(t.day) ?? 0) + t.seconds);
  for (const [day, secs] of seconds) add('time', day, Math.min(XP.minutesPerDay, Math.floor(secs / 60)) * XP.minute);
  if (deckId) {
    const cards = new Map<string, number>();
    for (const r of data.reviews) if (r.deckId === deckId) cards.set(r.day, (cards.get(r.day) ?? 0) + 1);
    for (const [day, n] of cards) add('cards', day, Math.min(n, XP.cardsPerDay) * XP.card);
  }

  const total = Object.values(parts).reduce((sum, n) => sum + n, 0);
  return { total: Math.max(0, total), week, parts };
}

/**
 * What took XP away this week, in words: which rule it was, since a day can have study and still
 * miss the daily goal. E.g. "−20 XP: Thursday missed the daily goal, ending a 3-day streak."
 */
export function lossLines(xp: XpSummary): string[] {
  const lost = (source: XpSource) => xp.lossesThisWeek.filter((l) => l.source === source);
  const total = (list: XpLoss[]) => `−${Math.abs(list.reduce((sum, l) => sum + l.xp, 0)).toLocaleString()} XP`;
  const lines: string[] = [];
  const streaks = lost('lostStreak');
  if (streaks.length === 1) {
    const [{ day, streak }] = streaks;
    lines.push(`${total(streaks)}: ${WEEKDAY_NAMES[fromDayKey(day).getDay()]} missed the daily goal, ending a ${streak}-day streak.`);
  } else if (streaks.length > 1) {
    lines.push(`${total(streaks)}: ${streaks.length} streaks ended this week on days that missed the daily goal.`);
  }
  const missed = lost('missed');
  if (missed.length > 0) {
    lines.push(`${total(missed)}: ${missed.length} planned path ${missed.length === 1 ? 'session' : 'sessions'} missed.`);
  }
  const skipped = lost('skipped');
  if (skipped.length > 0) {
    lines.push(`${total(skipped)}: ${skipped.length} learning path ${skipped.length === 1 ? 'step' : 'steps'} skipped.`);
  }
  return lines;
}

/** One line nudging today's study, for Home and the achievements screen. */
export function todayNudge(xp: XpSummary): { text: string; warn: boolean } {
  const plan = xp.todayPlan;
  if (plan.atRisk !== null) {
    return { text: `Your ${plan.atRisk}-day streak ends tonight. Study ${plan.minutesLeft} more minutes to keep it (or lose ${Math.abs(XP.lostStreak)} XP).`, warn: true };
  }
  if (!plan.goalMet) {
    const left = plan.minutesLeft < plan.goalMinutes ? `${plan.minutesLeft} more minutes` : `${plan.goalMinutes} minutes`;
    return { text: `Study ${left} today to count for your streak: +${plan.streakBonus} XP streak bonus.`, warn: false };
  }
  return { text: `Streak bonus earned today (+${plan.streakBonus}). Come back tomorrow for +${plan.tomorrowBonus}.`, warn: false };
}
