// The India day that daily allowances count on: AI credits (credits.ts) and AI apps' changes
// (src/mcp/quota.ts). It starts at midnight India time (IST, UTC+5:30, no daylight saving).

/** India Standard Time is UTC+5:30 all year. */
const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;
const DAY_MS = 86_400_000;

/** The India date (YYYY-MM-DD) at `now`: the day an allowance belongs to. */
export const dayOf = (now = new Date()) => new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/** When the allowance next resets: the coming midnight in India. */
export function nextReset(now = new Date()): Date {
  const india = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(india.getUTCFullYear(), india.getUTCMonth(), india.getUTCDate() + 1) - IST_OFFSET_MS);
}

/** The India date `n` days after `day` (before it, for a negative `n`). */
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** The last moment of an India day: 23:59:59.999 IST. */
export const lastMomentOf = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS - IST_OFFSET_MS - 1);

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "Monday 15 December at 10:07 am": a moment as a clock in India shows it. */
export function indiaTimeText(at: Date): string {
  const india = new Date(at.getTime() + IST_OFFSET_MS);
  const hours = india.getUTCHours();
  const minutes = String(india.getUTCMinutes()).padStart(2, '0');
  return `${WEEKDAYS[india.getUTCDay()]} ${india.getUTCDate()} ${MONTHS[india.getUTCMonth()]} at ${hours % 12 || 12}:${minutes} ${hours < 12 ? 'am' : 'pm'}`;
}

/** "14 December 2027": the date in India at a moment. */
export function indiaDateText(at: Date): string {
  const india = new Date(at.getTime() + IST_OFFSET_MS);
  return `${india.getUTCDate()} ${MONTHS[india.getUTCMonth()]} ${india.getUTCFullYear()}`;
}

/** "in 5 h 20 min", "in 12 min", "in 1 min": how long until `then`. */
export function untilText(then: Date, now = new Date()): string {
  const minutes = Math.max(1, Math.ceil((then.getTime() - now.getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `in ${hours} h ${minutes % 60} min` : `in ${minutes} min`;
}
