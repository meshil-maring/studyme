// AI spend per user over the last N days (default 30), from the ai_requests log:
//   npm run ai:costs            → last 30 days
//   npm run ai:costs -- 7       → last 7 days
// Uses the same DATABASE_URL as the server (.env).
import { spendByUser } from '../src/ai/log.ts';
import { openDatabase } from '../src/db/client.ts';
import { readEnv } from '../src/env.ts';

const days = Number(process.argv[2] ?? 30);
if (!Number.isFinite(days) || days <= 0) {
  console.error('Usage: npm run ai:costs -- [days]');
  process.exit(1);
}

const env = readEnv();
const { db, close } = await openDatabase(env.databaseUrl, { caCertFile: env.databaseCaCert });
try {
  const rows = await spendByUser(db, new Date(Date.now() - days * 86_400_000));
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
} finally {
  await close();
}
