// What each AI action used and cost on each model over the last N days (default 30), from the
// ai_requests log, printed as lines to paste into two tables:
// - OUTPUT_CAPS in src/ai/output-caps.ts: output tokens, with a suggested cap for each, and how many
//   answers were cut off at their length limit;
// - CREDIT_PRICES in src/ai/credit-prices.ts: what a request really cost us, with a suggested price
//   in AI credits for each, and the requests in use that would still have no price (the placeholder);
// - then what a day's AI credits buy on each plan at those prices.
//   npm run ai:caps            → last 30 days
//   npm run ai:caps -- 7       → last 7 days
// Uses the same DATABASE_URL as the server (.env), or one set in the terminal, which wins over .env
// (docs/pilot-checklist.md, B1, for running it on production). Only reads: it doesn't bring the tables up to
// date (unlike the server and npm run ai:costs), and makes no AI requests.
import { costByAction, cutOffShare, outputTokensByAction, suggestedCap, suggestedCredits, type OutputTokens } from '../src/ai/log.ts';
import { requestCredits } from '../src/ai/credit-prices.ts';
import { unpricedRequests, whatPlansBuy } from '../src/ai/price-list.ts';
import { openDatabase } from '../src/db/client.ts';
import { plansForReport } from '../src/plans/service.ts';
import { readEnv } from '../src/env.ts';

const days = Number(process.argv[2] ?? 30);
if (!Number.isFinite(days) || days <= 0) {
  console.error('Usage: npm run ai:caps -- [days]');
  process.exit(1);
}

/** Micro-dollars as US dollars, to the millionth. */
const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(6)}`;
const requests = (n: number) => `${n} ${n === 1 ? 'request' : 'requests'}`;
const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
/** '-' where there was nothing answered to measure. */
const orDash = <T>(value: T | null, show: (v: T) => string | number = String) => (value === null ? '-' : show(value));
/** Cut off in more than 1% of requests: the 99th percentile then understates what answers need. */
const oftenCutOff = (r: OutputTokens) => cutOffShare(r) > 0.01;

const env = readEnv();
const { db, close } = await openDatabase(env.databaseUrl, { caCertFile: env.databaseCaCert, migrate: false });
try {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await outputTokensByAction(db, since);
  if (rows.length === 0) {
    console.log(`No answered or cut-off AI requests in the last ${days} days.`);
  } else {
    const configured = new Set([env.ai.model, env.ai.fastModel, env.ai.visionModel, env.ai.visionFallbackModel].filter(Boolean));
    const isConfigured = (model: string) => (configured.has(model) ? 'yes' : 'no');

    console.log(`Output tokens, last ${days} days:`);
    console.table(
      rows.map((r) => ({
        action: r.action,
        model: r.model,
        requests: r.requests,
        'p50 out': r.p50 ?? '-',
        'p99 out': r.p99 ?? '-',
        'max out': r.max ?? '-',
        'cut off': r.cutOff === 0 ? 0 : `${r.cutOff} (${percent(cutOffShare(r))})`,
        'suggested cap': r.p99 === null || oftenCutOff(r) ? '-' : suggestedCap(r.p99),
        configured: isConfigured(r.model),
      })),
    );

    const blockTokens = env.ai.credits.blockTokens;
    const block = blockTokens.toLocaleString('en-US');
    const costs = await costByAction(db, since, env.ai.prices, blockTokens);
    console.log(`\nWhat a request really cost us, last ${days} days:`);
    console.table(
      costs.map((r) => ({
        action: r.action,
        model: r.model,
        requests: r.requests,
        'cost reported': r.reported,
        mean: orDash(r.mean, usd),
        p90: orDash(r.p90, usd),
        max: orDash(r.max, usd),
        'p99 in': orDash(r.inputP99),
        [`over ${block} in`]: r.long,
        failed: usd(r.failed),
        'suggested credits': r.requests === 0 ? '-' : suggestedCredits(r),
        configured: isConfigured(r.model),
      })),
    );

    console.log(`\nCheck each line below before pasting it in:`);
    console.log('- few requests make a weak measure;');
    console.log('- a cap or a price only applies to a model named as in AI_MODEL / AI_FAST_MODEL / AI_VISION_MODEL ("configured: no"');
    console.log('  rows are logged under the name the provider gave, so map them to the configured name first);');
    console.log(`- "cut off" counts answers that stopped at their length limit: the action's own limit, or its cap when lower (a cap`);
    console.log('  can only lower it). They are logged as errors, with their tokens and cost since migration 0019, so "failed" and the');
    console.log('  suggested credits include them, and the output tokens above leave them out;');
    console.log('- requests the provider gave no cost for ("cost reported" below "requests") are priced from their tokens at AI_MODEL_PRICES.');

    const often = rows.filter(oftenCutOff);
    if (often.length > 0) {
      console.log(`\nCut off in more than 1% of requests, so left out of OUTPUT_CAPS below: a cap from their 99th percentile would`);
      console.log(`cut off more. Find out why these answers ran long; if they need the room, raise the action's own limit in code.`);
      for (const r of often) console.log(`  '${r.action}' on '${r.model}': ${r.cutOff} of ${r.requests + r.cutOff} cut off (${percent(cutOffShare(r))})`);
    }

    console.log(`\nFor OUTPUT_CAPS (src/ai/output-caps.ts):`);
    const capLines = new Map<string, string[]>();
    for (const r of rows) {
      if (r.p99 === null || oftenCutOff(r)) continue;
      const lines = capLines.get(r.action) ?? [];
      const cut = r.cutOff > 0 ? `, ${r.cutOff} cut off` : '';
      lines.push(`'${r.model}': ${suggestedCap(r.p99)} /* p99 ${r.p99}, max ${r.max}, ${requests(r.requests)}${cut} */`);
      capLines.set(r.action, lines);
    }
    for (const [action, lines] of capLines) console.log(`  '${action}': { ${lines.join(', ')} },`);

    console.log(`\nFor CREDIT_PRICES (src/ai/credit-prices.ts), at $0.0003 a credit. These cover what the requests cost us, failed ones`);
    console.log(`included, with no margin: what a credit sells for in each plan is the margin. A request costs its price once for`);
    console.log(`every started ${block} input tokens.`);
    const answered = costs.filter((r) => r.requests > 0);
    const priceLines = new Map<string, string[]>();
    for (const r of answered) {
      const lines = priceLines.get(r.action) ?? [];
      lines.push(`'${r.model}': ${suggestedCredits(r)} /* mean ${orDash(r.mean, usd)}, p90 ${orDash(r.p90, usd)}, ${requests(r.requests)}, ${r.long} long */`);
      priceLines.set(r.action, lines);
    }
    for (const [action, lines] of priceLines) console.log(`  '${action}': { ${lines.join(', ')} },`);

    const onlyFailed = costs.filter((r) => r.requests === 0);
    if (onlyFailed.length > 0) {
      console.log(`\nNo price suggested, because every request failed (cut off, or another error), so none was answered to measure:`);
      for (const r of onlyFailed) console.log(`  '${r.action}' on '${r.model}': the failed requests cost us ${usd(r.failed)}`);
    }

    // What the server would still warn about at start (price-list.ts), once the lines above are in.
    const left = unpricedRequests(env.ai, answered);
    if (left.length > 0) {
      const { fast, other } = env.ai.credits.unpriced;
      console.log(`\nStill without a price once those lines are in, so they cost the placeholder: ${fast} on the fast model, ${other} on`);
      console.log(`any other. None was answered in these ${days} days under the model's configured name. Price them like a similar`);
      console.log(`action, or wait for more data:`);
      for (const pair of left) console.log(`  ${pair}`);
    }

    // What a student on each plan could do with a day's credits, at these prices and the placeholder.
    const { plans, fromDatabase } = await plansForReport(db);
    const priced = [
      ...answered.map((r) => ({ request: `${r.action} on ${r.model}`, credits: suggestedCredits(r) })),
      ...left.map((pair) => {
        const [action, model] = pair.split(' on ');
        return { request: `${pair} (placeholder)`, credits: requestCredits(env.ai, action, model, 0) };
      }),
    ];
    console.log(`\nWhat a day's AI credits buy on each plan at the prices above: how many of one request a day, each with up to`);
    console.log(`${block} input tokens. Today's credits only (credits carried over aren't counted); 0 is not even one. Plans from`);
    console.log(fromDatabase ? 'plan_versions (the newest version of each).' : 'the launch plans (src/plans/catalog.ts): this database has no plan_versions table yet.');
    console.table(whatPlansBuy(priced, plans.map((plan) => ({ name: plan.name, dailyCredits: plan.dailyCredits }))));
  }
} finally {
  await close();
}
