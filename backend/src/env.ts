// Settings read from environment variables (see .env.example).

import { DEFAULT_PRICING, pricesProblem, type CreditPricing } from './ai/credit-prices.ts';
import { BUILT_IN_PRICES, missingPrices, parsePrices, type Prices } from './ai/pricing.ts';
import { REASONING_EFFORTS, type ReasoningEffort } from './ai/model.ts';
import { senderProblem } from './email.ts';

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Sign-in providers the app can offer, in the order its buttons appear. */
export const SOCIAL_PROVIDERS = ['google', 'microsoft', 'facebook'] as const;
export type SocialProvider = (typeof SOCIAL_PROVIDERS)[number];

export type OAuthClient = { clientId: string; clientSecret: string };

/** A Cloudflare R2 bucket (R2 → Manage API tokens → Object Read & Write). */
export type R2Config = { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string };

export type FilesConfig = {
  /** Set → files go to R2. Unset → files go to `dir` on this machine (development). */
  r2?: R2Config;
  dir: string;
  /** Largest single file, in bytes. (How much one user may store comes from their plan: src/plans.) */
  maxFileBytes: number;
  /** Largest image an AI app may upload through MCP (upload_image), in bytes. */
  maxImageBytes: number;
  /** Most images one user's AI apps may upload in an hour. */
  imageUploadsPerHour: number;
  /** Most upload links one account's app may ask for in an hour (POST /api/files/uploads). */
  uploadsPerHour: number;
  /**
   * Months that files over Free's storage are kept once a paid plan has ended (STORAGE_KEEP_MONTHS,
   * src/files/retention.ts); 0 = for good.
   */
  keepMonths: number;
};

/** The in-app AI assistant (see src/ai/), through OpenRouter. Off without an API key. */
export type AiProvider = 'openrouter' | 'openai';

export type AiConfig = {
  /** openrouter (default), or openai: any OpenAI-compatible API at AI_BASE_URL (see ai/model.ts). */
  provider: AiProvider;
  apiKey?: string;
  /** The provider's API, e.g. https://openrouter.ai/api/v1 */
  baseURL: string;
  /** For writing and improving notes. */
  model: string;
  /** For quick jobs: flashcards, key points, questions. */
  fastModel: string;
  /** For reading pictures (typing out handwritten notes): it must take images. AI_MODEL if not set. */
  visionModel: string;
  /**
   * Asked instead when the vision model fails with a provider error while importing handwritten
   * pages (AI_VISION_FALLBACK_MODEL); none if not set. It must take images (and PDFs, for PDF pages).
   */
  visionFallbackModel?: string;
  /**
   * What AI requests cost the student in AI credits (src/ai/credit-prices.ts). How many credits a
   * user gets a day is their plan's (src/ai/credits.ts).
   */
  credits: CreditPricing;
  /**
   * US dollars per million tokens, per model: the built-in prices plus AI_MODEL_PRICES (src/ai/pricing.ts).
   * Only for what requests really cost us, when the provider doesn't report it.
   */
  prices: Prices;
  /** Most AI requests one user may make in a minute, so a stuck button or script can't burn the day's limit. */
  perMinute: number;
  /** How long answers of actions that allow it are kept for the same request (0 = no cache). */
  cacheHours: number;
  /**
   * The AI ceiling (src/ai/ceiling.ts): what the month's AI may cost us, in micro-dollars, from
   * AI_MONTHLY_BUDGET_USD; null when it isn't set, and then there is no ceiling.
   */
  monthlyBudgetMicroUsd: number | null;
};

/** Selling plans through Google Play (src/billing, docs/billing-design.md). */
export type PlayConfig = {
  /** The Android app's id, as in the Play Console (GOOGLE_PLAY_PACKAGE_NAME). */
  packageName: string;
  /** From the service account's JSON key (GOOGLE_PLAY_SERVICE_ACCOUNT), with access to the Play Developer API. */
  serviceAccount: { clientEmail: string; privateKey: string };
  /** The audience set on the Pub/Sub push subscription (GOOGLE_PLAY_PUBSUB_AUDIENCE). */
  pushAudience: string;
  /** The service account the push subscription signs in as, an email address (GOOGLE_PLAY_PUBSUB_SENDER). */
  pushSender: string;
};

/** Ads on plans that show them (src/ads, README "Ads"). */
export type AdsConfig = {
  /** At most one break ad (full screen, between study) in this many minutes (ADS_BREAK_MINUTES, default 120). */
  breakMinutes: number;
  /** Rewarded ads a student can watch for AI credits each India day (ADS_REWARDS_PER_DAY, default 3; 0 = none). */
  rewardsPerDay: number;
  /** AI credits each rewarded ad gives (ADS_REWARD_CREDITS, default 1). */
  rewardCredits: number;
};

export type Env = {
  port: number;
  baseURL: string;
  /** The MCP server's URL, which AI apps are given: {baseURL}/mcp. */
  mcpResource: string;
  secret: string;
  databaseUrl: string;
  /** Certificate authority to trust for the database's TLS (Supabase's CA certificate file). */
  databaseCaCert?: string;
  corsOrigins: string[];
  appScheme: string;
  /** Only the providers whose client id and secret are set. */
  social: Partial<Record<SocialProvider, OAuthClient>>;
  /** Microsoft tenant: 'common' = school, work and personal accounts. */
  microsoftTenantId: string;
  files: FilesConfig;
  /** Sending emails (password reset). Without a Resend key they are printed while developing. */
  email: { resendApiKey?: string; from: string };
  /**
   * Plans (src/plans): how many days of Starter each account's one free trial gives (TRIAL_DAYS,
   * default 7; 0 = no new trials).
   */
  plans: { trialDays: number };
  /** Buying plans: `play` is null, and nothing can be bought, unless BILLING_PLAY is on. */
  billing: { play: PlayConfig | null };
  ads: AdsConfig;
  /**
   * The admin pages (src/admin/): who may open them (ADMIN_EMAILS, lowercased; their accounts' emails
   * must be verified). None: the pages are off.
   */
  admin: { emails: string[] };
  ai: AiConfig;
  mcp: McpConfig;
  /**
   * POST /api/sync per account (src/sync/limits.ts): syncs a minute (SYNC_PER_MINUTE, default 120) and bytes
   * of synced data (SYNC_MAX_MB, default 200); 0 = no limit.
   */
  sync: { perMinute: number; maxBytes: number };
  handwriting: HandwritingConfig;
  account: AccountConfig;
  isDev: boolean;
};

/** Where profile photos are checked for content that isn't allowed (src/account/moderation.ts). */
export type ModerationProvider = 'ai' | 'openai' | 'ai+openai';

/** Account & profile management (src/account): profile photos, their moderation, passwords, emails. */
export type AccountConfig = {
  /** Largest profile photo upload, in bytes (AVATAR_MAX_MB). */
  avatarMaxBytes: number;
  /** Widest or tallest photo taken, in pixels (AVATAR_MAX_SIDE). */
  avatarMaxSide: number;
  /** Narrowest photo taken, in pixels (AVATAR_MIN_SIDE): the cropped circle must be at least this big. */
  avatarMinSide: number;
  /** The stored photo's side in pixels (AVATAR_SIZE); the small copy is AVATAR_THUMB_SIZE. */
  avatarSize: number;
  avatarThumbSize: number;
  /** Profile photos one user may upload in an hour (AVATAR_UPLOADS_PER_HOUR). */
  avatarUploadsPerHour: number;
  moderation: {
    /** ai: the vision model through AI_PROVIDER; openai: OpenAI's moderation API; ai+openai: both. */
    provider: ModerationProvider;
    /** The vision model that checks photos (MODERATION_MODEL, default AI_VISION_MODEL). */
    model: string;
    /** Asked again when the first check is unsure (MODERATION_SECOND_MODEL, default AI_MODEL); empty = none. */
    secondModel: string;
    /** OPENAI_MODERATION_API_KEY, for provider openai. */
    openaiApiKey?: string;
    openaiModel: string;
    /** A category score at or above this rejects the photo (MODERATION_REJECT_AT, 0..1). */
    rejectAt: number;
    /** At or above this (and below rejectAt) the photo waits for review (MODERATION_REVIEW_AT, 0..1). */
    reviewAt: number;
    /** Days a photo waiting for review is kept before it is dropped (MODERATION_REVIEW_DAYS). */
    reviewDays: number;
    /**
     * How much the vision models think before they score a photo (MODERATION_REASONING_EFFORT, OpenRouter
     * only); null: as the model does by default. A thinking model can spend its whole limit thinking.
     */
    reasoningEffort: ReasoningEffort | null;
  };
  /** Shortest new password (PASSWORD_MIN_LENGTH, at least 8; default 12). */
  passwordMinLength: number;
  /** Longest password (PASSWORD_MAX_LENGTH, default 128). */
  passwordMaxLength: number;
  /**
   * Refuse new passwords found in data breaches (PASSWORD_BREACH_CHECK): only the first 5 characters
   * of the password's SHA-1 go to Have I Been Pwned. On by default in production.
   */
  passwordBreachCheck: boolean;
  /** Email-change, password-change and deletion requests one user may make in an hour. */
  sensitivePerHour: number;
  /** Days the account audit log is kept (ACCOUNT_AUDIT_DAYS). */
  auditDays: number;
};

/** One of REASONING_EFFORTS, or null (unset, or not one of them: configWarnings says so). */
function reasoningEffortOf(value: string | undefined): ReasoningEffort | null {
  const effort = value?.trim().toLowerCase() ?? '';
  return (REASONING_EFFORTS as readonly string[]).includes(effort) ? (effort as ReasoningEffort) : null;
}

function readAccount(source: NodeJS.ProcessEnv, ai: AiConfig, isDev: boolean): AccountConfig {
  const number = (value: string | undefined, fallback: number, min = 0) => {
    const n = Number(value || fallback);
    return Number.isFinite(n) && n >= min ? n : fallback;
  };
  const fraction = (value: string | undefined, fallback: number) => {
    const n = Number(value || fallback);
    return Number.isFinite(n) && n > 0 && n <= 1 ? n : fallback;
  };
  const provider = (source.MODERATION_PROVIDER || 'ai') as ModerationProvider;
  if (!['ai', 'openai', 'ai+openai'].includes(provider)) {
    throw new Error(`MODERATION_PROVIDER must be "ai", "openai" or "ai+openai", not "${provider}".`);
  }
  const openaiApiKey = source.OPENAI_MODERATION_API_KEY || undefined;
  if (provider !== 'ai' && !openaiApiKey) throw new Error(`MODERATION_PROVIDER=${provider} needs OPENAI_MODERATION_API_KEY.`);
  const rejectAt = fraction(source.MODERATION_REJECT_AT, 0.8);
  const reviewAt = Math.min(fraction(source.MODERATION_REVIEW_AT, 0.4), rejectAt);
  const breach = source.PASSWORD_BREACH_CHECK;
  return {
    avatarMaxBytes: number(source.AVATAR_MAX_MB, 10, 0.1) * MB,
    avatarMaxSide: Math.floor(number(source.AVATAR_MAX_SIDE, 8000, 256)),
    avatarMinSide: Math.floor(number(source.AVATAR_MIN_SIDE, 128, 16)),
    avatarSize: Math.floor(number(source.AVATAR_SIZE, 512, 64)),
    avatarThumbSize: Math.floor(number(source.AVATAR_THUMB_SIZE, 128, 32)),
    avatarUploadsPerHour: Math.floor(number(source.AVATAR_UPLOADS_PER_HOUR, 10, 1)),
    moderation: {
      provider,
      model: source.MODERATION_MODEL || ai.visionModel,
      secondModel: source.MODERATION_SECOND_MODEL ?? ai.model,
      openaiApiKey,
      openaiModel: source.OPENAI_MODERATION_MODEL || 'omni-moderation-latest',
      rejectAt,
      reviewAt,
      reviewDays: Math.floor(number(source.MODERATION_REVIEW_DAYS, 14, 1)),
      reasoningEffort: reasoningEffortOf(source.MODERATION_REASONING_EFFORT),
    },
    passwordMinLength: Math.floor(number(source.PASSWORD_MIN_LENGTH, 12, 8)),
    passwordMaxLength: Math.floor(number(source.PASSWORD_MAX_LENGTH, 128, 32)),
    passwordBreachCheck: breach ? !/^(0|false|off|no)$/i.test(breach) : !isDev,
    sensitivePerHour: Math.floor(number(source.ACCOUNT_SENSITIVE_PER_HOUR, 5, 1)),
    auditDays: Math.floor(number(source.ACCOUNT_AUDIT_DAYS, 365, 1)),
  };
}

/**
 * Importing handwritten pages (photos and PDFs) as notes (src/handwriting). Photos are limited by
 * MAX_IMAGE_MB and PDFs by MAX_FILE_MB, and both count towards the user's plan storage.
 */
export type HandwritingConfig = {
  /** Most pages one import reads: photos plus the PDF pages picked (HANDWRITING_MAX_PAGES). */
  maxPages: number;
  /** Most files one import takes (HANDWRITING_MAX_FILES). */
  maxFiles: number;
  /** Imports one user may start in an hour (HANDWRITING_IMPORTS_PER_HOUR). */
  importsPerHour: number;
  /** Imports one user may have waiting or being read at once (HANDWRITING_ACTIVE_IMPORTS). */
  activeImports: number;
  /** Imports this server reads at once, for everyone together (HANDWRITING_CONCURRENCY). */
  concurrency: number;
  /** Days an import that isn't saved as a note is kept, with its files (HANDWRITING_KEEP_DAYS). */
  keepDays: number;
  /** Look for a reference picture of a textbook diagram on Wikimedia Commons (HANDWRITING_WEB_DIAGRAMS). */
  webDiagrams: boolean;
};

function readHandwriting(source: NodeJS.ProcessEnv): HandwritingConfig {
  const count = (value: string | undefined, fallback: number, min = 1) => {
    const n = Number(value || fallback);
    return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
  };
  return {
    maxPages: count(source.HANDWRITING_MAX_PAGES, 20),
    maxFiles: count(source.HANDWRITING_MAX_FILES, 20),
    importsPerHour: count(source.HANDWRITING_IMPORTS_PER_HOUR, 10),
    activeImports: count(source.HANDWRITING_ACTIVE_IMPORTS, 2),
    concurrency: count(source.HANDWRITING_CONCURRENCY, 2),
    keepDays: count(source.HANDWRITING_KEEP_DAYS, 7),
    webDiagrams: !/^(0|false|off|no)$/i.test(source.HANDWRITING_WEB_DIAGRAMS ?? ''),
  };
}

/** The MCP server's limits and links (src/mcp). */
export type McpConfig = {
  /** The StudyMe web app, for "open it in StudyMe" links: APP_URL, else the first CORS origin. */
  appURL: string;
  /** Most MCP requests one user may make in a minute (MCP_PER_MINUTE); 0 = no limit. */
  perMinute: number;
  /** Most tool calls that change the account one user may make in a minute (MCP_WRITES_PER_MINUTE). */
  writesPerMinute: number;
  /**
   * A paid plan's day with more changes than this is flagged for review, never blocked
   * (MCP_FLAG_WRITES_PER_DAY; 0 = never). The daily limits themselves come from the plans.
   */
  flagWritesPerDay: number;
  /** Days the MCP audit log is kept (MCP_AUDIT_DAYS). */
  auditDays: number;
  /** Hours an unsaved roadmap draft is kept (MCP_DRAFT_HOURS). */
  draftHours: number;
};

/** A whole number 0 or more from a setting; unset or not a number gives `fallback`. */
function readCount(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function readMcp(source: NodeJS.ProcessEnv, corsOrigins: string[]): McpConfig {
  const count = (value: string | undefined, fallback: number) => {
    const n = Number(value || fallback);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  };
  return {
    appURL: (source.APP_URL || corsOrigins[0] || 'http://localhost:8081').replace(/\/+$/, ''),
    perMinute: count(source.MCP_PER_MINUTE, 120),
    writesPerMinute: count(source.MCP_WRITES_PER_MINUTE, 30),
    flagWritesPerDay: count(source.MCP_FLAG_WRITES_PER_DAY, 2000),
    auditDays: Math.max(1, count(source.MCP_AUDIT_DAYS, 90)),
    draftHours: Math.max(1, count(source.MCP_DRAFT_HOURS, 72)),
  };
}

const MB = 1024 * 1024;

/**
 * The AI provider. OPENROUTER_API_KEY / OPENROUTER_BASE_URL still work; AI_API_KEY / AI_BASE_URL
 * are the same for any provider.
 */
function readAi(source: NodeJS.ProcessEnv): AiConfig {
  const provider: AiProvider = source.AI_PROVIDER === 'openai' ? 'openai' : 'openrouter';
  if (source.AI_PROVIDER && source.AI_PROVIDER !== provider) {
    throw new Error(`AI_PROVIDER must be "openrouter" or "openai", not "${source.AI_PROVIDER}".`);
  }
  const defaultURL = provider === 'openrouter' ? 'https://openrouter.ai/api/v1' : 'https://api.openai.com/v1';
  const number = (value: string | undefined, fallback: number) => {
    const n = Number(value || fallback);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  const model = source.AI_MODEL || 'anthropic/claude-sonnet-5.5';
  const badPrice = pricesProblem(DEFAULT_PRICING.prices);
  if (badPrice) throw new Error(`CREDIT_PRICES (src/ai/credit-prices.ts): ${badPrice}`);
  return {
    provider,
    apiKey: source.AI_API_KEY || source.OPENROUTER_API_KEY || undefined,
    baseURL: (source.AI_BASE_URL || source.OPENROUTER_BASE_URL || defaultURL).replace(/\/+$/, ''),
    model,
    fastModel: source.AI_FAST_MODEL || 'anthropic/claude-haiku-5.5',
    visionModel: source.AI_VISION_MODEL || model,
    visionFallbackModel: source.AI_VISION_FALLBACK_MODEL || undefined,
    credits: DEFAULT_PRICING,
    prices: { ...BUILT_IN_PRICES, ...parsePrices(source.AI_MODEL_PRICES) },
    perMinute: number(source.AI_PER_MINUTE, 10),
    cacheHours: number(source.AI_CACHE_HOURS, 24),
    monthlyBudgetMicroUsd: readMonthlyBudget(source.AI_MONTHLY_BUDGET_USD),
  };
}

/** AI_MONTHLY_BUDGET_USD: US dollars a month, more than 0, as micro-dollars; null when unset (no ceiling). */
function readMonthlyBudget(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  const dollars = Number(value);
  if (!Number.isFinite(dollars) || dollars <= 0 || dollars > 1_000_000) {
    throw new Error(`AI_MONTHLY_BUDGET_USD must be an amount of US dollars more than 0, like 50, not "${value}".`);
  }
  return Math.round(dollars * 1_000_000);
}

/**
 * What the server should warn about at startup: settings from before plans that no longer do anything,
 * and models without a price in US dollars (what their requests really cost is then worked out at the
 * dearest price, FALLBACK_PRICE, when the provider doesn't report it).
 */
export function aiConfigWarnings(source: NodeJS.ProcessEnv, ai: AiConfig): string[] {
  const warnings: string[] = [];
  const old = ['AI_DAILY_TOKENS', 'AI_DAILY_LIMIT', 'AI_CREDIT_TOKENS', 'AI_SMART_WEIGHT', 'AI_DAILY_CREDITS'].filter((name) => source[name]);
  if (old.length > 0) {
    warnings.push(`${old.join(', ')} no longer ${old.length === 1 ? 'does' : 'do'} anything: each plan gives its own AI credits a day (README "Plans").`);
  }
  const unpriced = missingPrices([ai.model, ai.fastModel, ai.visionModel, ai.visionFallbackModel ?? ''], ai.prices);
  if (unpriced.length > 0) {
    warnings.push(`No price in US dollars for ${unpriced.join(', ')}: when the provider doesn't report what a request cost, it is logged at the dearest price. Set AI_MODEL_PRICES.`);
  }
  return warnings;
}

/** Every warning to print when the server starts: settings that no longer do anything, and gaps in the AI's and email's. */
export function configWarnings(source: NodeJS.ProcessEnv, env: Env): string[] {
  const warnings = aiConfigWarnings(source, env.ai);
  if (source.FILE_QUOTA_MB) warnings.push('FILE_QUOTA_MB no longer does anything: how much each user may store comes from their plan (README "Plans").');
  const effort = source.MODERATION_REASONING_EFFORT?.trim();
  if (effort && !env.account.moderation.reasoningEffort) {
    warnings.push(
      `MODERATION_REASONING_EFFORT ${JSON.stringify(effort)} isn't one of ${REASONING_EFFORTS.join(', ')}, so profile-photo checks think as the model does by default.`,
    );
  }
  if (env.account.moderation.reasoningEffort && env.ai.provider !== 'openrouter') {
    warnings.push('MODERATION_REASONING_EFFORT only works through OpenRouter, and AI_PROVIDER is openai: profile-photo checks think as the model does by default.');
  }
  if (!env.isDev && !env.email.resendApiKey) {
    warnings.push('RESEND_API_KEY is not set, so no emails are sent: password resets, account notices, free trial reminders and AI ceiling alerts.');
  }
  if (!env.isDev && !env.ai.apiKey) {
    // Profile photos are checked by the AI too, unless MODERATION_PROVIDER is openai alone.
    const photos = env.account.moderation.provider === 'openai' ? '' : ", and profile photos can't be added because the AI checks them";
    warnings.push(
      `No AI key is set (OPENROUTER_API_KEY, or AI_API_KEY for another provider), so nothing that needs the AI works: the AI assistant and handwriting imports say they are not set up yet${photos}.`,
    );
  }
  const sender = env.email.resendApiKey ? senderProblem(env.email.from) : null;
  if (sender === 'malformed') {
    warnings.push(
      `EMAIL_FROM ${JSON.stringify(env.email.from)} isn't an email address or "Name <email@example.com>", so no emails are sent: password resets, account notices, free trial reminders and AI ceiling alerts.`,
    );
  }
  if (sender === 'testing' && !env.isDev) {
    const which = source.EMAIL_FROM?.trim()
      ? "EMAIL_FROM is on Resend's testing domain, resend.dev,"
      : "EMAIL_FROM is not set, so emails come from Resend's testing address, onboarding@resend.dev,";
    warnings.push(
      `${which} which only sends to the email address of your Resend account: students get no password resets, account notices or free trial reminders. Set EMAIL_FROM to an address on your own domain, verified in Resend (resend.com/domains).`,
    );
  }
  if (!env.isDev && env.ai.apiKey && env.ai.monthlyBudgetMicroUsd === null) {
    warnings.push(`AI_MONTHLY_BUDGET_USD is not set, so there is no AI ceiling: nothing limits what the month's AI can cost (README "AI ceiling").`);
  }
  const draining = Number(source.RAILWAY_DEPLOYMENT_DRAINING_SECONDS?.trim() || 0);
  if (!env.isDev && !(draining > 0)) {
    warnings.push(
      'RAILWAY_DEPLOYMENT_DRAINING_SECONDS is not set, so on a deploy Railway stops this server at once: requests in progress (an AI answer can take 3 minutes) are cut off. Set it to 200 in Railway\'s Variables (README "Deploys").',
    );
  }
  return warnings;
}

/** TRIAL_DAYS: a whole number of days, 0 to 90 (0 = no new trials); 7 when unset. */
function readTrialDays(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 7;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 0 || days > 90) throw new Error(`TRIAL_DAYS must be a whole number of days from 0 to 90, not "${value}".`);
  return days;
}

/** The service account's JSON key file. It is a secret, so the error never repeats any of it. */
function readServiceAccount(value: string): PlayConfig['serviceAccount'] {
  const parse = (): { client_email?: unknown; private_key?: unknown } | null => {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  };
  const key = parse();
  if (typeof key?.client_email !== 'string' || typeof key.private_key !== 'string') {
    throw new Error('GOOGLE_PLAY_SERVICE_ACCOUNT must be the whole JSON key file of the service account, with its client_email and private_key.');
  }
  return { clientEmail: key.client_email, privateKey: key.private_key };
}

/**
 * Google Play billing: off unless BILLING_PLAY is on. Then every setting must be there, or the server
 * doesn't start: half set up, it would take money it can't match to a student.
 */
function readPlay(source: NodeJS.ProcessEnv): PlayConfig | null {
  const on = source.BILLING_PLAY?.trim().toLowerCase() ?? '';
  if (on === '' || /^(0|false|off|no)$/.test(on)) return null;
  if (!/^(1|true|on|yes)$/.test(on)) throw new Error(`BILLING_PLAY must be on or off, not "${source.BILLING_PLAY}".`);
  const names = ['GOOGLE_PLAY_PACKAGE_NAME', 'GOOGLE_PLAY_SERVICE_ACCOUNT', 'GOOGLE_PLAY_PUBSUB_AUDIENCE', 'GOOGLE_PLAY_PUBSUB_SENDER'] as const;
  const missing = names.filter((name) => !source[name]?.trim());
  if (missing.length > 0) throw new Error(`BILLING_PLAY is on, so set ${missing.join(', ')} too (see .env.example).`);
  return {
    packageName: source.GOOGLE_PLAY_PACKAGE_NAME!.trim(),
    serviceAccount: readServiceAccount(source.GOOGLE_PLAY_SERVICE_ACCOUNT!),
    pushAudience: source.GOOGLE_PLAY_PUBSUB_AUDIENCE!.trim(),
    pushSender: source.GOOGLE_PLAY_PUBSUB_SENDER!.trim(),
  };
}

/** A whole number setting from `min` to `max`, or `fallback` when unset. */
function readWhole(name: string, value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}, not "${value}".`);
  return n;
}

/** Ads: a break ad at most every 30 minutes to 24 hours, up to 10 rewarded ads a day of 1 to 10 credits each. */
function readAds(source: NodeJS.ProcessEnv): AdsConfig {
  return {
    breakMinutes: readWhole('ADS_BREAK_MINUTES', source.ADS_BREAK_MINUTES, 120, 30, 24 * 60),
    rewardsPerDay: readWhole('ADS_REWARDS_PER_DAY', source.ADS_REWARDS_PER_DAY, 3, 0, 10),
    rewardCredits: readWhole('ADS_REWARD_CREDITS', source.ADS_REWARD_CREDITS, 1, 1, 10),
  };
}

/** STORAGE_KEEP_MONTHS: 0 (for good), or 4 to 60, so the first warning, 90 days before, always has its place; 12 when unset. */
function readKeepMonths(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 12;
  const months = Number(value);
  if (!Number.isInteger(months) || months < 0 || months > 60 || (months > 0 && months < 4)) {
    throw new Error(`STORAGE_KEEP_MONTHS must be 0, or a whole number of months from 4 to 60, not "${value}".`);
  }
  return months;
}

/** ADMIN_EMAILS: email addresses separated by commas, compared without case. Anything else is refused. */
function readAdminEmails(value: string | undefined): string[] {
  const emails = list(value).map((email) => email.toLowerCase());
  const wrong = emails.find((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
  if (wrong !== undefined) throw new Error(`ADMIN_EMAILS must be email addresses separated by commas; "${wrong}" isn't one.`);
  return [...new Set(emails)];
}

function readFiles(source: NodeJS.ProcessEnv, isDev: boolean): FilesConfig {
  const r2Values = {
    accountId: source.R2_ACCOUNT_ID ?? '',
    accessKeyId: source.R2_ACCESS_KEY_ID ?? '',
    secretAccessKey: source.R2_SECRET_ACCESS_KEY ?? '',
    bucket: source.R2_BUCKET ?? '',
  };
  const setCount = Object.values(r2Values).filter(Boolean).length;
  if (setCount > 0 && setCount < 4) {
    throw new Error('Set all of R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET, or none of them.');
  }
  // A server's own disk is often wiped on redeploy, so production must choose it on purpose.
  if (!isDev && setCount === 0 && !source.FILES_DIR) {
    throw new Error('Set the R2_* variables in production (or FILES_DIR to keep files on this machine).');
  }
  return {
    r2: setCount === 4 ? r2Values : undefined,
    dir: source.FILES_DIR || './data/files',
    maxFileBytes: Number(source.MAX_FILE_MB || 25) * MB,
    maxImageBytes: Number(source.MAX_IMAGE_MB || 10) * MB,
    imageUploadsPerHour: Number(source.IMAGE_UPLOADS_PER_HOUR || 60),
    uploadsPerHour: Number(source.FILE_UPLOADS_PER_HOUR || 300),
    keepMonths: readKeepMonths(source.STORAGE_KEEP_MONTHS),
  };
}

export function readEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const isDev = source.NODE_ENV !== 'production';
  const secret = source.BETTER_AUTH_SECRET ?? '';
  if (!isDev && (secret === '' || secret === 'change-me')) {
    throw new Error('Set BETTER_AUTH_SECRET to a long random string in production.');
  }
  const social: Env['social'] = {};
  for (const provider of SOCIAL_PROVIDERS) {
    const prefix = provider.toUpperCase(); // GOOGLE_CLIENT_ID, MICROSOFT_CLIENT_ID, FACEBOOK_CLIENT_ID
    const clientId = source[`${prefix}_CLIENT_ID`];
    const clientSecret = source[`${prefix}_CLIENT_SECRET`];
    if (clientId && clientSecret) social[provider] = { clientId, clientSecret };
  }
  const corsOrigins = list(source.CORS_ORIGINS ?? 'http://localhost:8081');
  const ai = readAi(source);
  const baseURL = (source.BETTER_AUTH_URL || `http://localhost:${source.PORT ?? 4000}`).replace(/\/+$/, '');
  return {
    port: Number(source.PORT ?? 4000),
    baseURL,
    mcpResource: `${baseURL}/mcp`,
    secret: secret || 'dev-only-secret-change-me-in-production-0123456789',
    databaseUrl: source.DATABASE_URL ?? '',
    databaseCaCert: source.DATABASE_CA_CERT || undefined,
    corsOrigins,
    appScheme: source.APP_SCHEME ?? 'studyme',
    social,
    microsoftTenantId: source.MICROSOFT_TENANT_ID || 'common',
    files: readFiles(source, isDev),
    email: {
      resendApiKey: source.RESEND_API_KEY || undefined,
      from: source.EMAIL_FROM?.trim() || 'StudyMeAI <onboarding@resend.dev>',
    },
    plans: { trialDays: readTrialDays(source.TRIAL_DAYS) },
    billing: { play: readPlay(source) },
    ads: readAds(source),
    admin: { emails: readAdminEmails(source.ADMIN_EMAILS) },
    ai,
    mcp: readMcp(source, corsOrigins),
    sync: { perMinute: readCount(source.SYNC_PER_MINUTE, 120), maxBytes: readCount(source.SYNC_MAX_MB, 200) * MB },
    handwriting: readHandwriting(source),
    account: readAccount(source, ai, isDev),
    isDev,
  };
}
