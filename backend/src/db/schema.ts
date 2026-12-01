import { bigint, index, integer, jsonb, pgSequence, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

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
