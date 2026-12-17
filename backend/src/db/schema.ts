import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  bigserial,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { user } from './auth-schema.ts';

export * from './auth-schema.ts';

/** Every write to synced_rows takes the next number, so devices can ask "what changed after N?". */
export const syncRev = pgSequence('sync_rev');

/**
 * The user's data, one row per app record (a deck, card, folder, note, tag or note-tag link).
 * `data` is the record exactly as the app's SQLite table holds it (snake_case columns), so the
 * app can add columns without a server change. The newest `modified_at` wins a conflict.
 */
export const syncedRows = pgTable(
  'synced_rows',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    table: text('table_name').notNull(),
    rowId: text('row_id').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    modifiedAt: timestamp('modified_at', { withTimezone: true, mode: 'string' }).notNull(),
    rev: bigint('rev', { mode: 'number' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.table, t.rowId] }), index('synced_rows_user_rev_idx').on(t.userId, t.rev)],
);

/**
 * Files attached to cards and notes, kept in object storage (R2, or a folder in development).
 * The attachment row itself syncs through synced_rows; this table says who owns each stored
 * file and how big it is, for the storage quota. `uploadedAt` is null until the upload is checked.
 */
export const files = pgTable(
  'files',
  {
    key: text('key').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    size: bigint('size', { mode: 'number' }).notNull(),
    mimeType: text('mime_type').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true, mode: 'string' }),
    /** The file's name as the user or AI app gave it (cleaned); set for images uploaded through MCP. */
    name: text('name'),
    /**
     * The https link an image was downloaded from (MCP upload_image `image_url`), so a note can
     * credit where it came from. Null for images given as a file.
     */
    sourceUrl: text('source_url'),
    /**
     * Set for an image an AI app uploaded that isn't attached to a note yet: after this the
     * file is removed (see removeExpiredUploads). Attaching it clears it.
     */
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }),
  },
  (t) => [index('files_user_idx').on(t.userId), index('files_expires_idx').on(t.expiresAt)],
);

/**
 * Each user's AI use each day, for the plan's daily allowance of AI credits (src/ai/credits.ts). `day`
 * is the India date ('YYYY-MM-DD', IST) since AI credits; rows from before are UTC dates.
 */
export const aiUsage = pgTable(
  'ai_usage',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    day: text('day').notNull(),
    /** Requests answered (before AI credits: the AI tokens used). */
    count: integer('count').notNull().default(0),
    /** AI credits taken from the day's allowance, requests still running included (credit_ledger has each one). */
    credits: integer('credits').notNull().default(0),
    /**
     * What the day's answered requests really cost us, in micro-dollars: for margins, not what the student
     * pays. Answered requests only, and nothing reads it: the AI ceiling, the admin pages and ai:caps count ai_requests, failed answers included.
     */
    microUsd: bigint('micro_usd', { mode: 'number' }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] })],
);

/**
 * One row per in-app AI request (src/ai/log.ts): which action and model, the tokens and cost the
 * provider reported, how long it took and how it ended. For watching spend per user
 * (npm run ai:costs); the student's text is not kept here.
 */
export const aiRequests = pgTable(
  'ai_requests',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    action: text('action').notNull(),
    model: text('model').notNull(),
    /** ok | cached | error */
    status: text('status').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    /** US dollars, as the provider reported it; null when it doesn't say. */
    cost: doublePrecision('cost'),
    durationMs: integer('duration_ms').notNull().default(0),
    /** For errors: the message the student was shown. */
    error: text('error'),
    /**
     * Where the student is, as an ISO 3166-1 code ('IN'). Null for now: nothing tells the server. Meant
     * to come from the student's Google Play purchase once billing exists (docs/billing-design.md).
     */
    country: text('country'),
    /**
     * The currency the student's plan is priced in, as an ISO 4217 code: 'INR' for every plan today
     * (plans/catalog.ts). Null on requests logged before migration 0019.
     */
    currency: text('currency'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [index('ai_requests_user_created_idx').on(t.userId, t.createdAt), index('ai_requests_created_idx').on(t.createdAt)],
);

/**
 * Answers kept for actions that allow it (src/ai/log.ts), so the same request from the same user
 * within AI_CACHE_HOURS is answered without asking the AI again. Keyed by user, so no one is ever
 * given an answer made from someone else's notes.
 */
export const aiCache = pgTable(
  'ai_cache',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** sha256 of the model, settings and messages. */
    key: text('key').notNull(),
    answer: text('answer').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] }), index('ai_cache_created_idx').on(t.createdAt)],
);

/**
 * Roadmaps an AI app (ChatGPT, Claude) made through MCP that the student hasn't approved yet
 * (src/paths/service.ts). Kept here, not in synced_rows, so nothing reaches the student's account
 * or devices before they have seen the preview and said yes. `previewedAt` is set by
 * preview_learning_path and cleared when the draft changes; create_learning_path needs it.
 * `savedPathId` makes saving idempotent: saving the same draft again returns the same path.
 */
export const mcpPathDrafts = pgTable(
  'mcp_path_drafts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** The AI app that made it (its OAuth client id). */
    clientId: text('client_id'),
    /** The checked roadmap and the student's settings for it. */
    draft: jsonb('draft').$type<Record<string, unknown>>().notNull(),
    previewedAt: timestamp('previewed_at', { withTimezone: true, mode: 'string' }),
    savedPathId: text('saved_path_id'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    /** Unsaved drafts are removed after this. */
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (t) => [index('mcp_path_drafts_user_idx').on(t.userId), index('mcp_path_drafts_expires_idx').on(t.expiresAt)],
);

/**
 * What AI apps did in each user's account through MCP (src/mcp/audit.ts): which app, which tool,
 * whether it worked and what it touched (ids and counts, never the student's text). Shown to the
 * student in the app's Connect AI screen; kept for MCP_AUDIT_DAYS.
 */
export const mcpAuditLog = pgTable(
  'mcp_audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    clientId: text('client_id'),
    tool: text('tool').notNull(),
    /** ok | error | refused (rate limit) */
    status: text('status').notNull(),
    /** Ids and counts the call touched, e.g. {"pathId":"…","sessions":42}. */
    detail: jsonb('detail').$type<Record<string, unknown>>(),
    durationMs: integer('duration_ms').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [index('mcp_audit_user_created_idx').on(t.userId, t.createdAt), index('mcp_audit_created_idx').on(t.createdAt)],
);

/**
 * What AI apps have learned about the student that the app itself doesn't keep, so the next
 * conversation needn't ask again: their time zone and the language they like to learn in.
 */
export const mcpUserSettings = pgTable('mcp_user_settings', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  timeZone: text('time_zone'),
  language: text('language'),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
});

/**
 * Notes shared by link (src/share): anyone with the link's token can read the note, as it is now in
 * the owner's account, with its tabs, and save a copy. One link per note. Stopping sharing deletes
 * the row, so the link stops working for good; sharing again makes a new link.
 */
export const noteShares = pgTable(
  'note_shares',
  {
    token: text('token').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** The note's id in the app (a notes row in synced_rows). */
    noteId: text('note_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('note_shares_user_note_idx').on(t.userId, t.noteId)],
);

/**
 * Handwritten pages a student imports as a note (src/handwriting): photos of paper notes and PDFs,
 * read by AI in the background. The app makes the id, so asking twice makes one import. Nothing
 * reaches the student's notes from here: the app shows what was read for them to check, then saves
 * the note on the device like any other; `noteId` is the note it became.
 */
export const handwritingImports = pgTable(
  'handwriting_imports',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** draft (adding files) | queued | processing | ready | failed | cancelled | saved */
    status: text('status').notNull().default('draft'),
    /** While processing: preparing | reading | organizing | checking | finishing */
    stage: text('stage'),
    /** How the pages become a note: exact | structured | clean | exam */
    mode: text('mode').notNull().default('structured'),
    /** What else to make (summary, key points, Q&A, quiz, diagrams, keep the pages) and the student's wishes. */
    options: jsonb('options').$type<Record<string, unknown>>().notNull().default({}),
    title: text('title').notNull().default(''),
    /** The app's folder the note goes in (a folders row id); null = the top of Notes. */
    folderId: text('folder_id'),
    pageCount: integer('page_count').notNull().default(0),
    pagesDone: integer('pages_done').notNull().default(0),
    /** Made once the pages are read: title, summary, tabs, diagrams, and what to check. */
    result: jsonb('result').$type<Record<string, unknown>>(),
    /** Why it stopped, for the student. */
    error: text('error'),
    /** out_of_tokens | ai_unavailable | unreadable | internal */
    errorCode: text('error_code'),
    /** AI tokens charged for its requests, before AI credits; no longer written (see credits). */
    tokensUsed: integer('tokens_used').notNull().default(0),
    /** What its answered requests really cost us, all together, in micro-dollars; nothing reads it: the AI ceiling, the admin pages and ai:caps count ai_requests, failed answers included. */
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }).notNull().default(0),
    /** The AI credits its requests cost the student, all together. */
    credits: integer('credits').notNull().default(0),
    /** How many times processing started (a retry, or picking it up again after a restart). */
    attempts: integer('attempts').notNull().default(0),
    /** Set while it is being processed; an old one means the server stopped, and it is queued again. */
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true, mode: 'string' }),
    noteId: text('note_id'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'string' }),
    /** Removed after this, with the files no note uses. */
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (t) => [
    index('handwriting_imports_user_idx').on(t.userId, t.createdAt),
    index('handwriting_imports_status_idx').on(t.status, t.updatedAt),
    index('handwriting_imports_expires_idx').on(t.expiresAt),
  ],
);

/**
 * An import's files as the student added them: photos of pages and PDFs. Each is stored like an
 * attachment, at files.key = u/<user id>/<id>, so the note can keep it without a copy.
 */
export const handwritingImportFiles = pgTable(
  'handwriting_import_files',
  {
    importId: text('import_id')
      .notNull()
      .references(() => handwritingImports.id, { onDelete: 'cascade' }),
    /** The app's id for the file; it becomes the note attachment's file. */
    id: text('id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** Where it is stored; null once the stored file is gone. */
    fileKey: text('file_key').references(() => files.key, { onDelete: 'set null' }),
    /** The name the student's device gave it (cleaned). */
    name: text('name').notNull(),
    /** image | pdf, from the file's own bytes once it is checked. */
    kind: text('kind'),
    mimeType: text('mime_type').notNull(),
    size: bigint('size', { mode: 'number' }).notNull().default(0),
    width: integer('width'),
    height: integer('height'),
    /** A PDF's number of pages. */
    pageCount: integer('page_count'),
    /** pending (waiting for its upload) | ready (checked) | rejected */
    status: text('status').notNull().default('pending'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.importId, t.id] }),
    // A stored file belongs to one import.
    uniqueIndex('handwriting_import_files_user_file_idx').on(t.userId, t.id),
  ],
);

/** One page to read: a photo, or one page of a PDF, in the order the student put them. */
export const handwritingImportPages = pgTable(
  'handwriting_import_pages',
  {
    importId: text('import_id').notNull(),
    /** 0, 1, 2…: the page's place in the note. */
    position: integer('position').notNull(),
    fileId: text('file_id').notNull(),
    /** For a PDF, which of its pages (1 = first); null for a photo. */
    pdfPage: integer('pdf_page'),
    /** pending | done | failed */
    status: text('status').notNull().default('pending'),
    /** What the AI read, checked: the page as text, its layout notes, diagrams, what it was unsure of. */
    reading: jsonb('reading').$type<Record<string, unknown>>(),
    /** The page as a note in the import's mode; null until organised (the exact mode uses the reading). */
    organized: text('organized'),
    error: text('error'),
    attempts: integer('attempts').notNull().default(0),
    /** AI tokens charged for reading and organising this page, before AI credits; no longer written. */
    tokens: integer('tokens').notNull().default(0),
    /** What reading and organising this page really cost us (answered requests), in micro-dollars; nothing reads it: the AI ceiling, the admin pages and ai:caps count ai_requests, failed answers included. */
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }).notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.importId, t.position] }),
    foreignKey({ columns: [t.importId], foreignColumns: [handwritingImports.id] }).onDelete('cascade'),
    foreignKey({
      columns: [t.importId, t.fileId],
      foreignColumns: [handwritingImportFiles.importId, handwritingImportFiles.id],
    }).onDelete('cascade'),
  ],
);

/**
 * The parts of a student's profile the sign-in tables (auth-schema.ts) don't keep (src/account).
 * The display name and email stay on `user`, owned by Better Auth; this row holds the profile photo
 * and the account's privacy and notification choices. Made the first time it is needed.
 */
export const userProfiles = pgTable('user_profiles', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  /** The approved profile photo (512 px WebP) in file storage; the small copy is at `<key>-sm`. Null = the default avatar. */
  avatarKey: text('avatar_key'),
  avatarUpdatedAt: timestamp('avatar_updated_at', { withTimezone: true, mode: 'string' }),
  /** A photo waiting for a person to review it (moderation was unsure); never shown until approved. */
  pendingAvatarKey: text('pending_avatar_key'),
  pendingAvatarAt: timestamp('pending_avatar_at', { withTimezone: true, mode: 'string' }),
  /** The avatar_moderation row of the pending photo. */
  pendingModerationId: bigint('pending_moderation_id', { mode: 'number' }),
  /** Email me each time my account is signed in to. */
  signInAlerts: boolean('sign_in_alerts').notNull().default(false),
  profileUpdatedAt: timestamp('profile_updated_at', { withTimezone: true, mode: 'string' }),
});

/**
 * Each profile photo's moderation decision (src/account/moderation.ts): what was decided, why, by
 * which model, and its scores. Restricted: no API returns these rows; students only see the outcome.
 * The image itself is never kept here. No foreign key, so decisions outlive a deleted account for
 * the audit (`user_id` is then just an id).
 */
export const avatarModeration = pgTable(
  'avatar_moderation',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: text('user_id').notNull(),
    /** approved | rejected | review (waiting for a person) | review_approved | review_rejected | review_expired */
    status: text('status').notNull(),
    /** The category that decided it (sexual, violence_graphic, …); null when approved. */
    reason: text('reason'),
    /** Category → 0..1, from every check made. */
    scores: jsonb('scores').$type<Record<string, number>>().notNull().default({}),
    /** Which checks ran: "ai:<model>", "openai:<model>", "second:<model>". */
    checkedBy: text('checked_by').notNull(),
    /** sha256 of the cleaned image, to tell repeats apart without keeping the picture. */
    imageHash: text('image_hash').notNull(),
    /** Where a photo waiting for review is stored; cleared once it is decided. */
    storageKey: text('storage_key'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true, mode: 'string' }),
    /** Who decided a review (the operator's name given to the review script). */
    reviewedBy: text('reviewed_by'),
  },
  (t) => [index('avatar_moderation_user_idx').on(t.userId, t.createdAt), index('avatar_moderation_status_idx').on(t.status, t.createdAt)],
);

/**
 * Single-use links the account emails out (src/account/tokens.ts): confirming a new email,
 * cancelling an email change, deleting the account. Only a sha256 of each token is kept, so a copy
 * of the database can't be used to follow one.
 */
export const accountTokens = pgTable(
  'account_tokens',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** email_change | email_change_cancel | delete_account */
    purpose: text('purpose').notNull(),
    /** For an email change: { newEmail, requestId }. */
    data: jsonb('data').$type<Record<string, string>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
    /** Set when it is used or replaced; a used token never works again. */
    usedAt: timestamp('used_at', { withTimezone: true, mode: 'string' }),
  },
  (t) => [index('account_tokens_user_idx').on(t.userId, t.purpose), index('account_tokens_expires_idx').on(t.expiresAt)],
);

/**
 * Security-relevant changes to accounts (src/account/audit.ts): name, photo, email and password
 * changes, sessions signed out, deletion. Never passwords, tokens or the email addresses themselves.
 * No foreign key, so the record of a deletion stays after the account is gone (ACCOUNT_AUDIT_DAYS).
 */
export const accountAuditLog = pgTable(
  'account_audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: text('user_id').notNull(),
    event: text('event').notNull(),
    detail: jsonb('detail').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [index('account_audit_user_idx').on(t.userId, t.createdAt), index('account_audit_created_idx').on(t.createdAt)],
);

/**
 * Every version of every plan's terms (src/plans): prices, AI credits, MCP changes, storage, rollover,
 * ads and features. A row never changes: a new price or limit is the plan's next version, and each
 * subscription points at the version it has, so past and running periods keep their terms. Migration
 * 0013 put in the launch plans (src/plans/catalog.ts) as version 1.
 */
export const planVersions = pgTable(
  'plan_versions',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** free | starter | plus | pro | pro_max */
    plan: text('plan').notNull(),
    version: integer('version').notNull(),
    name: text('name').notNull(),
    /** Prices in paise (₹1 = 100). No yearly price: null. */
    monthlyPaise: integer('monthly_paise').notNull(),
    annualPaise: integer('annual_paise'),
    dailyCredits: integer('daily_credits').notNull(),
    /** Changes AI apps may make through MCP a day; null = no daily limit. */
    mcpWritesPerDay: integer('mcp_writes_per_day'),
    storageMb: integer('storage_mb').notNull(),
    /** Most unused AI credits that carry over; 0 = none. */
    rolloverCap: integer('rollover_cap').notNull().default(0),
    ads: boolean('ads').notNull(),
    features: jsonb('features').$type<string[]>().notNull().default([]),
    /** How many people the plan is for: the main account and the users it adds (src/members). 1 = only the main account. */
    maxUsers: integer('max_users').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    /** 'launch' for the first versions, else who published it. */
    createdBy: text('created_by').notNull(),
    note: text('note'),
  },
  (t) => [uniqueIndex('plan_versions_plan_version_idx').on(t.plan, t.version)],
);

/**
 * Who has which plan, from when until when (src/plans/service.ts): a free trial, a plan given by hand,
 * free days from an offer (src/offers), or one paid for through Google Play (src/billing). A user with none
 * in force is on Free. Rows stay when they end, so what someone had at any time can be looked up.
 */
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** The plan version (terms) it has for as long as it runs. */
    planVersionId: bigint('plan_version_id', { mode: 'number' })
      .notNull()
      .references(() => planVersions.id),
    /** trial | grant (given by hand) | offer (free days from an offer) | play (paid for through Google Play) */
    source: text('source').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true, mode: 'string' }).notNull(),
    /** Null = until it is revoked. */
    endsAt: timestamp('ends_at', { withTimezone: true, mode: 'string' }),
    /** Set when it is taken away early: it stops counting at once. */
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [
    index('subscriptions_user_idx').on(t.userId, t.startsAt),
    // One free trial per account, ever: an ended or revoked one still counts (src/plans/trial.ts).
    uniqueIndex('subscriptions_one_trial_idx').on(t.userId).where(sql`${t.source} = 'trial'`),
  ],
);

/**
 * Emails sent about a subscription (src/plans/trial.ts): the reminders that a free trial is ending.
 * A row is written just before its email is sent, so two servers never send the same one. `error` is
 * set when the email service refused it for good (a bad address); it isn't tried again.
 */
export const subscriptionEmails = pgTable(
  'subscription_emails',
  {
    subscriptionId: text('subscription_id')
      .notNull()
      .references(() => subscriptions.id, { onDelete: 'cascade' }),
    /** trial_ends_in_3_days | trial_ends_tomorrow */
    kind: text('kind').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    /** Why the email service refused it for good; null = sent. */
    error: text('error'),
  },
  (t) => [primaryKey({ columns: [t.subscriptionId, t.kind] })],
);

/**
 * What admins did on the admin pages (src/admin/): a plan's new version published, a plan given to
 * someone, a subscription ended early. `details` has what was changed and the admin's note. Rows about
 * a user go when their account is deleted; an admin's own rows keep their email if their account goes.
 */
export const adminActions = pgTable(
  'admin_actions',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    adminId: text('admin_id').references(() => user.id, { onDelete: 'set null' }),
    adminEmail: text('admin_email').notNull(),
    /** publish_plan | grant_plan | end_subscription | create_offer | end_offer */
    action: text('action').notNull(),
    /** The user it was about, if any. */
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [index('admin_actions_created_idx').on(t.createdAt), index('admin_actions_user_idx').on(t.userId, t.createdAt)],
);

/**
 * Changes each user's AI apps made through MCP on each day (India time), for the plans' daily limits
 * (src/mcp/quota.ts). `flaggedAt` is set the first time a paid plan's day goes over
 * MCP_FLAG_WRITES_PER_DAY, for someone to look at; it never blocks anything.
 */
export const mcpUsage = pgTable(
  'mcp_usage',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    day: text('day').notNull(),
    writes: integer('writes').notNull().default(0),
    flaggedAt: timestamp('flagged_at', { withTimezone: true, mode: 'string' }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] }), index('mcp_usage_flagged_idx').on(t.flaggedAt)],
);

/**
 * Changes AI apps made with an idempotency_key (src/mcp/quota.ts), with their answer, so the same
 * change sent again (a retry) gets that answer back instead of being made and counted twice. Kept a day.
 */
export const mcpIdempotency = pgTable(
  'mcp_idempotency',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    tool: text('tool').notNull(),
    /** sha256 of the tool's arguments: the same key with other arguments is refused. */
    argsHash: text('args_hash').notNull(),
    /** The tool's answer once the change is made; null while it is being made. */
    result: jsonb('result').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] }), index('mcp_idempotency_created_idx').on(t.createdAt)],
);

/**
 * Every movement of AI credits (src/ai/credits.ts). A `charge` is one AI request's price: `held` while
 * it runs, then `charged` (with what the request really cost us, for margins) or `refunded` when it
 * failed. A `rollover` is a finished day's unused credits carried over, on a plan with rollover. A
 * request sent with an Idempotency-Key keeps the key and its answer for a day, so the same request
 * sent again gets that answer back instead of being charged twice.
 */
export const creditLedger = pgTable(
  'credit_ledger',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** charge | rollover */
    kind: text('kind').notNull(),
    /** The India day the credits count on. */
    day: text('day').notNull(),
    /** A charge's price, or the credits carried over. */
    credits: integer('credits').notNull(),
    /** The part of a charge paid from credits carried over; the rest is from the day's allowance. */
    fromRollover: integer('from_rollover').notNull().default(0),
    /** A charge: held | charged | refunded. A rollover: done. */
    status: text('status').notNull(),
    /** A charge's action (its name in ai_requests) and model. */
    action: text('action'),
    model: text('model'),
    /** What a charged request really cost us, in micro-dollars. Charged requests only; nothing reads it: the AI ceiling, the admin pages and ai:caps count ai_requests, failed answers included. */
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }),
    /** The Idempotency-Key a request was sent with, for a day. */
    requestKey: text('request_key'),
    /** sha256 of that request: the same key for a different request is refused. */
    requestHash: text('request_hash'),
    /** The answer of a request with a key, kept for a day to give again. */
    answer: jsonb('answer').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    /** When a charge was charged or refunded. */
    settledAt: timestamp('settled_at', { withTimezone: true, mode: 'string' }),
  },
  (t) => [
    index('credit_ledger_user_created_idx').on(t.userId, t.createdAt),
    uniqueIndex('credit_ledger_user_key_idx').on(t.userId, t.requestKey).where(sql`${t.requestKey} IS NOT NULL`),
    index('credit_ledger_held_idx').on(t.createdAt).where(sql`${t.status} = 'held'`),
    index('credit_ledger_keyed_idx').on(t.createdAt).where(sql`${t.requestKey} IS NOT NULL`),
  ],
);

/**
 * Each user's AI credits carried over from earlier days (src/ai/credits.ts), and the last day whose
 * unused credits have been looked at for that. A charge locks this row, so one user's charges happen
 * one at a time.
 */
export const creditBalances = pgTable('credit_balances', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  rollover: integer('rollover').notNull().default(0),
  /** The India day up to which unused credits have been carried over (or found not to carry over). */
  rolledThrough: text('rolled_through').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
});

/**
 * The AI ceiling's alerts to the admins (src/ai/ceiling.ts): one per India month and level (80 or 100,
 * the % of the month's ceiling spent). A row is written just before its email goes out, so two servers
 * never send the same one, and removed again when it couldn't be sent, so the next run tries again.
 */
export const aiCeilingAlerts = pgTable(
  'ai_ceiling_alerts',
  {
    /** 'YYYY-MM', India time. */
    month: text('month').notNull(),
    level: integer('level').notNull(),
    /** What the month's AI had cost us, and its ceiling, when the alert went out: micro-dollars. */
    spentMicroUsd: bigint('spent_micro_usd', { mode: 'number' }).notNull(),
    limitMicroUsd: bigint('limit_micro_usd', { mode: 'number' }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.month, t.level] })],
);

/**
 * What deleted accounts' AI requests cost us, per India day, with nothing about the accounts. When an
 * account is deleted, its ai_requests rows go, and their cost is added here first (forgetRequests in
 * src/ai/log.ts), so the AI ceiling's spend for the month and the admin overview's days still count
 * what the provider billed.
 */
export const deletedAiSpend = pgTable('deleted_ai_spend', {
  /** The India day the requests were made ('2026-12-10'). */
  day: text('day').primaryKey(),
  /** What they cost us, failed ones included, in micro-dollars, priced as the AI ceiling prices them. */
  microUsd: bigint('micro_usd', { mode: 'number' }).notNull().default(0),
  /** Of that, what the failed ones cost. */
  failedMicroUsd: bigint('failed_micro_usd', { mode: 'number' }).notNull().default(0),
});

/**
 * Accounts on Free whose paid plan ended while their files take up more than Free's storage, and when
 * their oldest extra files are deleted (src/files/retention.ts). The row goes as soon as they are back
 * under, or on a plan again. Three warning emails go out before anything is deleted.
 */
export const storageOverages = pgTable('storage_overages', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  overSince: timestamp('over_since', { withTimezone: true, mode: 'string' }).notNull(),
  /** Nothing is deleted before this. The last warning moves it on if it went out late. */
  deleteAfter: timestamp('delete_after', { withTimezone: true, mode: 'string' }).notNull(),
  /** How many of the warnings are done (sent, or passed over because a later one was due): 0 to 3. */
  warnings: integer('warnings').notNull().default(0),
  warnedAt: timestamp('warned_at', { withTimezone: true, mode: 'string' }),
  /** Why the email service refused the newest warning for good; while set, nothing is deleted. */
  error: text('error'),
});

/**
 * Plans bought through Google Play (src/billing/play.ts): one row per purchase token, as Google last
 * described it. What the student gets is the `subscriptions` row it points to. When the account is deleted
 * the row stays without the user, so the sales still add up and its renewal can be stopped.
 */
export const playPurchases = pgTable(
  'play_purchases',
  {
    purchaseToken: text('purchase_token').primaryKey(),
    /** Null once the account is deleted. */
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    /** starter | plus | pro | pro_max */
    productId: text('product_id').notNull(),
    /** monthly | yearly */
    basePlanId: text('base_plan_id'),
    /** active | grace | canceled | on_hold | paused | expired, or replaced: another purchase took its place. */
    state: text('state').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }),
    autoRenewing: boolean('auto_renewing').notNull(),
    /** The order of the newest payment, as the Play Console names it. */
    orderId: text('order_id'),
    /** The purchase this one took the place of (a change of plan). */
    linkedPurchaseToken: text('linked_purchase_token'),
    subscriptionId: text('subscription_id').references(() => subscriptions.id, { onDelete: 'set null' }),
    /** Bought by a licence tester: gives the plan, but no money was paid. */
    testPurchase: boolean('test_purchase').notNull().default(false),
    /** The buyer's billing country (ISO 3166-1, 'IN') and currency (ISO 4217, 'INR'). */
    regionCode: text('region_code'),
    currency: text('currency'),
    /** When Google was told the purchase was received; it refunds one that isn't within 3 days. */
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true, mode: 'string' }),
    /** When Google was last asked about it. An answer asked for earlier than this is out of date. */
    checkedAt: timestamp('checked_at', { withTimezone: true, mode: 'string' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [index('play_purchases_user_idx').on(t.userId), index('play_purchases_checked_idx').on(t.checkedAt)],
);

/**
 * AI credits earned by watching a rewarded ad (src/ads), one row per ad Google says was watched to the
 * end. They add to that India day's allowance only. The transaction id Google gives each view is the
 * key, so a callback sent again never pays twice.
 */
export const adRewards = pgTable(
  'ad_rewards',
  {
    transactionId: text('transaction_id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** The India day the credits are for ('2026-12-16'). */
    day: text('day').notNull(),
    credits: integer('credits').notNull(),
    /** The AdMob ad unit the ad was shown in. */
    adUnit: text('ad_unit'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [index('ad_rewards_user_day_idx').on(t.userId, t.day)],
);

/**
 * When each user on a plan with ads last had a break ad (src/ads): one full-screen ad at most every
 * ADS_BREAK_MINUTES. Made the first time the app asks, so a new student's first ad is that long away.
 * A reward is granted with this row locked, so two at once can't pass the day's limit.
 */
export const adBreaks = pgTable('ad_breaks', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  lastBreakAt: timestamp('last_break_at', { withTimezone: true, mode: 'string' }).notNull(),
});

/**
 * The users a main account added to its plan (src/members). Each is an account of its own (a `user` row
 * with its own notes, flashcards and study history) with no email or password of its own: it is reached
 * only by switching to it on a device the main account is signed in to, and it uses the main account's
 * plan, AI credits and storage. Deleting a user removes its row here. The main account can't be deleted
 * while it has users: deleting an account deletes its users first (src/account/deletion.ts).
 */
export const accountMembers = pgTable(
  'account_members',
  {
    memberId: text('member_id')
      .primaryKey()
      .references(() => user.id, { onDelete: 'cascade' }),
    ownerId: text('owner_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [index('account_members_owner_idx').on(t.ownerId)],
);

/**
 * Offers (src/offers): a plan free for some days, or a Google Play offer that sells it for less, shown on
 * Plans to the main accounts it is for. Who sees one: accounts that never bought a plan (`new_buyers_only`),
 * those that opened its link or typed its `code`, a `share_percent` of accounts, from `starts_at` until
 * `ends_at`, while places are left (`taken` of `places`). Made and ended on the admin pages; never edited.
 */
export const offers = pgTable('offers', {
  id: text('id').primaryKey(),
  /** What students see: a name, and a line about it. */
  title: text('title').notNull(),
  details: text('details'),
  /** starter | plus | pro | pro_max */
  plan: text('plan').notNull(),
  /** days: the plan free for `days` days (a subscription with source 'offer'); play: a Google Play offer on it. */
  gives: text('gives').notNull(),
  days: integer('days'),
  /** The Play offer: its base plan (monthly | yearly) and its id in the Play Console. */
  playBasePlan: text('play_base_plan'),
  playOfferId: text('play_offer_id'),
  /** Only for accounts that never bought a plan through Google Play (a first purchase). */
  newBuyersOnly: boolean('new_buyers_only').notNull().default(false),
  /** Upper case. Set: only accounts that opened the offer's link or typed this code see it. */
  code: text('code').unique(),
  /** Most accounts that can take it; null = no limit. */
  places: integer('places'),
  /** Places taken so far. */
  taken: integer('taken').notNull().default(0),
  /** The share of accounts that see it, 1 to 100: the same accounts always, picked by the offer and account ids. */
  sharePercent: integer('share_percent').notNull().default(100),
  startsAt: timestamp('starts_at', { withTimezone: true, mode: 'string' }).notNull(),
  /** Null = until it is ended. */
  endsAt: timestamp('ends_at', { withTimezone: true, mode: 'string' }),
  /** Set when an admin ends it early. */
  endedAt: timestamp('ended_at', { withTimezone: true, mode: 'string' }),
  /** Who made it (an admin's email), and why. */
  createdBy: text('created_by').notNull(),
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
});

/**
 * Each main account's use of an offer (src/offers): when it opened the offer's link or typed its code, and
 * when it took it, with what that gave: the subscription of its free days, or the Google Play purchase it was
 * bought with. One row per offer and account, so an account takes an offer once.
 */
export const offerClaims = pgTable(
  'offer_claims',
  {
    offerId: text('offer_id')
      .notNull()
      .references(() => offers.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    unlockedAt: timestamp('unlocked_at', { withTimezone: true, mode: 'string' }),
    takenAt: timestamp('taken_at', { withTimezone: true, mode: 'string' }),
    subscriptionId: text('subscription_id').references(() => subscriptions.id, { onDelete: 'set null' }),
    purchaseToken: text('purchase_token').references(() => playPurchases.purchaseToken, { onDelete: 'set null' }),
  },
  (t) => [primaryKey({ columns: [t.offerId, t.userId] }), index('offer_claims_user_idx').on(t.userId)],
);
