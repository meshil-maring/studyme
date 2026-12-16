import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sql } from 'drizzle-orm';

import type { Moderator } from '../src/account/moderation.ts';
import { createApp, createStorage } from '../src/app.ts';
import { createAuth } from '../src/auth/auth.ts';
import type { RewardKeys } from '../src/ads/verify.ts';
import type { Play } from '../src/billing/routes.ts';
import { openDatabase, type Database } from '../src/db/client.ts';
import { createCeiling, type Ceiling } from '../src/ai/ceiling.ts';
import { INPUT_BLOCK_TOKENS, type CreditPricing } from '../src/ai/credit-prices.ts';
import { createModel, type AiModel } from '../src/ai/model.ts';
import type { Email } from '../src/email.ts';
import { readEnv } from '../src/env.ts';
import type { ImageFetcher } from '../src/files/fetch-image.ts';
import type { FileStorage } from '../src/files/storage.ts';
import type { DiagramSearch } from '../src/handwriting/diagrams.ts';
import { createImportWorker } from '../src/handwriting/worker.ts';

export type TestServerOptions = {
  /** Stands in for downloading image links (upload_image's image_url / ChatGPT files, reference pictures). */
  fetchImage?: ImageFetcher;
  /** Wraps the file storage, e.g. to make it fail. */
  wrapStorage?: (storage: FileStorage) => FileStorage;
  /** Stands in for OpenRouter. */
  aiModel?: AiModel;
  /** Stands in for Wikimedia Commons when imported handwriting has drawings; none by default. */
  searchDiagrams?: DiagramSearch;
  /** Checks profile photos instead of the AI model. */
  moderator?: Moderator;
  /** What AI requests cost in AI credits; nothing by default (FREE_AI). */
  credits?: CreditPricing;
  /**
   * The AI ceiling. By default the real one, reading the month's spend afresh every time; there is
   * none unless AI_MONTHLY_BUDGET_USD is set.
   */
  ceiling?: Ceiling;
  /** Google Play billing (test/billing.test.ts); off by default. */
  play?: Play;
  /** AdMob's keys for reward callbacks (test/ads.test.ts); by default none, so every callback is refused. */
  adKeys?: RewardKeys;
  /**
   * A database the test made itself (test/upgrade.test.ts: one first brought up to date by `main`'s
   * migrations); a new in-memory one by default. Closed with the server.
   */
  database?: Database;
};

/**
 * AI requests cost no credits, so tests about other things are never refused on Free's few credits a
 * day. Tests of AI credits set prices of their own.
 */
export const FREE_AI: CreditPricing = { prices: {}, unpriced: { fast: 0, other: 0 }, blockTokens: INPUT_BLOCK_TOKENS };

let refusals = 0;
/**
 * Makes `table` refuse writes, as a database fault would (a trigger that raises): every new row, or
 * any update that changes `column`. Returns the function that puts it back.
 */
export async function refuseWrites(db: Database['db'], table: string, change: 'insert' | { column: string }) {
  const name = `refuse_${table}_${++refusals}`;
  const unless = change === 'insert' ? '' : `if new.${change.column} is not distinct from old.${change.column} then return new; end if; `;
  await db.execute(sql.raw(`create function ${name}() returns trigger language plpgsql as $$ begin ${unless}raise exception 'refused on purpose'; end $$`));
  await db.execute(sql.raw(`create trigger ${name} before ${change === 'insert' ? 'insert' : 'update'} on ${table} for each row execute function ${name}()`));
  return async () => {
    await db.execute(sql.raw(`drop trigger ${name} on ${table}`));
    await db.execute(sql.raw(`drop function ${name}()`));
  };
}

/** A price of `other` AI credits for every AI request, `fast` on the fast model. */
export const flatPricing = (other: number, fast = other): CreditPricing => ({ prices: {}, unpriced: { fast, other }, blockTokens: INPUT_BLOCK_TOKENS });

/**
 * A handwriting import's requests, priced, with AI_MODEL=smart-model and AI_VISION_MODEL=vision-model:
 * reading a page 2 AI credits, organising a batch of pages 3, the extras 4, a drawing 5.
 */
export const IMPORT_PRICING: CreditPricing = {
  prices: {
    'handwriting-import:read': { 'vision-model': 2 },
    'handwriting-import:organize': { 'smart-model': 3 },
    'handwriting-import:extras': { 'smart-model': 4 },
    'handwriting-import:draw': { 'vision-model': 5, 'smart-model': 5 },
  },
  unpriced: { fast: 1, other: 1 },
  blockTokens: INPUT_BLOCK_TOKENS,
};

/** Tests never download anything unless they say how. */
const noDownloads: ImageFetcher = async () => {
  throw new Error('No downloads in tests.');
};

export async function createTestServer(extraEnv: NodeJS.ProcessEnv = {}, options: TestServerOptions = {}) {
  const filesDir = await mkdtemp(join(tmpdir(), 'studyme-files-'));
  const read = readEnv({
    NODE_ENV: 'test',
    FILES_DIR: filesDir,
    BETTER_AUTH_URL: 'http://localhost:4000',
    CORS_ORIGINS: 'http://localhost:8081',
    // New users start on Free, so tests of plans' limits start from Free; test/trial.test.ts turns trials on.
    TRIAL_DAYS: '0',
    ...extraEnv,
  });
  const env = { ...read, ai: { ...read.ai, credits: options.credits ?? FREE_AI } };
  const database = options.database ?? (await openDatabase('memory://'));
  /** Emails the server sent (password reset links), newest last. */
  const emails: Email[] = [];
  const mailer = { send: async (email: Email) => void emails.push(email) };
  const auth = createAuth(database.db, env, mailer);
  const created = createStorage(env);
  const files = { ...created, storage: options.wrapStorage ? options.wrapStorage(created.storage) : created.storage };
  const aiModel = options.aiModel ?? createModel(env.ai, env.baseURL);
  const ceiling = options.ceiling ?? createCeiling(database.db, env.ai, { cacheMs: 0 });
  /** Reads handwriting imports; `await imports.drain()` waits until they are done. */
  const imports = createImportWorker({
    db: database.db,
    storage: files.storage,
    model: aiModel,
    env,
    search: options.searchDiagrams ?? null,
    fetchImage: options.fetchImage ?? noDownloads,
    ceiling,
  });
  const app = createApp({
    db: database.db,
    auth,
    env,
    files,
    fetchImage: options.fetchImage,
    aiModel,
    importWorker: imports,
    mailer,
    moderator: options.moderator,
    ceiling,
    play: options.play,
    adKeys: options.adKeys ?? (async () => null),
  });

  const request = (path: string, init: RequestInit = {}) =>
    app.request(`http://localhost:4000${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:8081', ...init.headers },
    });

  /** Signs up a new user and returns their session cookie. */
  async function signUp(email: string, password = 'correct-horse-battery') {
    const res = await request('/api/auth/sign-up/email', {
      method: 'POST',
      body: JSON.stringify({ email, password, name: email.split('@')[0] }),
    });
    if (res.status !== 200) throw new Error(`sign-up failed: ${res.status} ${await res.text()}`);
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    return { cookie, user: ((await res.json()) as { user: { id: string } }).user };
  }

  const close = async () => {
    imports.stop();
    await imports.drain();
    await database.close();
    await rm(filesDir, { recursive: true, force: true });
  };
  return { app, auth, env, db: database.db, storage: files.storage, disk: created.disk!, imports, ceiling, request, signUp, emails, close };
}

/**
 * Runs `node --import tsx <args>` in backend/ (a script, or the server) with these environment variables
 * set and no .env, and gives its exit code and output (stdout and stderr together). Stopped after a minute.
 */
export function runNode(args: string[], set: Record<string, string>): Promise<{ code: number | null; output: string }> {
  // On Windows a name in any case is the same variable, and npx has set NPM_LIFECYCLE_EVENT: leave out
  // every copy of what this sets, or the child may get the other one.
  const names = new Set(Object.keys(set).map((name) => name.toUpperCase()));
  const kept = Object.entries(process.env).filter(([name]) => !names.has(name.toUpperCase()));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', ...args], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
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
