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

/** How many in-app AI requests each user made each day (UTC, 'YYYY-MM-DD'), for the daily limit. */
export const aiUsage = pgTable(
  'ai_usage',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    day: text('day').notNull(),
    count: integer('count').notNull().default(0),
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
    /** AI tokens charged for its requests, all together. */
    tokensUsed: integer('tokens_used').notNull().default(0),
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
    /** AI tokens charged for reading and organising this page. */
    tokens: integer('tokens').notNull().default(0),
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
