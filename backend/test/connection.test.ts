import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CONNECT_TIMEOUT_MS, openDatabase } from '../src/db/client.ts';
import { devDatabaseProblem, explainTlsError, pgConnection } from '../src/db/connection.ts';
import { runNode } from './helpers.ts';

let dir: string;
let caFile: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'studyme-ca-'));
  caFile = join(dir, 'ca.crt');
  await writeFile(caFile, '-----BEGIN CERTIFICATE-----\ntest\n-----END CERTIFICATE-----\n');
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const supabase = 'postgresql://postgres.ref:p%40ss%2Fword@aws-1-ap-southeast-2.pooler.supabase.com:5432/postgres';

describe('pgConnection', () => {
  it('reads the parts of the URL, decoding the password', () => {
    expect(pgConnection(supabase)).toMatchObject({
      host: 'aws-1-ap-southeast-2.pooler.supabase.com',
      port: 5432,
      user: 'postgres.ref',
      password: 'p@ss/word',
      database: 'postgres',
    });
  });

  it('always uses checked TLS for a database on another machine', () => {
    expect(pgConnection(supabase).ssl).toEqual({ rejectUnauthorized: true });
    expect(pgConnection(`${supabase}?sslmode=require`).ssl).toEqual({ rejectUnauthorized: true });
  });

  it("trusts the given certificate authority (Supabase's)", () => {
    const ssl = pgConnection(supabase, caFile).ssl;
    expect(ssl).toMatchObject({ rejectUnauthorized: true, ca: expect.stringContaining('BEGIN CERTIFICATE') });
  });

  it('skips TLS for a database on this machine, or when the URL says so', () => {
    expect(pgConnection('postgres://me:pw@localhost:5432/app').ssl).toBe(false);
    expect(pgConnection('postgres://me:pw@db:5432/app?sslmode=disable').ssl).toBe(false);
  });

  it('explains a failed certificate check', () => {
    const error = Object.assign(new Error('self-signed certificate in certificate chain'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' });
    expect(String(explainTlsError(error))).toMatch(/DATABASE_CA_CERT/);
    // As Drizzle reports it: wrapped in a query error.
    expect(String(explainTlsError(new Error('Failed query', { cause: error })))).toMatch(/DATABASE_CA_CERT/);
    const other = new Error('password authentication failed');
    expect(explainTlsError(other)).toBe(other);
  });
});

describe('npm run dev on a database that is not on this computer', () => {
  const remote = 'postgres://postgres:s3cret@db-12.proxy.example.net:41234/railway';

  it('may use PGlite or a Postgres on this computer', () => {
    for (const url of ['', './data/pglite', 'memory://', 'postgres://me:pw@localhost:5432/app', 'postgresql://me:pw@127.0.0.1/app', 'postgres://me:pw@[::1]:5432/app']) {
      expect(devDatabaseProblem(url), url).toBeNull();
    }
  });

  it("refuses any other, saying where it is without the password, and what to do", () => {
    const problem = devDatabaseProblem(remote);
    expect(problem).toContain("won't start on the database at db-12.proxy.example.net:41234/railway");
    expect(problem).toContain('Leave DATABASE_URL empty');
    expect(problem).not.toContain('s3cret');
    expect(devDatabaseProblem(supabase)).toContain('aws-1-ap-southeast-2.pooler.supabase.com:5432/postgres');
  });

  it('lets one other database through when DEV_DATABASE_HOST names its host', () => {
    expect(devDatabaseProblem(remote, 'db-12.proxy.example.net')).toBeNull();
    expect(devDatabaseProblem(remote, ' DB-12.Proxy.Example.NET ')).toBeNull();
    expect(devDatabaseProblem(remote, 'db-13.proxy.example.net')).not.toBeNull();
    expect(devDatabaseProblem(remote, 'example.net')).not.toBeNull();
    expect(devDatabaseProblem(remote, ' ')).not.toBeNull();
  });

  // The server itself, as `npm run dev` and `npm start` start it (process.env.npm_lifecycle_event), on a
  // database whose host can't exist (.invalid): refused before connecting, or tried and failed.
  const unreachable = 'postgres://postgres:s3cret@studyme-test.invalid:5432/railway';
  const startServer = (script: string) =>
    runNode(['src/server.ts'], { npm_lifecycle_event: script, DATABASE_URL: unreachable, DATABASE_CA_CERT: '', DEV_DATABASE_HOST: '', PORT: '0' });

  it('npm run dev stops before connecting', async () => {
    const { code, output } = await startServer('dev');
    expect(code).toBe(1);
    expect(output).toContain("npm run dev won't start on the database at studyme-test.invalid:5432/railway");
    expect(output).not.toContain('ENOTFOUND');
    expect(output).not.toContain('s3cret');
  }, 90_000);

  it('npm start, which production runs, is never stopped by it', async () => {
    const { code, output } = await startServer('start');
    expect(code).not.toBe(0);
    expect(output).not.toContain("won't start");
    expect(output).toContain('ENOTFOUND');
  }, 90_000);
});

/**
 * Just enough of a Postgres server for node-postgres to connect and run a plain query (answered with no rows).
 * 'drop' closes each connection a moment after it answers, as a database or its pooler restarting does;
 * 'silent' takes the connection and never answers, as a database that hangs does.
 */
async function fakePostgres(mode: 'drop' | 'silent') {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    if (mode === 'silent') return;
    let started = false;
    let pending = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, Buffer.from(chunk)]);
      for (;;) {
        // The first message (the startup) has no type byte; every later one has one before its length.
        const head = started ? 1 : 0;
        if (pending.length < head + 4) return;
        const end = head + pending.readInt32BE(head);
        if (pending.length < end) return;
        const type = started ? String.fromCharCode(pending[0]) : 'startup';
        pending = pending.subarray(end);
        if (type === 'startup') {
          started = true;
          socket.write(Buffer.concat([message('R', int32(0)), message('Z', Buffer.from('I'))])); // signed in, ready
        } else if (type === 'Q') {
          socket.write(Buffer.concat([message('C', Buffer.from('SELECT 0\0')), message('Z', Buffer.from('I'))]));
          setTimeout(() => socket.destroy(), 50);
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `postgres://test:pw@127.0.0.1:${port}/test?sslmode=disable`,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function message(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.write(type, 0, 'latin1');
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

function int32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32BE(value);
  return bytes;
}

/** The error's message and those of its causes (Drizzle wraps the driver's error). */
function messages(error: unknown): string {
  const parts: string[] = [];
  for (let e: unknown = error; e instanceof Error; e = e.cause) parts.push(e.message);
  return parts.join(' / ');
}

describe('a database connection that drops', () => {
  // In a process of its own, as the server runs, so that a crash shows: Node's "Unhandled 'error' event", and exit code 1.
  const SCENARIO = `
    const { openDatabase } = await import('./src/db/client.ts');
    const { sql } = await import('drizzle-orm');
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const { db, close } = await openDatabase(process.env.FAKE_DATABASE_URL, { migrate: false });
    if (process.env.WHILE === 'idle') {
      await db.execute(sql.raw('select 1'));
      await pause(300); // it drops while it waits in the pool
    } else {
      const failed = await db
        .transaction(async (tx) => {
          await pause(300); // it drops while the transaction holds it
          await tx.execute(sql.raw('select 1'));
        })
        .then(() => false, () => true);
      console.log('transaction failed: ' + failed);
    }
    await db.execute(sql.raw('select 1'));
    console.log('still running');
    await close();
  `;
  const run = async (dropWhile: 'idle' | 'in a transaction') => {
    const database = await fakePostgres('drop');
    try {
      return await runNode(['--input-type=module', '-e', SCENARIO], { FAKE_DATABASE_URL: database.url, WHILE: dropWhile });
    } finally {
      await database.close();
    }
  };

  it('while it waits in the pool: it is logged, and the server carries on with a new one', async () => {
    const { code, output } = await run('idle');
    expect(output).not.toContain("Unhandled 'error' event");
    expect(output).toContain('A database connection dropped');
    expect(output).toContain('still running');
    expect(code).toBe(0);
  }, 60_000);

  it('while a transaction holds it: the transaction fails, and the server carries on with a new one', async () => {
    const { code, output } = await run('in a transaction');
    expect(output).not.toContain("Unhandled 'error' event");
    expect(output).toContain('A database connection dropped');
    expect(output).toContain('transaction failed: true');
    expect(output).toContain('still running');
    expect(code).toBe(0);
  }, 60_000);

  it(`gives up on a database that never answers after ${CONNECT_TIMEOUT_MS / 1000} seconds, instead of waiting as long as the network lets it`, async () => {
    const database = await fakePostgres('silent');
    const { db, close } = await openDatabase(database.url, { migrate: false });
    try {
      const started = Date.now();
      const error = await db.execute(sql.raw('select 1')).then(() => null, (e: unknown) => e);
      expect(messages(error)).toContain('connection timeout');
      expect(Date.now() - started).toBeGreaterThanOrEqual(CONNECT_TIMEOUT_MS - 100);
    } finally {
      await close();
      await database.close();
    }
  }, CONNECT_TIMEOUT_MS + 15_000);
});
