import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { OpenAnkiDatabase } from '@/lib/anki-package';

/** A real exported file (see README.md here). */
export const ankiFile = (name: 'new' | 'legacy') => new Uint8Array(readFileSync(join(__dirname, `${name}.apkg`)));

/** Opens a file's database with Node's SQLite, in place of the device's. */
export const openWithNode: OpenAnkiDatabase = async (bytes) => {
  const folder = mkdtempSync(join(tmpdir(), 'anki-test-'));
  writeFileSync(join(folder, 'c.db'), bytes);
  const db = new DatabaseSync(join(folder, 'c.db'), { readOnly: true });
  return {
    async all<T>(sql: string) {
      const rows = db.prepare(sql).all();
      // Bytes come back differently on Android and the web (see readNewTypes in lib/anki-package.ts).
      if (rows.some((row) => Object.values(row).some((value) => value instanceof Uint8Array))) throw new Error('Read bytes as hex()');
      return rows as T[];
    },
    async close() {
      db.close();
      rmSync(folder, { recursive: true });
    },
  };
};
