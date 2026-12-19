// How plans and their limits read in the app (the plans themselves come from the server:
// services/plans-api.ts). Times use the phone's own clock and time zone, like the rest of the app.

import type { IconName } from '@/components/ui';
import { daysBetween, MONTH_NAMES, WEEKDAY_NAMES } from '@/lib/dates';
import type { Plan } from '@/services/plans-api';

/** "1,00,000": a whole number grouped the Indian way (lakhs), whatever the phone's language. */
export function indianGroups(whole: number): string {
  const digits = String(whole);
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

/** "₹79", "₹1,999", "₹1,00,000", "₹79.50": Indian rupees from paise. */
export function rupees(paise: number): string {
  const whole = Math.floor(Math.abs(paise) / 100);
  const part = Math.abs(paise) % 100;
  return `${paise < 0 ? '-' : ''}₹${indianGroups(whole)}${part ? `.${String(part).padStart(2, '0')}` : ''}`;
}

const MB = 1024 * 1024;
const round = (n: number) => (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10);

/** "100 MB", "1 GB", "10 GB": a plan's storage, given in MB (1 GB = 1,024 MB). */
export function storageText(mb: number): string {
  return mb >= 1024 ? `${round(mb / 1024)} GB` : `${round(mb)} MB`;
}

/** "0 MB", "740 KB", "12.4 MB", "1.2 GB": storage in use, as the server counts it. */
export function usedText(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  if (bytes >= 1024 * MB) return `${round(bytes / (1024 * MB))} GB`;
  if (bytes >= MB) return `${round(bytes / MB)} MB`;
  return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
}

/** How full a bar is, 0 to 100. */
export function percentUsed(used: number, limit: number): number {
  if (limit <= 0) return used > 0 ? 100 : 0;
  return Math.min(100, Math.max(0, (used / limit) * 100));
}

/** "10:30 am", "9:05 pm". */
export function clockText(date: Date): string {
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours % 12 === 0 ? 12 : hours % 12}:${minutes} ${hours < 12 ? 'am' : 'pm'}`;
}

/**
 * When something ends, after "ends" or "until": "today at 10:30 am", "tomorrow at 9:00 pm",
 * "on Tuesday 15 December (in 6 days)"; "now" when that time has passed (an answer from before it).
 */
export function endsText(endsAt: string, now = new Date()): string {
  const end = new Date(endsAt);
  if (end.getTime() <= now.getTime()) return 'now';
  const days = daysBetween(now, end);
  if (days === 0) return `today at ${clockText(end)}`;
  if (days === 1) return `tomorrow at ${clockText(end)}`;
  return `on ${WEEKDAY_NAMES[end.getDay()]} ${end.getDate()} ${MONTH_NAMES[end.getMonth()]} (in ${days} days)`;
}

/** "14 December 2027": a day that may be a year away. */
export function dayText(iso: string): string {
  const day = new Date(iso);
  return `${day.getDate()} ${MONTH_NAMES[day.getMonth()]} ${day.getFullYear()}`;
}

/** "₹79 a month or ₹490 a year", or "₹0" for Free. */
export function priceText(plan: Plan): string {
  if (plan.monthlyPaise === 0 && plan.annualPaise === null) return '₹0';
  const monthly = `${rupees(plan.monthlyPaise)} a month`;
  return plan.annualPaise === null ? monthly : `${monthly} or ${rupees(plan.annualPaise)} a year`;
}

/**
 * What a plan gives, a line each: its daily AI credits, storage and AI apps' changes, rollover, the features
 * the app checks, and its ads (a few, never while studying: lib/ad-breaks.ts), or "No ads" on a paid plan.
 */
export function planLines(plan: Plan): { icon: IconName; text: string }[] {
  const lines: { icon: IconName; text: string }[] = [
    { icon: 'sparkles-outline', text: `${plan.dailyCredits.toLocaleString()} AI ${plan.dailyCredits === 1 ? 'credit' : 'credits'} a day` },
    { icon: 'cloud-outline', text: `${storageText(plan.storageMb)} of file storage` },
    {
      icon: 'link-outline',
      text:
        plan.mcpWritesPerDay === null
          ? 'No daily limit on changes by ChatGPT or Claude'
          : `${plan.mcpWritesPerDay.toLocaleString()} ${plan.mcpWritesPerDay === 1 ? 'change' : 'changes'} a day by ChatGPT or Claude`,
    },
  ];
  // Users on one plan (services/members-api.ts): the main account included.
  if ((plan.maxUsers ?? 1) > 1) lines.push({ icon: 'people-outline', text: `Up to ${plan.maxUsers} users, each with their own notes and decks` });
  if (plan.rolloverCap > 0) lines.push({ icon: 'repeat-outline', text: `Unused AI credits carry over, up to ${plan.rolloverCap.toLocaleString()}` });
  // The features the app checks (lib/features.ts). Themes aren't built yet, and advanced reminders and AI
  // aren't defined, so they aren't shown.
  if (plan.features.includes('learning_paths')) lines.push({ icon: 'map-outline', text: 'New learning paths' });
  if (plan.features.includes('memories')) lines.push({ icon: 'repeat-outline', text: 'Memories: questions that come back in time' });
  // The study sounds (lib/focus-sounds.ts): music, and rain, waves or noise.
  const music = plan.features.includes('study_music');
  const noise = plan.features.includes('background_sounds');
  if (music || noise) {
    lines.push({ icon: 'musical-notes-outline', text: music && noise ? 'Study music and background sounds' : music ? 'Study music' : 'Background sounds' });
  }
  if (plan.ads) lines.push({ icon: 'megaphone-outline', text: 'A few ads, never while you study' });
  else if (plan.monthlyPaise > 0) lines.push({ icon: 'checkmark-circle-outline', text: 'No ads' });
  return lines;
}
