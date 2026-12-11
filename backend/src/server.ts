import { serve } from '@hono/node-server';

import { pruneAudit } from './account/audit.ts';
import { expireReviews } from './account/avatar.ts';
import { pruneTokens } from './account/tokens.ts';
import { createCeiling, sendCeilingAlerts } from './ai/ceiling.ts';
import { refundStaleCharges, releaseOldKeys } from './ai/credits.ts';
import { removeOldAnswers } from './ai/log.ts';
import { createModel } from './ai/model.ts';
import { creditPriceWarnings } from './ai/price-list.ts';
import { createApp, createStorage } from './app.ts';
import { createAuth } from './auth/auth.ts';
import { openDatabase } from './db/client.ts';
import { devDatabaseProblem } from './db/connection.ts';
import { createMailer } from './email.ts';
import { configWarnings, readEnv } from './env.ts';
import { fetchImage } from './files/fetch-image.ts';
import { removeExpiredUploads } from './files/uploads.ts';
import { defaultDiagramSearch } from './handwriting/diagrams.ts';
import { removeExpiredImports } from './handwriting/jobs.ts';
import { createImportWorker } from './handwriting/worker.ts';
import { pruneMcpRecords } from './mcp/audit.ts';
import { removeOldKeys } from './mcp/quota.ts';
import { sendTrialReminders, startMissingTrials } from './plans/trial.ts';

const env = readEnv();
for (const warning of [...configWarnings(process.env, env), ...creditPriceWarnings(env.ai)]) console.warn(`Warning: ${warning}`);
// `npm run dev` only starts on a database on this computer (devDatabaseProblem). Production runs `npm start`.
if (process.env.npm_lifecycle_event === 'dev') {
  const problem = devDatabaseProblem(env.databaseUrl, process.env.DEV_DATABASE_HOST);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
}
const { db } = await openDatabase(env.databaseUrl, { caCertFile: env.databaseCaCert });
const mailer = createMailer(env);
const auth = createAuth(db, env, mailer);
const files = createStorage(env);
const aiModel = createModel(env.ai, env.baseURL);
// The AI ceiling (src/ai/ceiling.ts): what this month's AI may cost, AI_MONTHLY_BUDGET_USD.
const ceiling = createCeiling(db, env.ai);
// Reads imported handwritten pages in the background (src/handwriting/worker.ts).
const importWorker = createImportWorker({ db, storage: files.storage, model: aiModel, env, search: defaultDiagramSearch(env), fetchImage, ceiling });
const app = createApp({ db, auth, env, files, aiModel, importWorker, mailer, ceiling });

// Images AI apps uploaded but never attached to a note are removed after a while.
const sweep = () =>
  removeExpiredUploads(db, files.storage)
    .then((n) => n > 0 && console.log(`Removed ${n} unattached uploads.`))
    .catch((error: unknown) => console.error('Could not remove expired uploads:', error));
// So are AI answers kept longer than AI_CACHE_HOURS.
const sweepAnswers = () =>
  removeOldAnswers(db, env.ai.cacheHours).catch((error: unknown) => console.error('Could not remove old AI answers:', error));
// AI credits held by requests a stopped server never finished go back, and retry keys (with the
// answers kept for them) are let go after a day.
const sweepCredits = () =>
  Promise.all([
    refundStaleCharges(db).then((n) => n > 0 && console.log(`Gave back AI credits held by ${n} unfinished requests.`)),
    releaseOldKeys(db),
  ]).catch((error: unknown) => console.error('Could not tidy AI credit records:', error));
// And MCP audit entries older than MCP_AUDIT_DAYS, and learning path drafts never saved.
const sweepMcp = () =>
  Promise.all([pruneMcpRecords(db, env.mcp.auditDays), removeOldKeys(db)]).catch((error: unknown) => console.error('Could not prune MCP records:', error));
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
// Free trials (src/plans/trial.ts): everyone who never had one gets one, so users from before trials
// existed start theirs the first time this runs, and the reminders that a trial is ending go out
// when due. A reminder run can take a few minutes (the emails go out spaced apart), so runs never
// overlap. In production without RESEND_API_KEY no email can go out, so reminders wait for the key.
const canEmail = env.isDev || Boolean(env.email.resendApiKey);
let trialsRunning = false;
const sweepTrials = async () => {
  if (trialsRunning) return;
  trialsRunning = true;
  try {
    const started = await startMissingTrials(db, env.plans.trialDays);
    if (started > 0) console.log(`Started the free trial of ${started} users who never had one.`);
    if (!canEmail) return;
    const run = await sendTrialReminders(db, mailer);
    if (run.sent > 0) console.log(`Sent ${run.sent} free trial reminders.`);
    if (run.refused > 0) console.warn(`The email service refused ${run.refused} free trial reminders for good (see subscription_emails.error).`);
    if (run.error) console.error('Stopped sending free trial reminders until the next run:', run.error);
  } catch (error) {
    console.error('Could not start free trials or send their reminders:', error);
  } finally {
    trialsRunning = false;
  }
};
// Admins (ADMIN_EMAILS) are emailed once when this month's AI spend reaches 80% of the AI ceiling,
// and once at 100%. Like the trial reminders, these wait for RESEND_API_KEY in production.
const sweepCeiling = () =>
  canEmail
    ? sendCeilingAlerts(db, ceiling, { mailer, admins: env.admin.emails, adminURL: `${env.baseURL}/admin` })
        .then((level) => level !== null && console.log(`Emailed the admins: this month's AI spend reached ${level}% of the AI ceiling.`))
        .catch((error: unknown) => console.error('Could not email the admins about the AI ceiling:', error))
    : Promise.resolve();
setInterval(() => {
  void sweepImports().then(sweep);
  void sweepAnswers();
  void sweepCredits();
  void sweepMcp();
  void sweepAccounts();
  void sweepTrials();
  void sweepCeiling();
}, 60 * 60 * 1000).unref();
void sweepImports().then(sweep);
void sweepAnswers();
void sweepCredits();
void sweepMcp();
void sweepAccounts();
void sweepTrials();
void sweepCeiling();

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
