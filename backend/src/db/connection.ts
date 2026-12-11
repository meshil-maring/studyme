import { readFileSync } from 'node:fs';
import type { ConnectionOptions } from 'node:tls';

export type PgConnection = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl: false | ConnectionOptions;
};

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * How to reach a Postgres server from a postgres:// URL. Shared by the server and drizzle-kit.
 *
 * Anything that isn't on this machine is reached over TLS with the certificate checked, so
 * passwords and data are never sent in the clear. Hosted databases whose certificate is signed
 * by their own authority (Supabase) need that authority's certificate: `caCertFile`.
 * `?sslmode=disable` in the URL turns TLS off (e.g. a database in a local container).
 */
export function pgConnection(url: string, caCertFile?: string): PgConnection {
  const u = new URL(url);
  const sslmode = u.searchParams.get('sslmode');
  const local = LOCAL_HOSTS.has(u.hostname);

  let ssl: PgConnection['ssl'];
  if (sslmode === 'disable' || (local && !caCertFile && sslmode === null)) {
    ssl = false;
  } else {
    ssl = { rejectUnauthorized: true, ...(caCertFile ? { ca: readFileSync(caCertFile, 'utf8') } : {}) };
  }

  return {
    host: u.hostname.replace(/^\[|\]$/g, ''),
    port: Number(u.port || 5432),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')) || 'postgres',
    ssl,
  };
}

/** Explains a failed certificate check, which on Supabase means the CA certificate is missing. */
export function explainTlsError(error: unknown): unknown {
  // Drizzle wraps the driver's error, so look through the causes.
  let code = '';
  for (let e = error as { code?: unknown; cause?: unknown } | null, depth = 0; e && depth < 5; e = e.cause as typeof e, depth++) {
    if (typeof e.code === 'string') {
      code = e.code;
      break;
    }
  }
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) {
    return new Error(
      `The database's TLS certificate could not be verified (${code}). For Supabase, download the CA ` +
        'certificate (Project Settings → Database → SSL Configuration) and set DATABASE_CA_CERT to its path.',
      { cause: error },
    );
  }
  return error;
}

/** A Postgres "no such table" error (42P01), as pg or PGlite throws it, or wrapped by Drizzle (`cause`). */
/**
 * Why `npm run dev` mustn't start on this database, or null when it may: PGlite, or a Postgres on this
 * computer. Any other database would get this server's migrations and background work (free trials,
 * reminder emails, deletions) the moment it starts. That is how production's database got this
 * release's migrations before it was deployed (docs/pilot-checklist.md B2). `allowedHost`
 * (DEV_DATABASE_HOST) lets one other database through by its host name, for developing on it on purpose.
 */
export function devDatabaseProblem(url: string, allowedHost = ''): string | null {
  if (!url.startsWith('postgres://') && !url.startsWith('postgresql://')) return null;
  const u = new URL(url);
  if (LOCAL_HOSTS.has(u.hostname)) return null;
  if (allowedHost.trim() !== '' && allowedHost.trim().toLowerCase() === u.hostname.toLowerCase()) return null;
  return [
    `npm run dev won't start on the database at ${u.hostname}:${u.port || 5432}${u.pathname}: it isn't on this computer.`,
    'Starting would bring its tables up to date and run the background work on it (free trials, reminder emails,',
    'deletions) as if this were the live server. Leave DATABASE_URL empty in .env for a database on this computer',
    '(data/pglite), or use a Postgres on localhost. To develop on another database on purpose (never production\'s),',
    'set DEV_DATABASE_HOST to its host name.',
  ].join('\n');
}

export function isNoSuchTable(error: unknown): boolean {
  for (let e = error, depth = 0; e && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    if ((e as { code?: unknown }).code === '42P01') return true;
  }
  return false;
}
