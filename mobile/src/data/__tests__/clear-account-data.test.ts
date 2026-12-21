import type { SQLiteDatabase } from 'expo-sqlite';

import { addCalendarReminder, listCalendarReminders } from '@/data/calendar-reminders';
import { createDeck, listDecks } from '@/data/decks';
import { clearAccountData, countPendingChanges, SYNCED_TABLES } from '@/data/sync';
import type { ReminderDraft } from '@/lib/calendar-reminders';
import { createTestDb } from '@/test-utils/test-db';

// Signing out, switching user, or finding another account's data on the device (providers/account.tsx) clears the
// account's data with clearAccountData, so the next person to use the app sees nothing of it. A synced table it
// missed stayed on the device, as the Calendar's reminders and exams once did.

type Column = { name: string; type: string; notnull: number; dflt_value: unknown; pk: number };

const count = async (db: SQLiteDatabase, table: string) =>
  (await db.getFirstAsync<{ n: number }>(`SELECT count(*) AS n FROM ${table}`))?.n ?? -1;

/**
 * One row in every synced table, parents first, made from the table's own columns, so a table added to sync later
 * gets one too. Every row's id is 'x', so the foreign keys (on, as in the app) find their parent rows.
 */
async function fillEverySyncedTable(db: SQLiteDatabase) {
  for (const table of SYNCED_TABLES) {
    const columns = await db.getAllAsync<Column>(`PRAGMA table_info(${table})`);
    const needed = columns.filter((c) => (c.notnull === 1 || c.pk > 0) && c.dflt_value === null);
    const values = needed.map((c) => (/INT|REAL|NUM/i.test(c.type) ? 1 : 'x'));
    await db.runAsync(
      `INSERT INTO ${table} (${needed.map((c) => c.name).join(', ')}) VALUES (${needed.map(() => '?').join(', ')})`,
      ...values,
    );
  }
}

const exam: ReminderDraft = {
  kind: 'exam',
  title: 'Chemistry final',
  details: 'Room 4, bring a calculator',
  day: '2027-01-10',
  minute: 9 * 60,
  endMinute: null,
  repeat: 'none',
  repeatDays: [],
  untilDay: null,
  alertMinutes: 60,
  link: null,
};

let db: SQLiteDatabase;

beforeEach(async () => {
  db = await createTestDb();
});

describe('clearAccountData', () => {
  it('empties every synced table, and what sync knew about the account', async () => {
    await fillEverySyncedTable(db);
    for (const table of SYNCED_TABLES) expect([table, await count(db, table)]).toEqual([table, 1]);
    expect(await countPendingChanges(db)).toBeGreaterThan(0);

    await clearAccountData(db);

    const left: Record<string, number> = {};
    for (const table of SYNCED_TABLES) left[table] = await count(db, table);
    expect(left).toEqual(Object.fromEntries(SYNCED_TABLES.map((table) => [table, 0])));
    expect(await countPendingChanges(db)).toBe(0);
    expect(await count(db, 'sync_state')).toBe(0);
  });

  it("takes the Calendar's reminders and exams too, not only decks and notes", async () => {
    await createDeck(db, { name: 'Chemistry' });
    await addCalendarReminder(db, exam);

    await clearAccountData(db);

    expect(await listDecks(db)).toEqual([]);
    expect(await listCalendarReminders(db)).toEqual([]);
  });

  it("keeps this device's preferences, which aren't the account's", async () => {
    await db.runAsync("INSERT INTO settings (key, value) VALUES ('theme', 'dark')");

    await clearAccountData(db);

    expect(await db.getFirstAsync<{ value: string }>("SELECT value FROM settings WHERE key = 'theme'")).toEqual({ value: 'dark' });
  });

  it('knows every table whose changes are sent to the account, so none is left behind', async () => {
    const triggers = await db.getAllAsync<{ tbl_name: string; sql: string }>(
      "SELECT tbl_name, sql FROM sqlite_master WHERE type = 'trigger'",
    );
    const sent = [...new Set(triggers.filter((t) => /INSERT INTO sync_outbox/i.test(t.sql)).map((t) => t.tbl_name))];
    expect(sent.sort()).toEqual([...SYNCED_TABLES].sort());
  });
});
