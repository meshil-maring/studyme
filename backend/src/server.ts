import { serve } from '@hono/node-server';

import { pruneAudit } from './account/audit.ts';
import { expireReviews } from './account/avatar.ts';
import { pruneTokens } from './account/tokens.ts';
import { removeOldAnswers } from './ai/log.ts';
import { createModel } from './ai/model.ts';
import { createApp, createStorage } from './app.ts';
import { createAuth } from './auth/auth.ts';
import { openDatabase } from './db/client.ts';
import { readEnv } from './env.ts';
import { fetchImage } from './files/fetch-image.ts';
import { removeExpiredUploads } from './files/uploads.ts';
import { defaultDiagramSearch } from './handwriting/diagrams.ts';
import { removeExpiredImports } from './handwriting/jobs.ts';
import { createImportWorker } from './handwriting/worker.ts';
import { pruneMcpRecords } from './mcp/audit.ts';

const env = readEnv();
const { db } = await openDatabase(env.databaseUrl, { caCertFile: env.databaseCaCert });
const auth = createAuth(db, env);
const files = createStorage(env);
const aiModel = createModel(env.ai, env.baseURL);
// Reads imported handwritten pages in the background (src/handwriting/worker.ts).
const importWorker = createImportWorker({ db, storage: files.storage, model: aiModel, env, search: defaultDiagramSearch(env), fetchImage });
const app = createApp({ db, auth, env, files, aiModel, importWorker });

// Images AI apps uploaded but never attached to a note are removed after a while.
const sweep = () =>
  removeExpiredUploads(db, files.storage)
    .then((n) => n > 0 && console.log(`Removed ${n} unattached uploads.`))
    .catch((error: unknown) => console.error('Could not remove expired uploads:', error));
// So are AI answers kept longer than AI_CACHE_HOURS.
const sweepAnswers = () =>
  removeOldAnswers(db, env.ai.cacheHours).catch((error: unknown) => console.error('Could not remove old AI answers:', error));
// And MCP audit entries older than MCP_AUDIT_DAYS, and learning path drafts never saved.
const sweepMcp = () => pruneMcpRecords(db, env.mcp.auditDays).catch((error: unknown) => console.error('Could not prune MCP records:', error));
// And handwriting imports older than HANDWRITING_KEEP_DAYS (their files go with the expired uploads).
const sweepImports = () =>
  removeExpiredImports(db)
    .then((n) => n > 0 && console.log(`Removed ${n} old handwriting imports.`))
    .catch((error: unknown) => console.error('Could not remove old handwriting imports:', error));
// And account records: used or expired email links, profile photos left unreviewed for
// MODERATION_REVIEW_DAYS (never shown), and audit entries older than ACCOUNT_AUDIT_DAYS.
const sweepAccounts = () =>
  Promise.all([
    pruneTokens(db),
    expireReviews({ db, storage: files.storage }, env.account.moderation.reviewDays).then(
      (n) => n > 0 && console.log(`Dropped ${n} profile photos left unreviewed.`),
    ),
    pruneAudit(db, env.account.auditDays),
  ]).catch((error: unknown) => console.error('Could not tidy account records:', error));
setInterval(() => {
  void sweepImports().then(sweep);
  void sweepAnswers();
  void sweepMcp();
  void sweepAccounts();
}, 60 * 60 * 1000).unref();
void sweepImports().then(sweep);
void sweepAnswers();
void sweepMcp();
void sweepAccounts();

// Handwriting imports a stopped server was reading (a restart, a deploy) are picked up again, and
// queued ones started; checked every minute.
const recoverImports = () =>
  importWorker
    .recover()
    .then((n) => n > 0 && console.log(`Picked up ${n} stopped handwriting imports again.`))
    .catch((error: unknown) => console.error('Could not pick up handwriting imports:', error));
setInterval(() => void recoverImports(), 60 * 1000).unref();
void recoverImports();

serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.log(`StudyMeAI API on http://localhost:${info.port} (sign-in with: ${['email', ...Object.keys(env.social)].join(', ')})`);
});
