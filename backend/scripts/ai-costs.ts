// AI spend per user over the last N days (default 30), from the ai_requests log:
//   npm run ai:costs            → last 30 days
//   npm run ai:costs -- 7       → last 7 days
// Deleted accounts' requests are kept only as day totals (deleted_ai_spend): one line after the table.
// Uses the same DATABASE_URL as the server (.env). Only reads: only the server brings the tables up to date,
// so it can run on production's database before a deploy without changing it.
import { deletedSpendSince, spendByUser } from '../src/ai/log.ts';
import { openDatabase } from '../src/db/client.ts';
import { isNoSuchTable } from '../src/db/connection.ts';
import { readEnv } from '../src/env.ts';

const days = Number(process.argv[2] ?? 30);
if (!Number.isFinite(days) || days <= 0) {
  console.error('Usage: npm run ai:costs -- [days]');
  process.exit(1);
}

const env = readEnv();
const { db, close } = await openDatabase(env.databaseUrl, { caCertFile: env.databaseCaCert, migrate: false });
try {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await spendByUser(db, since);
  if (rows.length === 0) {
    console.log(`No AI requests in the last ${days} days.`);
  } else {
    console.table(
      rows.map((r) => ({
        user: r.email ?? r.userId,
        requests: r.requests,
        cached: r.cached,
        failed: r.failed,
        'tokens in': r.inputTokens,
        'tokens out': r.outputTokens,
        'cost ($)': r.cost.toFixed(4),
      })),
    );
    const total = rows.reduce((sum, r) => sum + r.cost, 0);
    console.log(`Total over ${days} days: $${total.toFixed(4)} (requests whose cost the provider didn't report count as $0).`);
  }
  // Before this release's tables exist (production before the deploy) there are no day totals.
  const deleted = await deletedSpendSince(db, since).catch((error: unknown) => {
    if (isNoSuchTable(error)) return 0;
    throw error;
  });
  if (deleted > 0) {
    console.log(`Accounts deleted since add $${(deleted / 1_000_000).toFixed(4)} (kept only as day totals, priced like the AI ceiling's spend).`);
  }
} finally {
  await close();
}
