import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

import { explainTlsError, pgConnection } from './connection.ts';
import * as schema from './schema.ts';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

/**
 * How long opening a database connection may take, waiting for a free one in the pool included, before the
 * query fails. Without a limit, a database that takes the connection but never answers keeps requests waiting
 * for as long as the network does.
 */
export const CONNECT_TIMEOUT_MS = 10_000;

/**
 * node-postgres reports a connection that drops (the database or its pooler restarting, a network blip) as an
 * 'error' event, and Node stops the whole process on an 'error' event that nothing listens to. Every connection
 * gets this listener as it opens, so a drop is only logged: a query running on it fails on its own, the pool
 * lets the dead connection go, and the next query opens a new one (test/connection.test.ts).
 */
function logDroppedConnection(error: Error): void {
  console.error(`A database connection dropped (${error.message}). The server carries on: the next query opens a new connection.`);
}

// Both drivers expose the same query builder; the app code only uses that.
export type Db = ReturnType<typeof drizzlePg<typeof schema>>;

export type Database = { db: Db; close: () => Promise<void> };

/**
 * Opens the database and brings its tables up to date.
 * - a postgres:// URL → a real Postgres server, over TLS unless it is on this machine
 *   (`caCertFile`: the certificate authority to trust, e.g. Supabase's)
 * - empty → embedded Postgres (PGlite) in ./data/pglite, for local development
 * - 'memory://' → in-memory PGlite, for tests
 * `migrate: false` leaves the tables as they are: every script uses it, so only the server changes them, and
 * a script can run on production's database before a deploy (test/scripts.test.ts).
 */
export async function openDatabase(url: string, { caCertFile, migrate = true }: { caCertFile?: string; migrate?: boolean } = {}): Promise<Database> {
  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) {
    const pool = new pg.Pool({ ...pgConnection(url, caCertFile), connectionTimeoutMillis: CONNECT_TIMEOUT_MS });
    // Waiting in the pool or in use (a transaction holds one), see logDroppedConnection.
    pool.on('connect', (client) => client.on('error', logDroppedConnection));
    // The pool passes on an idle connection's error too, which the listener above has already logged.
    pool.on('error', () => undefined);
    const db = drizzlePg(pool, { schema });
    try {
      if (migrate) await migratePg(db, { migrationsFolder });
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw explainTlsError(error);
    }
    return { db, close: () => pool.end() };
  }
  const client = new PGlite(url === 'memory://' ? undefined : url || './data/pglite');
  const db = drizzlePglite(client, { schema });
  if (migrate) await migratePglite(db, { migrationsFolder });
  return { db: db as unknown as Db, close: () => client.close() };
}
