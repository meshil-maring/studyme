import type { SQLiteDatabase } from 'expo-sqlite';

import { listActivity, recordReview, recordStudyTime } from '@/data/activity';
import { migrateDbIfNeeded } from '@/data/db';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;

beforeEach(async () => {
  db = await createTestDb();
});

describe('study activity', () => {
  it('counts reviewed cards per local day', async () => {
    await recordReview(db, new Date(2026, 10, 24, 23, 50));
    await recordReview(db, new Date(2026, 10, 25, 8, 0));
    await recordReview(db, new Date(2026, 10, 25, 21, 0));

    expect(await listActivity(db)).toEqual([
      { day: '2026-11-24', cards: 1, seconds: 0 },
      { day: '2026-11-25', cards: 2, seconds: 0 },
    ]);
  });

  it('adds up study time per local day', async () => {
    await recordStudyTime(db, 90, new Date(2026, 10, 24, 22, 0));
    await recordReview(db, new Date(2026, 10, 25, 8, 0));
    await recordStudyTime(db, 600, new Date(2026, 10, 25, 8, 5));
    await recordStudyTime(db, 30.4, new Date(2026, 10, 25, 9, 0));
    await recordStudyTime(db, 0, new Date(2026, 10, 26, 9, 0)); // nothing to add

    expect(await listActivity(db)).toEqual([
      { day: '2026-11-24', cards: 0, seconds: 90 },
      { day: '2026-11-25', cards: 1, seconds: 630 },
    ]);
  });

  it('keeps the history from before it synced, and queues it for a signed-in account', async () => {
    // The database as version 16 left it.
    await db.execAsync(`
      DROP TABLE study_days;
      CREATE TABLE study_log (day TEXT PRIMARY KEY NOT NULL, cards INTEGER NOT NULL DEFAULT 0, seconds INTEGER NOT NULL DEFAULT 0);
      INSERT INTO study_log VALUES ('2026-11-24', 3, 120);
      INSERT INTO sync_state VALUES ('user_id', 'user-1'), ('cursor', '42');
      -- Columns later versions add, which version 16 didn't have yet.
      DROP INDEX idx_cards_note_id;
      ALTER TABLE cards DROP COLUMN note_id;
      DROP TRIGGER notes_purge_attachments;
      ALTER TABLE notes DROP COLUMN purged_at;
      ALTER TABLE folders DROP COLUMN purged_at;
      ALTER TABLE note_attachments DROP COLUMN source_url;
      DROP INDEX cards_recall_at;
      ALTER TABLE cards DROP COLUMN recall_at;
      ALTER TABLE reminders DROP COLUMN end_minute;
      ALTER TABLE learning_paths DROP COLUMN completed_at;
      DROP TRIGGER cards_purge_attachments;
      ALTER TABLE cards DROP COLUMN purged_at;
      ALTER TABLE decks DROP COLUMN purged_at;
      ALTER TABLE note_tabs DROP COLUMN purged_at;
      ALTER TABLE notes DROP COLUMN study_marks;
      PRAGMA user_version = 16;
    `);

    await migrateDbIfNeeded(db);
    await recordReview(db, new Date(2026, 10, 24, 9, 0));

    expect(await listActivity(db)).toEqual([{ day: '2026-11-24', cards: 4, seconds: 120 }]);
    expect(await db.getAllAsync('SELECT table_name FROM sync_outbox')).toEqual([{ table_name: 'study_days' }]);
    expect(await db.getFirstAsync("SELECT value FROM sync_state WHERE key = 'cursor'")).toEqual({ value: '0' });
  });

  it('is empty before any study', async () => {
    expect(await listActivity(db)).toEqual([]);
  });
});
