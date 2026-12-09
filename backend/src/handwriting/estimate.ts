import { requestCredits } from '../ai/credit-prices.ts';
import { PICTURE_TOKENS } from '../ai/pricing.ts';
import type { AiConfig } from '../env.ts';
import { MAX_DIAGRAMS } from './diagrams.ts';
import { wantsExtras } from './extras.ts';
import type { ImportMode, ImportOptions } from './modes.ts';
import { BATCH_PAGES } from './organize.ts';

// What an import will cost in AI credits, shown before it starts and checked against what the
// student has left. Each of its requests costs its set price (src/ai/credit-prices.ts) on the model
// it uses (reading and drawing: AI_VISION_MODEL; organising and the extras: AI_MODEL), so the range
// is how many requests it may take: dense pages are organised in more batches, and drawings are made
// only for the pages that have them.

/** The work left: pages to read and organise, and whether the extras and drawings are still to do. */
export type Work = { read: number; organize: number; extras: boolean; diagrams: boolean };

/** In AI credits. */
export type Estimate = { low: number; high: number };

export function workFor(pages: number, mode: ImportMode, options: ImportOptions): Work {
  return { read: pages, organize: mode === 'exact' ? 0 : pages, extras: wantsExtras(options, mode), diagrams: options.diagrams };
}

/** Input tokens of the requests, on the high side: a page photo and the instructions; a page's text when organising. */
const READ_INPUT = PICTURE_TOKENS + 2_000;
const ORGANIZE_INPUT = (pages: number) => 1_500 + 2_200 * pages;
const EXTRAS_INPUT = (pages: number) => 2_000 + 1_800 * pages;
const DRAW_INPUT = PICTURE_TOKENS + 3_000;

export function estimateCredits(work: Work, config: AiConfig): Estimate {
  const { visionModel: vision, model } = config;
  const price = (action: string, name: string, inputTokens: number) => requestCredits(config, action, name, inputTokens);
  const read = work.read * price('handwriting-import:read', vision, READ_INPUT);
  const organize = {
    low: Math.ceil(work.organize / BATCH_PAGES) * price('handwriting-import:organize', model, ORGANIZE_INPUT(BATCH_PAGES)),
    // Dense pages: each in a batch of its own.
    high: work.organize * price('handwriting-import:organize', model, ORGANIZE_INPUT(1)),
  };
  const extras = work.extras ? price('handwriting-import:extras', model, EXTRAS_INPUT(Math.max(work.read, work.organize, 1))) : 0;
  const draw = work.diagrams
    ? MAX_DIAGRAMS * Math.max(price('handwriting-import:draw', vision, DRAW_INPUT), price('handwriting-import:draw', model, DRAW_INPUT))
    : 0;
  return { low: read + organize.low + extras, high: read + organize.high + extras + draw };
}

/**
 * What the import's next request costs: it can't start without that much left. Reading a page, else
 * organising a batch, else the extras.
 */
export function firstCredits(work: Work, config: AiConfig): number {
  const { visionModel: vision, model } = config;
  if (work.read > 0) return requestCredits(config, 'handwriting-import:read', vision, READ_INPUT);
  if (work.organize > 0) return requestCredits(config, 'handwriting-import:organize', model, ORGANIZE_INPUT(Math.min(work.organize, BATCH_PAGES)));
  if (work.extras) return requestCredits(config, 'handwriting-import:extras', model, EXTRAS_INPUT(1));
  return 0;
}
