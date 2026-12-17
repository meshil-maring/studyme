// What the admin pages' forms send, read and checked (src/admin/pages.ts). Pure functions: no database.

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

/** Ending a subscription early: only why. */
export function endFrom(form: FormFields): Checked<{ note: string }> {
  const why = note(form);
  return why.ok ? { ok: true, value: { note: why.value } } : why;
}
