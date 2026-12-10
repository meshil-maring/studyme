import { and, eq, sql } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { aiCeilingAlerts } from '../db/schema.ts';
import type { Email, Mailer } from '../email.ts';
import type { AiConfig } from '../env.ts';
import { escapeHtml } from '../html.ts';
import { planOf } from '../plans/service.ts';
import { spentSince } from './log.ts';
import { dayOf } from './usage.ts';

// The AI ceiling (README "AI ceiling"): the most a month's AI may cost us, everyone's requests
// together, set by AI_MONTHLY_BUDGET_USD. Months are India months, like AI credits' days. Once a
// month's spend reaches the ceiling, and until the month ends:
// - AI on the free plan pauses (the assistant answers 503, code ai_paused), except for a kept answer
//   to a request made before (it costs nothing);
// - reading handwriting pauses for everyone, imports included: it needs the vision model, which has
//   no cheaper version;
// - everyone else (free trials, plans given by an admin) gets the fast model, at its price.
// Admins get one email when the spend reaches 80% and one at 100% (sendCeilingAlerts, every hour),
// and the admin pages show it. Profile photo checks are never paused (they keep the app safe), but
// what they cost counts.
//
// The spend is what ai_requests says the month's answered and failed requests cost us (log.ts),
// read at most once a minute: requests already being answered, and those made within that minute,
// can take it a little past the ceiling.
//
// PLACEHOLDER (billing, docs/billing-design.md): once payments exist, the ceiling is meant to be 40%
// of last month's kept revenue (revenue × 0.72), not a budget set by hand. There is no revenue to
// read yet, so it isn't built.

/** The India month (YYYY-MM) at `now`. */
export const monthOf = (now = new Date()) => dayOf(now).slice(0, 7);

/** When an India month starts: midnight India time on its first day. */
export const monthStart = (month: string) => new Date(`${month}-01T00:00:00+05:30`);

/** The India month after `month`. */
export function nextMonth(month: string): string {
  const [year, m] = month.split('-').map(Number);
  return m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, '0')}`;
}

export type CeilingState = {
  month: string;
  /** What the month's AI has cost us so far, in micro-dollars. */
  spentMicroUsd: number;
  /** AI_MONTHLY_BUDGET_USD in micro-dollars; null when it isn't set: no ceiling. */
  limitMicroUsd: number | null;
  /** The spend as a whole percent of the ceiling, rounded down; null without one. */
  percent: number | null;
  reached: boolean;
  /** When the month ends, and the AI is back to normal. */
  resumesAt: Date;
};

/**
 * What a request may do under the ceiling: run as asked, run on the fast model, or not run. `message`
 * says so to the student.
 */
export type CeilingRule =
  | { kind: 'normal' }
  | { kind: 'fast'; message: string; resumesAt: Date }
  | { kind: 'paused'; message: string; resumesAt: Date };

/** The ceiling paused this request. */
export class AiPaused extends Error {
  constructor(
    message: string,
    readonly resumesAt: Date,
  ) {
    super(message);
  }
}

const NORMAL: CeilingRule = { kind: 'normal' };

const DAY_MONTH = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long' });
const MONTH_YEAR = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', month: 'long', year: 'numeric' });

/** "1 January": when the AI is back, as a date in India. */
export const resumesText = (resumesAt: Date) => DAY_MONTH.format(resumesAt);

const pausedMessage = (what: string, resumesAt: Date) =>
  `${what} is paused for the rest of the month: StudyMeAI's AI budget for this month has run out. It's back on ${resumesText(resumesAt)} (India time).`;

const fastMessage = (resumesAt: Date) =>
  `StudyMeAI's AI budget for this month has run out, so until ${resumesText(resumesAt)} (India time) the AI answers with its lighter, faster model.`;

/**
 * What the app is told, with a student's AI credits (`usage.ceiling`), while the ceiling changes what their
 * AI requests do: `rule` is for their requests that aren't reading handwriting. Nothing when it doesn't.
 */
export function ceilingView(rule: CeilingRule): { ceiling?: { kind: 'fast' | 'paused'; message: string; resumesAt: string } } {
  return rule.kind === 'normal' ? {} : { ceiling: { kind: rule.kind, message: rule.message, resumesAt: rule.resumesAt.toISOString() } };
}

export type Ceiling = {
  /** The month's spend against the ceiling, read at most `cacheMs` ago (or now, with `fresh`). */
  state(now?: Date, options?: { fresh?: boolean }): Promise<CeilingState>;
  /**
   * What one of this user's requests may do now. `vision` is reading handwriting (a picture), which
   * pauses for everyone; other requests pause on the free plan and run on the fast model otherwise.
   * Without a ceiling, nothing is read.
   */
  rule(userId: string, kind: 'vision' | 'text', now?: Date): Promise<CeilingRule>;
};

/** The ceiling for one server. `cacheMs` is how long a reading of the month's spend is used. */
export function createCeiling(
  db: Db,
  config: Pick<AiConfig, 'prices' | 'monthlyBudgetMicroUsd'>,
  { cacheMs = 60_000 }: { cacheMs?: number } = {},
): Ceiling {
  /** The last reading of a month's spend, and when it was taken (by the server's clock). */
  let kept: { month: string; at: number; spent: Promise<number> } | null = null;

  const spentIn = (month: string, fresh: boolean): Promise<number> => {
    if (!fresh && kept && kept.month === month && Date.now() - kept.at < cacheMs) return kept.spent;
    const reading = { month, at: Date.now(), spent: spentSince(db, monthStart(month), config.prices) };
    kept = reading;
    // A reading that failed isn't used again.
    reading.spent.catch(() => {
      if (kept === reading) kept = null;
    });
    return reading.spent;
  };

  const ceiling: Ceiling = {
    async state(now = new Date(), { fresh = false } = {}) {
      const month = monthOf(now);
      const spent = await spentIn(month, fresh);
      const limit = config.monthlyBudgetMicroUsd;
      return {
        month,
        spentMicroUsd: spent,
        limitMicroUsd: limit,
        percent: limit === null ? null : Math.floor((spent * 100) / limit),
        reached: limit !== null && spent >= limit,
        resumesAt: monthStart(nextMonth(month)),
      };
    },
    async rule(userId, kind, now = new Date()) {
      if (config.monthlyBudgetMicroUsd === null) return NORMAL;
      const state = await ceiling.state(now);
      if (!state.reached) return NORMAL;
      if (kind === 'vision') return { kind: 'paused', message: pausedMessage('Reading handwriting', state.resumesAt), resumesAt: state.resumesAt };
      const { plan } = await planOf(db, userId, now);
      if (plan.id === 'free') return { kind: 'paused', message: pausedMessage('AI on the free plan', state.resumesAt), resumesAt: state.resumesAt };
      return { kind: 'fast', message: fastMessage(state.resumesAt), resumesAt: state.resumesAt };
    },
  };
  return ceiling;
}

// --- alerts --------------------------------------------------------------------------------------

/** The share of the ceiling, in percent, at which admins are emailed. */
export const ALERT_LEVELS = [80, 100] as const;

const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(2)}`;

/** The email admins get when the month's AI spend reaches `level` percent of the ceiling. */
export function ceilingEmail(to: string, level: number, state: CeilingState, adminURL: string): Email {
  const limit = state.limitMicroUsd ?? 0;
  const month = MONTH_YEAR.format(monthStart(state.month));
  const spend = `${usd(state.spentMicroUsd)} of the ${usd(limit)} ceiling (AI_MONTHLY_BUDGET_USD), ${state.percent ?? 0}%`;
  const paragraphs =
    level >= 100
      ? [
          `StudyMeAI's AI for ${month} (India time) has reached its ceiling: ${spend}.`,
          `Until ${resumesText(state.resumesAt)}, AI on the free plan and reading handwriting are paused, and everyone else's AI uses the fast model.`,
          'To lift it sooner, raise AI_MONTHLY_BUDGET_USD and restart the server.',
        ]
      : [
          `StudyMeAI's AI for ${month} (India time) has cost ${spend}.`,
          'At 100%, until the month ends, AI on the free plan and reading handwriting pause, and everyone else gets the fast model.',
          'To change the ceiling, set AI_MONTHLY_BUDGET_USD and restart the server.',
        ];
  paragraphs.push(`The admin pages show the spend: ${adminURL}`);
  return {
    to,
    subject: level >= 100 ? `StudyMeAI: AI ceiling reached for ${month}` : `StudyMeAI: AI spend at ${level}% of ${month}'s ceiling`,
    text: paragraphs.join('\n\n'),
    html: paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n'),
  };
}

/**
 * Emails ADMIN_EMAILS when the month's AI spend has reached 80% of the ceiling, and again at 100%:
 * once each a month, the server checks every hour. Reaching both at once sends only the 100% email.
 * Each level is marked sent in ai_ceiling_alerts before its email goes out, so two servers never
 * both send it; if the email can't go out, the mark is taken off to try again next time (an admin
 * it had already reached may get it twice). After the ceiling changes, a level counts as not sent.
 * Returns the level emailed, or null.
 */
export async function sendCeilingAlerts(
  db: Db,
  ceiling: Ceiling,
  { mailer, admins, adminURL }: { mailer: Mailer; admins: string[]; adminURL: string },
  now = new Date(),
): Promise<number | null> {
  if (admins.length === 0) return null;
  const state = await ceiling.state(now, { fresh: true });
  const limit = state.limitMicroUsd;
  if (limit === null) return null;
  const marked: number[] = [];
  for (const level of ALERT_LEVELS) {
    if (state.spentMicroUsd * 100 < limit * level) continue;
    const [row] = await db
      .insert(aiCeilingAlerts)
      .values({ month: state.month, level, spentMicroUsd: state.spentMicroUsd, limitMicroUsd: limit })
      .onConflictDoUpdate({
        target: [aiCeilingAlerts.month, aiCeilingAlerts.level],
        set: { spentMicroUsd: state.spentMicroUsd, limitMicroUsd: limit, sentAt: sql`now()` },
        setWhere: sql`${aiCeilingAlerts.limitMicroUsd} <> ${limit}`,
      })
      .returning({ level: aiCeilingAlerts.level });
    if (row) marked.push(row.level);
  }
  if (marked.length === 0) return null;
  const level = Math.max(...marked);
  try {
    for (const to of admins) await mailer.send(ceilingEmail(to, level, state, adminURL));
  } catch (error) {
    for (const unsent of marked) {
      await db
        .delete(aiCeilingAlerts)
        .where(and(eq(aiCeilingAlerts.month, state.month), eq(aiCeilingAlerts.level, unsent)))
        .catch(() => undefined);
    }
    throw error;
  }
  return level;
}
