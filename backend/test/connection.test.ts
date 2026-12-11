import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { devDatabaseProblem, explainTlsError, pgConnection } from '../src/db/connection.ts';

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
  const backend = fileURLToPath(new URL('..', import.meta.url));
  const unreachable = 'postgres://postgres:s3cret@studyme-test.invalid:5432/railway';
  function startServer(script: string): Promise<{ code: number | null; output: string }> {
    const set = { npm_lifecycle_event: script, DATABASE_URL: unreachable, DATABASE_CA_CERT: '', DEV_DATABASE_HOST: '', PORT: '0' };
    // On Windows a name in any case is the same variable, and npx has set NPM_LIFECYCLE_EVENT: leave out
    // every copy of what this sets, or the child may get the other one.
    const names = new Set(Object.keys(set).map((name) => name.toUpperCase()));
    const kept = Object.entries(process.env).filter(([name]) => !names.has(name.toUpperCase()));
    return new Promise((resolve) => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
        cwd: backend,
        env: { ...Object.fromEntries(kept), ...set },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (output += chunk));
      const stop = setTimeout(() => child.kill(), 60_000);
      child.on('exit', (code) => {
        clearTimeout(stop);
        resolve({ code, output });
      });
    });
  }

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
