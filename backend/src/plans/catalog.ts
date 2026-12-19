// The plans StudyMe sells, as they launch: the one place their terms are written in code.
//
// The database keeps every version of every plan (plan_versions). Migration 0013 put these in as
// version 1, 0024 gave every version its maxUsers, and 0026 gave every version of Starter and up themes,
// study music and background sounds. A later change adds the plan's next version there
// (publishPlanVersion in service.ts), never an edit of this file, so a subscription keeps the terms of
// the version it has.
// test/plans.test.ts checks the database, this file and GET /api/plans against the price list.

/** Cheapest first: a plan further along the list is an upgrade. */
export const PLAN_IDS = ['free', 'starter', 'plus', 'pro', 'pro_max'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const isPlanId = (value: unknown): value is PlanId => PLAN_IDS.includes(value as PlanId);

/**
 * What some plans add on top of their limits, listed so the app can show them (src/plans/features.ts).
 * The server checks a new learning path and Memories. The app checks study music and background sounds
 * (its study sounds, which are files on the website). Nothing checks themes for notes and flashcards
 * yet (not built), or "advanced reminders" and "advanced AI", which still need defining.
 */
export const FEATURES = ['learning_paths', 'memories', 'advanced_reminders', 'advanced_ai', 'themes', 'study_music', 'background_sounds'] as const;
export type Feature = (typeof FEATURES)[number];

/** Prices are in Indian rupees, kept in paise (₹1 = 100) so they stay whole numbers. */
export const CURRENCY = 'INR';

export type PlanTerms = {
  name: string;
  monthlyPaise: number;
  /** null: no yearly price (Free). */
  annualPaise: number | null;
  /** AI credits a day; each day starts at midnight India time. */
  dailyCredits: number;
  /** Changes AI apps may make through MCP a day; null = no daily limit (the per-minute limits still apply). */
  mcpWritesPerDay: number | null;
  /** File storage in MB (1 GB = 1,024 MB). */
  storageMb: number;
  /** Most unused AI credits that carry over to later days; 0 = none. */
  rolloverCap: number;
  /** Shows ads. Only a setting so far: the app has no ads. */
  ads: boolean;
  features: Feature[];
  /**
   * How many people the plan is for: the main account and the users it adds (src/members), who each
   * have their own notes and flashcards and share the plan's AI credits and storage. 1 = the main account only.
   */
  maxUsers: number;
};

export const LAUNCH_PLANS: Record<PlanId, PlanTerms> = {
  free: {
    name: 'Free',
    monthlyPaise: 0,
    annualPaise: null,
    dailyCredits: 3,
    mcpWritesPerDay: 10,
    storageMb: 100,
    rolloverCap: 0,
    ads: true,
    features: [],
    maxUsers: 1,
  },
  starter: {
    name: 'Starter',
    monthlyPaise: 7_900,
    annualPaise: 49_000,
    dailyCredits: 10,
    mcpWritesPerDay: 50,
    storageMb: 200,
    rolloverCap: 0,
    ads: false,
    features: ['themes', 'study_music', 'background_sounds'],
    maxUsers: 1,
  },
  plus: {
    name: 'Plus',
    monthlyPaise: 15_900,
    annualPaise: 159_000,
    dailyCredits: 15,
    mcpWritesPerDay: null,
    storageMb: 300,
    rolloverCap: 0,
    ads: false,
    features: ['learning_paths', 'memories', 'advanced_reminders', 'themes', 'study_music', 'background_sounds'],
    maxUsers: 1,
  },
  pro: {
    name: 'Pro',
    monthlyPaise: 49_900,
    annualPaise: 499_000,
    dailyCredits: 100,
    mcpWritesPerDay: null,
    storageMb: 1_024,
    rolloverCap: 0,
    ads: false,
    features: ['learning_paths', 'memories', 'advanced_reminders', 'advanced_ai', 'themes', 'study_music', 'background_sounds'],
    maxUsers: 3,
  },
  pro_max: {
    name: 'Pro Max',
    monthlyPaise: 199_900,
    annualPaise: 1_999_000,
    dailyCredits: 500,
    mcpWritesPerDay: null,
    storageMb: 10_240,
    rolloverCap: 5_000,
    ads: false,
    features: ['learning_paths', 'memories', 'advanced_reminders', 'advanced_ai', 'themes', 'study_music', 'background_sounds'],
    maxUsers: 5,
  },
};

/** Where a subscription someone pays for comes from: 'play' = Google Play (src/billing). */
export const PAID_SOURCES = ['play'] as const;

/** The plan each account's one free trial gives, for TRIAL_DAYS days (src/plans/trial.ts). */
export const TRIAL_PLAN: PlanId = 'starter';

// Ceilings that catch a slip of the finger (an extra zero), not business rules.
const MOST_PAISE = 10_000_000; // ₹1,00,000 a month
const MOST_COUNT = 1_000_000;
const MOST_STORAGE_MB = 1_048_576; // 1 TB
const MOST_USERS = 20;

const whole = (value: unknown, least: number, most: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= least && value <= most;

/** Why these terms can't be sold as this plan, or null when they can. */
export function termsProblem(id: PlanId, terms: PlanTerms): string | null {
  if (typeof terms.name !== 'string' || !terms.name.trim() || terms.name.trim().length > 40) return 'The name must be 1 to 40 characters.';
  if (id === 'free') {
    if (terms.monthlyPaise !== 0 || terms.annualPaise !== null) return 'Free has no price.';
  } else {
    if (!whole(terms.monthlyPaise, 1, MOST_PAISE)) return 'The monthly price must be a whole number of paise, more than 0 and at most ₹1,00,000.';
    if (terms.annualPaise !== null && !whole(terms.annualPaise, 1, MOST_PAISE * 12)) return 'The yearly price must be a whole number of paise more than 0, or none.';
  }
  if (!whole(terms.dailyCredits, 0, MOST_COUNT)) return 'AI credits a day must be a whole number, 0 or more.';
  if (terms.mcpWritesPerDay !== null && !whole(terms.mcpWritesPerDay, 0, MOST_COUNT)) return 'MCP changes a day must be a whole number, 0 or more, or unlimited.';
  if (!whole(terms.storageMb, 1, MOST_STORAGE_MB)) return 'Storage must be a whole number of MB, at least 1.';
  if (!whole(terms.rolloverCap, 0, MOST_COUNT)) return 'Rollover must be a whole number of AI credits, 0 or more.';
  if (typeof terms.ads !== 'boolean') return 'Ads must be on or off.';
  if (!Array.isArray(terms.features) || terms.features.some((f) => !FEATURES.includes(f))) return `Features can only be: ${FEATURES.join(', ')}.`;
  if (new Set(terms.features).size !== terms.features.length) return 'A feature is listed twice.';
  if (!whole(terms.maxUsers, 1, MOST_USERS)) return `Users must be a whole number from 1 (the main account only) to ${MOST_USERS}.`;
  return null;
}
