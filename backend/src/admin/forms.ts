// What the admin pages' forms send, read and checked (src/admin/pages.ts). Pure functions: no database.

import { MOST_OFFER_DAYS, OFFER_BASE_PLANS, OFFER_PLANS, offerCode } from '../offers/rules.ts';
import type { NewOffer } from '../offers/service.ts';
import { FEATURES, PLAN_IDS, termsProblem, type Feature, type PlanId, type PlanTerms } from '../plans/catalog.ts';

/** A form as Hono's parseBody({ all: true }) gives it: a field can come more than once (checkboxes). */
export type FormFields = Record<string, string | File | (string | File)[]>;

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

const MOST_NOTE = 500;
const MOST_GRANT_DAYS = 3660;

/** The field's text, trimmed; '' when missing (or a file). */
export function field(form: FormFields, name: string): string {
  const value = form[name];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? first.trim() : '';
}

/** Every value of a field that can come more than once (checkboxes with the same name). */
export function fields(form: FormFields, name: string): string[] {
  const value = form[name];
  return (Array.isArray(value) ? value : value === undefined ? [] : [value]).filter((v): v is string => typeof v === 'string');
}

/** Rupees as typed ("79", "1,999", "79.50") in paise; null when blank; undefined when it isn't an amount. */
export function paiseOf(text: string): number | null | undefined {
  const clean = text.replace(/[₹,\s]/g, '');
  if (clean === '') return null;
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(clean);
  if (!match) return undefined;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

/** A whole number as typed ("5,000"); null when blank; undefined when it isn't one. */
export function wholeOf(text: string): number | null | undefined {
  const clean = text.replace(/[,\s]/g, '');
  if (clean === '') return null;
  return /^\d{1,9}$/.test(clean) ? Number(clean) : undefined;
}

/** Rupees for a form box or a table: 7900 → "79", 7950 → "79.50". */
export const rupeesInput = (paise: number) => (paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2));

/** "₹1,999" (Indian grouping), "₹79.50". */
export const rupeesText = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

function note(form: FormFields): Checked<string> {
  const text = field(form, 'note');
  if (!text) return { ok: false, error: 'Write a note: why this is being done. It is kept with the change.' };
  if (text.length > MOST_NOTE) return { ok: false, error: `Keep the note to ${MOST_NOTE} characters.` };
  return { ok: true, value: text };
}

/** Whether two sets of terms are the same (features in any order). */
export function sameTerms(a: PlanTerms, b: PlanTerms): boolean {
  return (
    a.name.trim() === b.name.trim() &&
    a.monthlyPaise === b.monthlyPaise &&
    a.annualPaise === b.annualPaise &&
    a.dailyCredits === b.dailyCredits &&
    a.mcpWritesPerDay === b.mcpWritesPerDay &&
    a.storageMb === b.storageMb &&
    a.rolloverCap === b.rolloverCap &&
    a.ads === b.ads &&
    a.maxUsers === b.maxUsers &&
    [...a.features].sort().join(',') === [...b.features].sort().join(',')
  );
}

/**
 * A plan's next terms from its form, checked by the same rules as every version (catalog.ts
 * termsProblem), and different from `current`. Blank changes a day = no daily limit; blank yearly
 * price = none. The admin must tick `confirm` and write a note.
 */
export function planTermsFrom(form: FormFields, id: PlanId, current: PlanTerms): Checked<{ terms: PlanTerms; note: string }> {
  const monthly = paiseOf(field(form, 'monthly'));
  const annual = paiseOf(field(form, 'annual'));
  const credits = wholeOf(field(form, 'dailyCredits'));
  const writes = wholeOf(field(form, 'mcpWritesPerDay'));
  const storage = wholeOf(field(form, 'storageMb'));
  const rollover = wholeOf(field(form, 'rolloverCap'));
  const users = wholeOf(field(form, 'maxUsers'));
  if (monthly === undefined || monthly === null) return { ok: false, error: 'The monthly price must be an amount in rupees, like 79 or 79.50 (0 for Free).' };
  if (annual === undefined) return { ok: false, error: 'The yearly price must be an amount in rupees, or blank for none.' };
  if (credits === undefined || credits === null) return { ok: false, error: 'AI credits a day must be a whole number.' };
  if (writes === undefined) return { ok: false, error: 'Changes a day must be a whole number, or blank for no daily limit.' };
  if (storage === undefined || storage === null) return { ok: false, error: 'Storage must be a whole number of MB.' };
  if (rollover === undefined) return { ok: false, error: 'Rollover must be a whole number of AI credits (0 for none).' };
  if (users === undefined || users === null) return { ok: false, error: 'Users must be a whole number (1: the main account only).' };
  const picked = fields(form, 'features');
  const unknown = picked.find((f) => !(FEATURES as readonly string[]).includes(f));
  if (unknown !== undefined) return { ok: false, error: `There is no feature called "${unknown}".` };
  const terms: PlanTerms = {
    name: field(form, 'name'),
    monthlyPaise: monthly,
    annualPaise: annual,
    dailyCredits: credits,
    mcpWritesPerDay: writes,
    storageMb: storage,
    rolloverCap: rollover ?? 0,
    ads: field(form, 'ads') === 'on',
    features: FEATURES.filter((f): f is Feature => picked.includes(f)),
    maxUsers: users,
  };
  const problem = termsProblem(id, terms);
  if (problem) return { ok: false, error: problem };
  if (sameTerms(terms, current)) return { ok: false, error: 'Nothing has changed: these are the terms it has now.' };
  const why = note(form);
  if (!why.ok) return why;
  if (field(form, 'confirm') !== 'on') return { ok: false, error: 'Tick the box to confirm who gets the new terms.' };
  return { ok: true, value: { terms: { ...terms, name: terms.name.trim() }, note: why.value } };
}

/** Giving someone a plan: which (not Free), for how many days (blank = until it is ended), and why. */
export function grantFrom(form: FormFields): Checked<{ plan: PlanId; days: number | null; note: string }> {
  const plan = field(form, 'plan');
  if (!PLAN_IDS.includes(plan as PlanId) || plan === 'free') return { ok: false, error: 'Pick a plan to give: Starter, Plus, Pro or Pro Max.' };
  const days = wholeOf(field(form, 'days'));
  if (days === undefined || days === 0 || (days !== null && days > MOST_GRANT_DAYS)) {
    return { ok: false, error: `Days must be a whole number from 1 to ${MOST_GRANT_DAYS}, or blank for until it is ended.` };
  }
  const why = note(form);
  if (!why.ok) return why;
  return { ok: true, value: { plan: plan as PlanId, days, note: why.value } };
}

/** Ending a subscription or an offer early: only why. */
export function endFrom(form: FormFields): Checked<{ note: string }> {
  const why = note(form);
  return why.ok ? { ok: true, value: { note: why.value } } : why;
}

const MOST_OFFER_TITLE = 60;
const MOST_OFFER_DETAILS = 200;
const MOST_PLACES = 1_000_000;
const DAY_MS = 86_400_000;

/** A day typed in a date box ('2026-12-20') as the moment it starts in India; null when blank; undefined when it isn't a day. */
export function indiaDayStart(text: string): Date | null | undefined {
  if (text === '') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return undefined;
  const at = new Date(`${text}T00:00:00+05:30`);
  // 2026-02-30 would roll over into March: only a day that exists is one.
  const back = new Date(at.getTime() + 5.5 * 3_600_000);
  if (Number.isNaN(at.getTime()) || back.getUTCFullYear() !== Number(match[1]) || back.getUTCMonth() + 1 !== Number(match[2]) || back.getUTCDate() !== Number(match[3])) return undefined;
  return at;
}

/**
 * A new offer from its form (README "Offers"): its name and line for students, its plan, what it gives (free days,
 * or a Google Play offer's base plan and id), who sees it (accounts that never bought a plan, those with its code,
 * a share of accounts), how many places, from which India day until the end of which (blank: from now, until it is
 * ended), and why. A code is for whoever has it, so an offer with one is for every account that opens it.
 */
export function offerFrom(form: FormFields, now = new Date()): Checked<NewOffer> {
  const title = field(form, 'title');
  if (!title || title.length > MOST_OFFER_TITLE) return { ok: false, error: `Give the offer a name of 1 to ${MOST_OFFER_TITLE} characters: students see it.` };
  const details = field(form, 'details');
  if (details.length > MOST_OFFER_DETAILS) return { ok: false, error: `Keep the line about it to ${MOST_OFFER_DETAILS} characters.` };
  const plan = field(form, 'plan');
  if (!(OFFER_PLANS as readonly string[]).includes(plan)) return { ok: false, error: 'Pick the plan it is for: Starter, Plus, Pro or Pro Max.' };
  const gives = field(form, 'gives');
  let days: number | null = null;
  let playBasePlan: string | null = null;
  let playOfferId: string | null = null;
  if (gives === 'days') {
    const typed = wholeOf(field(form, 'days'));
    if (typed === undefined || typed === null || typed < 1 || typed > MOST_OFFER_DAYS) return { ok: false, error: `Days free must be a whole number from 1 to ${MOST_OFFER_DAYS}.` };
    days = typed;
  } else if (gives === 'play') {
    playBasePlan = field(form, 'playBasePlan');
    if (!(OFFER_BASE_PLANS as string[]).includes(playBasePlan)) return { ok: false, error: 'Pick the base plan the Google Play offer is on: monthly or yearly.' };
    playOfferId = field(form, 'playOfferId');
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(playOfferId)) {
      return { ok: false, error: 'Type the Google Play offer id exactly as in the Play Console: lower-case letters, digits and hyphens, up to 63.' };
    }
  } else {
    return { ok: false, error: 'Pick what the offer gives: days of the plan free, or a Google Play offer.' };
  }
  const typedCode = field(form, 'code');
  const code = typedCode === '' ? null : offerCode(typedCode);
  if (code === null && typedCode !== '') return { ok: false, error: 'A code is 3 to 32 letters, digits and hyphens, starting with a letter or digit (DIWALI, EXAM-2027).' };
  const places = wholeOf(field(form, 'places'));
  if (places === undefined || places === 0 || (places !== null && places > MOST_PLACES)) {
    return { ok: false, error: `Places must be a whole number from 1 to ${MOST_PLACES.toLocaleString('en-IN')}, or blank for no limit.` };
  }
  const share = wholeOf(field(form, 'sharePercent').replace(/%$/, ''));
  if (share === undefined || share === 0 || (share !== null && share > 100)) return { ok: false, error: 'The share of accounts must be a whole number from 1 to 100, or blank for every account.' };
  if (code !== null && share !== null && share < 100) return { ok: false, error: 'An offer with a code is for whoever has the code: leave the share of accounts at 100.' };
  const from = indiaDayStart(field(form, 'startsOn'));
  const until = indiaDayStart(field(form, 'endsOn'));
  if (from === undefined) return { ok: false, error: 'The start must be a day, or blank for now.' };
  if (until === undefined) return { ok: false, error: 'The end must be a day, or blank for until it is ended.' };
  const startsAt = from && from.getTime() > now.getTime() ? from : now;
  // It runs to the end of its last day, India time.
  const endsAt = until && new Date(until.getTime() + DAY_MS);
  if (endsAt && endsAt.getTime() <= now.getTime()) return { ok: false, error: 'That end day has gone by.' };
  if (endsAt && endsAt.getTime() <= startsAt.getTime()) return { ok: false, error: 'The offer must end on or after the day it starts.' };
  const why = note(form);
  if (!why.ok) return why;
  return {
    ok: true,
    value: {
      title,
      details: details || null,
      plan: plan as NewOffer['plan'],
      gives,
      days,
      playBasePlan,
      playOfferId,
      newBuyersOnly: field(form, 'newBuyersOnly') === 'on',
      code,
      places,
      sharePercent: share ?? 100,
      startsAt,
      endsAt,
      note: why.value,
    },
  };
}
