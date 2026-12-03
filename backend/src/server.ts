import { serve } from '@hono/node-server';

import { removeOldAnswers } from './ai/log.ts';
import { createApp, createStorage } from './app.ts';
import { createAuth } from './auth/auth.ts';
import { openDatabase } from './db/client.ts';
import { readEnv } from './env.ts';
import { removeExpiredUploads } from './files/uploads.ts';
import { pruneMcpRecords } from './mcp/audit.ts';

const env = readEnv();
const { db } = await openDatabase(env.databaseUrl, { caCertFile: env.databaseCaCert });
const auth = createAuth(db, env);
const files = createStorage(env);
const app = createApp({ db, auth, env, files });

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
setInterval(() => {
  void sweep();
  void sweepAnswers();
  void sweepMcp();
}, 60 * 60 * 1000).unref();
void sweep();
void sweepAnswers();
void sweepMcp();

serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.log(`StudyMeAI API on http://localhost:${info.port} (sign-in with: ${['email', ...Object.keys(env.social)].join(', ')})`);
});
