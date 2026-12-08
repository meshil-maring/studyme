import { tokenCost } from '../ai/usage.ts';
import type { AiConfig } from '../env.ts';
import { MAX_DIAGRAMS } from './diagrams.ts';
import { wantsExtras } from './extras.ts';
import type { ImportMode, ImportOptions } from './modes.ts';
import { BATCH_PAGES } from './organize.ts';

// What an import will cost in AI tokens, shown before it starts and checked against what the student
// has left. The real cost is what the requests use (ai.ts); this uses the same rules (tokenCost) on
// typical and heavy model token counts. Every request costs at least 1 AI token.

const cost = (inputTokens: number, outputTokens: number, config: AiConfig) => tokenCost({ inputTokens, outputTokens, cost: null }, true, config);

/** The work left: pages to read and organise, and whether the extras and drawings are still to do. */
export type Work = { read: number; organize: number; extras: boolean; diagrams: boolean };

export type Estimate = { low: number; high: number };

export function workFor(pages: number, mode: ImportMode, options: ImportOptions): Work {
  return { read: pages, organize: mode === 'exact' ? 0 : pages, extras: wantsExtras(options, mode), diagrams: options.diagrams };
}

export function estimateTokens(work: Work, config: AiConfig): Estimate {
  // A page photo is about 1,500 model tokens, the instructions about 1,500 more.
  const read = { low: cost(3_000, 700, config), high: cost(4_000, 2_200, config) };
  const batches = Math.ceil(work.organize / BATCH_PAGES);
  const organize = {
    low: batches > 0 ? batches * cost(1_500 + 900 * BATCH_PAGES, 900 * BATCH_PAGES, config) : 0,
    // Heavy: dense pages, each in a batch of its own.
    high: work.organize * cost(1_500 + 2_200, 2_400, config),
  };
  const pages = Math.max(work.read, work.organize, 1);
  const extras = work.extras ? { low: cost(1_500 + 600 * pages, 1_200, config), high: cost(2_000 + 1_800 * pages, 4_000, config) } : { low: 0, high: 0 };
  const draw = work.diagrams ? MAX_DIAGRAMS * cost(3_000, 5_000, config) : 0;
  return {
    low: work.read * read.low + organize.low + extras.low,
    high: work.read * read.high + organize.high + extras.high + draw,
  };
}
