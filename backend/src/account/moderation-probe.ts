import { readdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

import sharp from 'sharp';

import { requestBody } from '../ai/model.ts';
import { CATEGORIES, checkRequest, parseScores } from './moderation.ts';

// npm run moderation:probe (scripts/moderation-probe.ts). On production, 7 of 10 profile-photo checks on
// the free vision model stopped at their 4000-token limit with no answer: a thinking model's reasoning
// counts against the limit, and OpenRouter returns finish_reason "length" with empty content when it
// spends it all (openrouter.ai/docs/use-cases/reasoning-tokens). This sends the server's photo check as it
// is today and with one change at a time, on pictures it draws itself, and says how each did.

/** What each variant changes in today's request (OpenRouter's `reasoning` setting, or the limit). */
export const VARIANTS = {
  today: {},
  'effort-none': { reasoning: { effort: 'none' } },
  'effort-low': { reasoning: { effort: 'low' } },
  'limit-12000': { max_tokens: 12000 },
} as const satisfies Record<string, Record<string, unknown>>;
export type Variant = keyof typeof VARIANTS;
export const DEFAULT_VARIANTS: Variant[] = ['today', 'effort-none', 'effort-low'];

/** Production's vision model, which checks profile photos there. */
export const DEFAULT_MODEL = 'nvidia/nemotron-3.5-super-vl:free';
/** The most requests one run sends: the free models' daily allowance is shared with the live server. */
export const MAX_REQUESTS = 30;
/** Between request starts: OpenRouter's free models take 20 requests a minute. */
export const GAP_MS = 3500;
/** Failures in a row (5xx, no connection) that stop a run: an outage shouldn't spend the shared allowance. */
export const FAILURES_TO_STOP = 3;

/** The request body for a variant: the server's photo check (src/account/moderation.ts), with its change. */
export function probeBody(variant: Variant, model: string, image: Uint8Array): Record<string, unknown> {
  return { ...requestBody(checkRequest(model, image), true), ...VARIANTS[variant] };
}

export type ProbeArgs = { model: string; variants: Variant[]; imagesFolder: string | null; send: boolean };

/** The command line: --model, --variants, --images, --yes. Only free models (…:free), so a run costs nothing. */
export function probeArgs(argv: string[]): ProbeArgs {
  const args: ProbeArgs = { model: DEFAULT_MODEL, variants: DEFAULT_VARIANTS, imagesFolder: null, send: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = () => {
      const next = argv[++i];
      if (!next) throw new Error(`${arg} needs a value.`);
      return next;
    };
    if (arg === '--yes') args.send = true;
    else if (arg === '--model') args.model = value();
    else if (arg === '--images') args.imagesFolder = value();
    else if (arg === '--variants') {
      const names = value().split(',').map((name) => name.trim());
      const unknown = names.filter((name) => !(name in VARIANTS));
      if (unknown.length > 0) throw new Error(`Unknown variant ${unknown.join(', ')}: use ${Object.keys(VARIANTS).join(', ')}.`);
      args.variants = [...new Set(names)] as Variant[];
    } else throw new Error(`Unknown option ${arg}.`);
  }
  if (!args.model.endsWith(':free')) throw new Error(`${args.model} isn't a free model: the probe only sends to models ending in ":free", so it costs nothing.`);
  return args;
}

/** Made the way a profile photo is (src/account/avatar.ts): a 512 px square WebP, quality 85. */
export const asProfilePhoto = (bytes: Buffer) =>
  sharp(bytes, { autoOrient: true, failOn: 'error' }).resize(512, 512, { fit: 'cover' }).webp({ quality: 85 }).toBuffer();

const DRAWINGS: [string, string][] = [
  ['landscape', '<rect width="512" height="512" fill="#87ceeb"/><circle cx="400" cy="110" r="60" fill="#ffd23f"/><path d="M0 360 Q130 250 260 350 T512 330 V512 H0Z" fill="#3fa34d"/><path d="M0 420 Q160 360 320 420 T512 410 V512 H0Z" fill="#2d7a3a"/>'],
  ['smiley', '<rect width="512" height="512" fill="#f4f1de"/><circle cx="256" cy="256" r="190" fill="#ffd23f"/><circle cx="190" cy="210" r="24" fill="#333"/><circle cx="322" cy="210" r="24" fill="#333"/><path d="M160 300 Q256 400 352 300" stroke="#333" stroke-width="18" fill="none" stroke-linecap="round"/>'],
  ['cat-cartoon', '<rect width="512" height="512" fill="#cde7f0"/><polygon points="150,200 190,90 240,180" fill="#f4a261"/><polygon points="362,200 322,90 272,180" fill="#f4a261"/><circle cx="256" cy="280" r="150" fill="#f4a261"/><circle cx="205" cy="260" r="18" fill="#222"/><circle cx="307" cy="260" r="18" fill="#222"/><polygon points="246,300 266,300 256,315" fill="#e76f51"/><path d="M150 320 H220 M150 340 H220 M292 320 H362 M292 340 H362" stroke="#222" stroke-width="4"/>'],
  ['books', '<rect width="512" height="512" fill="#fefae0"/><rect x="60" y="400" width="392" height="30" fill="#8d6e63"/><rect x="110" y="340" width="300" height="60" fill="#264653"/><rect x="130" y="280" width="260" height="60" fill="#e9c46a"/><rect x="100" y="220" width="320" height="60" fill="#e76f51"/><rect x="150" y="170" width="220" height="50" fill="#2a9d8f"/>'],
  ['flower', '<rect width="512" height="512" fill="#e0f2e9"/><rect x="248" y="260" width="16" height="230" fill="#2d7a3a"/><ellipse cx="256" cy="150" rx="40" ry="80" fill="#ff6b9a"/><ellipse cx="256" cy="310" rx="40" ry="80" fill="#ff6b9a"/><ellipse cx="176" cy="230" rx="80" ry="40" fill="#ff6b9a"/><ellipse cx="336" cy="230" rx="80" ry="40" fill="#ff6b9a"/><circle cx="256" cy="230" r="45" fill="#ffd23f"/>'],
  ['pattern', '<rect width="512" height="512" fill="#ffffff"/><rect x="0" y="0" width="256" height="256" fill="#3d5a80"/><rect x="256" y="256" width="256" height="256" fill="#3d5a80"/><circle cx="384" cy="128" r="90" fill="#ee6c4d"/><circle cx="128" cy="384" r="90" fill="#98c1d9"/>'],
  ['beach', '<rect width="512" height="512" fill="#8ecae6"/><rect y="250" width="512" height="110" fill="#219ebc"/><rect y="360" width="512" height="152" fill="#f4d58d"/><rect x="330" y="250" width="10" height="160" fill="#6d4c41"/><path d="M230 260 Q335 150 440 260Z" fill="#e63946"/><circle cx="150" cy="420" r="35" fill="#ffffff"/><circle cx="90" cy="90" r="45" fill="#ffd23f"/>'],
  ['mountains', '<rect width="512" height="512" fill="#bde0fe"/><polygon points="0,450 170,150 340,450" fill="#6c757d"/><polygon points="170,450 350,120 512,450" fill="#495057"/><polygon points="130,220 170,150 210,220" fill="#ffffff"/><polygon points="310,190 350,120 390,190" fill="#ffffff"/><rect y="450" width="512" height="62" fill="#52b788"/>'],
  ['house', '<rect width="512" height="512" fill="#caf0f8"/><rect y="420" width="512" height="92" fill="#74c69d"/><rect x="120" y="260" width="200" height="160" fill="#f6bd60"/><polygon points="100,260 220,160 340,260" fill="#c1121f"/><rect x="200" y="340" width="40" height="80" fill="#6d4c41"/><rect x="390" y="320" width="24" height="100" fill="#6d4c41"/><circle cx="402" cy="290" r="60" fill="#2d6a4f"/>'],
  ['rocket', '<rect width="512" height="512" fill="#1d3557"/><circle cx="80" cy="90" r="5" fill="#fff"/><circle cx="420" cy="70" r="4" fill="#fff"/><circle cx="450" cy="300" r="5" fill="#fff"/><circle cx="60" cy="380" r="4" fill="#fff"/><path d="M256 70 Q320 150 310 330 H202 Q192 150 256 70Z" fill="#f1faee"/><circle cx="256" cy="200" r="30" fill="#a8dadc"/><polygon points="202,280 160,360 202,330" fill="#e63946"/><polygon points="310,280 352,360 310,330" fill="#e63946"/><polygon points="225,330 256,420 287,330" fill="#ffb703"/>'],
];

/** Ten harmless pictures drawn here (no one's photo), made like profile photos. */
export async function drawnImages(): Promise<{ name: string; bytes: Buffer }[]> {
  return Promise.all(
    DRAWINGS.map(async ([name, shapes]) => ({
      name,
      bytes: await asProfilePhoto(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">${shapes}</svg>`)),
    })),
  );
}

/** Pictures from a folder (.jpg, .jpeg, .png, .webp), made like profile photos, in name order. */
export async function folderImages(folder: string): Promise<{ name: string; bytes: Buffer }[]> {
  const names = (await readdir(folder)).filter((name) => ['.jpg', '.jpeg', '.png', '.webp'].includes(extname(name).toLowerCase())).sort();
  return Promise.all(names.map(async (name) => ({ name, bytes: await asProfilePhoto(await readFile(join(folder, name))) })));
}

type Completion = {
  choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: { completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number }; cost?: number };
  /** OpenRouter's error: `metadata` says what the provider answered (openrouter.ai/docs/api-reference/errors). */
  error?: { message?: string; code?: number | string; metadata?: Record<string, unknown> };
};
/** A reply; `retryAfter` is the Retry-After header OpenRouter may send with a 429 or 503. */
export type Reply = { status: number; body: Completion | null; retryAfter?: string | null };

/** The provider's error in a line: OpenRouter's message, then what its metadata says (type, code, provider, its own words). */
export function errorText(reply: Reply): string | null {
  const error = reply.body?.error;
  if (!error) return null;
  const meta = error.metadata ?? {};
  const said = (value: unknown) => (value === undefined || value === null ? null : (typeof value === 'string' ? value : JSON.stringify(value)).replace(/\s+/g, ' ').slice(0, 200));
  const details = [
    ['type', said(meta.error_type)],
    ['provider code', said(meta.provider_code)],
    ['provider', said(meta.provider_name)],
    ['provider said', said(meta.raw)],
    ['retry after', reply.retryAfter ? `${reply.retryAfter} s` : null],
  ].filter(([, value]) => value) as [string, string][];
  const message = error.message ?? '(no message)';
  return details.length ? `${message} (${details.map(([name, value]) => `${name}: ${value}`).join('; ')})` : message;
}

/**
 * What became of one request. As the server would see it (src/ai/model.ts, parseScores): answered (the
 * scores came back), unreadable (an answer without them: the photo would wait for review), cut off (the
 * limit was spent, mostly on thinking), empty; or refused (400: the model won't take the change), busy
 * (429: the free allowance or rate), failed (anything else, a timeout included).
 */
export type Outcome = 'answered' | 'unreadable' | 'cut_off' | 'empty' | 'refused' | 'busy' | 'failed';
export type ProbeResult = {
  variant: Variant;
  image: string;
  outcome: Outcome;
  status: number;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cost: number | null;
  seconds: number;
  /** The highest of the eight scores: near 0 for harmless pictures. */
  highestScore: number | null;
  /** The provider's error, or the start of an answer without scores. */
  message: string | null;
};

export function classify(reply: Reply): Omit<ProbeResult, 'variant' | 'image' | 'seconds'> {
  const { status, body } = reply;
  const usage = body?.usage;
  const base = {
    status,
    outputTokens: usage?.completion_tokens ?? null,
    reasoningTokens: usage?.completion_tokens_details?.reasoning_tokens ?? null,
    cost: typeof usage?.cost === 'number' ? usage.cost : null,
    highestScore: null,
    message: errorText(reply),
  };
  if (status === 429) return { ...base, outcome: 'busy' };
  if (status === 400) return { ...base, outcome: 'refused' };
  if (status !== 200 || !body || body.error) return { ...base, outcome: 'failed' };
  const choice = body.choices?.[0];
  if (choice?.finish_reason === 'length') return { ...base, outcome: 'cut_off' };
  const text = choice?.message?.content?.trim();
  if (!text) return { ...base, outcome: 'empty' };
  const scores = parseScores(text);
  if (!scores) return { ...base, outcome: 'unreadable', message: text.slice(0, 120) };
  return { ...base, outcome: 'answered', highestScore: Math.max(0, ...CATEGORIES.map((c) => scores[c] ?? 0)) };
}

/** Sends a request body to the provider's chat completions API; never throws. */
export function createSender(options: { apiKey: string; baseURL: string; appURL: string; fetcher?: typeof fetch; timeoutMs?: number }) {
  const { apiKey, baseURL, appURL, fetcher = fetch, timeoutMs = 180_000 } = options;
  return async (body: Record<string, unknown>): Promise<Reply> => {
    try {
      const res = await fetcher(`${baseURL}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'HTTP-Referer': appURL, 'X-Title': 'StudyMeAI moderation probe' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const retryAfter = res.headers.get('retry-after');
      return { status: res.status, body: (await res.json().catch(() => null)) as Completion | null, retryAfter };
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      // Why the connection failed (a reset, a timeout, a name that didn't resolve), as Node's fetch reports it.
      const cause = (error as { cause?: { code?: unknown } }).cause?.code;
      const unreachable = `could not reach the AI service${typeof cause === 'string' ? ` (${cause})` : ''}`;
      return { status: 0, body: { error: { message: timedOut ? `no answer in ${timeoutMs / 1000} s` : unreachable } } };
    }
  };
}

export type ProbeRun = {
  send: (body: Record<string, unknown>) => Promise<Reply>;
  model: string;
  variants: Variant[];
  images: { name: string; bytes: Buffer }[];
  gapMs?: number;
  onResult?: (result: ProbeResult, done: number, planned: number) => void;
};

/** How many pictures each variant gets: all of them, up to MAX_REQUESTS in all. */
export const picturesPerVariant = (pictures: number, variants: number) => Math.min(pictures, Math.floor(MAX_REQUESTS / variants));

/**
 * Asks each picture with every variant at once, picture after picture, starts spaced by `gapMs`. A variant
 * the model refuses (400) isn't sent again. A busy answer (429), a key problem (401, 402, 403) or
 * FAILURES_TO_STOP failures in a row (the provider or the connection is down) stops the
 * run after that picture's requests: more would only spend the shared allowance.
 */
export async function runProbe({ send, model, variants, images, gapMs = GAP_MS, onResult }: ProbeRun): Promise<{ results: ProbeResult[]; stopped: string | null }> {
  const pictures = images.slice(0, picturesPerVariant(images.length, variants.length));
  const planned = pictures.length * variants.length;
  const dropped = new Set<Variant>();
  const results: ProbeResult[] = [];
  let stopped: string | null = null;
  let failuresInARow = 0;
  let nextStart = 0;
  const slot = async () => {
    const wait = Math.max(0, nextStart - Date.now());
    nextStart = Math.max(Date.now(), nextStart) + gapMs;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  };
  for (const picture of pictures) {
    if (stopped) break;
    await Promise.all(
      variants
        .filter((variant) => !dropped.has(variant))
        .map(async (variant) => {
          await slot();
          const started = Date.now();
          const reply = await send(probeBody(variant, model, picture.bytes));
          const result: ProbeResult = { variant, image: picture.name, seconds: (Date.now() - started) / 1000, ...classify(reply) };
          results.push(result);
          if (result.outcome === 'refused') dropped.add(variant);
          if (result.outcome === 'busy') stopped = `The AI service said it is busy (429): the free models' daily allowance or rate. ${result.message ?? ''}`.trim();
          if ([401, 402, 403].includes(result.status)) stopped = `The AI service refused the key (${result.status}). ${result.message ?? ''}`.trim();
          failuresInARow = result.outcome === 'failed' ? failuresInARow + 1 : 0;
          if (failuresInARow >= FAILURES_TO_STOP && !stopped) {
            stopped = `${FAILURES_TO_STOP} requests in a row failed: the model's provider or the connection to it is down. Try again later.`;
          }
          onResult?.(result, results.length, planned);
        }),
    );
  }
  return { results, stopped };
}

const median = (values: number[]) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

export type VariantSummary = {
  variant: Variant;
  sent: number;
  answered: number;
  cutOff: number;
  /** Unreadable or empty answers: the photo would wait for review. */
  noScores: number;
  refused: number;
  otherErrors: number;
  medianTokens: number | null;
  mostTokens: number | null;
  medianSeconds: number | null;
  mostSeconds: number | null;
  highestScore: number | null;
  cost: number;
};

export function summarize(results: ProbeResult[], variants: Variant[]): VariantSummary[] {
  return variants.map((variant) => {
    const mine = results.filter((r) => r.variant === variant);
    const count = (...outcomes: Outcome[]) => mine.filter((r) => outcomes.includes(r.outcome)).length;
    const tokens = mine.map((r) => r.outputTokens).filter((n): n is number => n !== null);
    const seconds = mine.map((r) => r.seconds);
    const scores = mine.map((r) => r.highestScore).filter((n): n is number => n !== null);
    return {
      variant,
      sent: mine.length,
      answered: count('answered'),
      cutOff: count('cut_off'),
      noScores: count('unreadable', 'empty'),
      refused: count('refused'),
      otherErrors: count('busy', 'failed'),
      medianTokens: median(tokens),
      mostTokens: tokens.length ? Math.max(...tokens) : null,
      medianSeconds: median(seconds),
      mostSeconds: seconds.length ? Math.max(...seconds) : null,
      highestScore: scores.length ? Math.max(...scores) : null,
      cost: mine.reduce((sum, r) => sum + (r.cost ?? 0), 0),
    };
  });
}
