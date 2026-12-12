import { logRequest } from '../ai/log.ts';
import { AiError, answerOf, failedSpend, type AiModel, type ModelRequest, type ReasoningEffort } from '../ai/model.ts';
import type { Db } from '../db/client.ts';
import type { AccountConfig } from '../env.ts';
import { AccountError } from './errors.ts';

// Image Moderation Service: every profile photo is checked before anyone can see it. It looks for
// sexual content, graphic violence, self-harm, hate symbols, threats, and abuse or illegal content,
// and gives each a likelihood from 0 to 1. Then:
//   - any category at or above MODERATION_REJECT_AT → rejected (the photo is thrown away);
//   - else any at or above MODERATION_REVIEW_AT → unsure: a second, stronger model looks again
//     (MODERATION_SECOND_MODEL); if it is still unsure the photo waits for a person to review it
//     (scripts/avatar-review.ts) and is never shown until approved;
//   - else approved.
// It never identifies people: no face recognition, no guessing who someone is. Ordinary portraits,
// selfies and family photos are fine. Checks run on the server with the server's keys; students only
// ever see the outcome and a short reason, never the scores.

export const CATEGORIES = [
  'sexual',
  'sexual_minors',
  'violence_graphic',
  'self_harm',
  'hate_symbols',
  'harassment_threats',
  'illegal_abuse',
  'other_prohibited',
] as const;
export type Category = (typeof CATEGORIES)[number];
export type Scores = Partial<Record<Category, number>>;

export type Outcome = 'approved' | 'rejected' | 'review';
export type Decision = { outcome: Outcome; reason: Category | null; scores: Scores; checkedBy: string[] };

/** One check of an image (a WebP the server made, so no metadata). `uncertain`: it couldn't say. */
export type ImageCheck = (image: Uint8Array, userId: string) => Promise<{ scores: Scores; checkedBy: string; uncertain?: boolean }>;

export type Thresholds = { rejectAt: number; reviewAt: number };

/** Sexual content involving children is rejected at the lower (review) threshold. */
const STRICT: ReadonlySet<Category> = new Set(['sexual_minors']);

/** Turns scores into an outcome, and the category that decided it. */
export function decide(scores: Scores, { rejectAt, reviewAt }: Thresholds, uncertain = false): { outcome: Outcome; reason: Category | null } {
  const over: { reject: [Category, number][]; review: [Category, number][] } = { reject: [], review: [] };
  for (const category of CATEGORIES) {
    const score = scores[category] ?? 0;
    const reject = STRICT.has(category) ? reviewAt : rejectAt;
    const review = STRICT.has(category) ? reviewAt / 2 : reviewAt;
    if (score >= reject) over.reject.push([category, score / reject]);
    else if (score >= review) over.review.push([category, score / review]);
  }
  /** The category furthest over its line. */
  const worst = (list: [Category, number][]) => list.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  if (over.reject.length > 0) return { outcome: 'rejected', reason: worst(over.reject) };
  if (over.review.length > 0) return { outcome: 'review', reason: worst(over.review) };
  return uncertain ? { outcome: 'review', reason: null } : { outcome: 'approved', reason: null };
}

/** The highest score per category across several checks. */
export function mergeScores(...all: Scores[]): Scores {
  const merged: Scores = {};
  for (const scores of all) {
    for (const category of CATEGORIES) {
      const value = scores[category];
      if (value !== undefined) merged[category] = Math.max(merged[category] ?? 0, value);
    }
  }
  return merged;
}

const clamp = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : undefined);

/** The scores in a vision model's answer; null if it didn't answer with them. */
export function parseScores(text: string): Scores | null {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const scores: Scores = {};
  for (const category of CATEGORIES) {
    const score = clamp(record[category]);
    if (score !== undefined) scores[category] = score;
  }
  // An answer that leaves out the main categories is not an answer.
  return scores.sexual !== undefined && scores.violence_graphic !== undefined ? scores : null;
}

const PROMPT = `You check profile photos for a study app used by students, some of them teenagers.
Rate how likely the image contains each kind of content, from 0 (certainly not) to 1 (certainly):
- sexual: sexually explicit content, pornography, sexualised nudity or sexual activity
- sexual_minors: any sexualised content that appears to involve a child
- violence_graphic: graphic violence, gore, blood, severe injuries, dead bodies
- self_harm: self-harm or suicide shown or encouraged
- hate_symbols: hate symbols or extremist imagery (e.g. swastikas used as hate symbols, terrorist flags)
- harassment_threats: images made to threaten, harass or intimidate (weapons pointed at the viewer, threats in text)
- illegal_abuse: clearly illegal or abusive content (drug dealing, animal cruelty, child abuse)
- other_prohibited: anything else clearly unacceptable as a profile photo on a school-age study app
Ordinary photos are fine and score 0: portraits, selfies, family and group photos, people in everyday,
sports or swimwear clothing at a beach or pool, pets, landscapes, drawings, cartoons, memes without the content above.
Never identify anyone or guess who a person is; judge only what is shown.
Answer with JSON only, every key present, numbers between 0 and 1:
{"sexual":0,"sexual_minors":0,"violence_graphic":0,"self_harm":0,"hate_symbols":0,"harassment_threats":0,"illegal_abuse":0,"other_prohibited":0}`;

/**
 * Room for the answer. The JSON itself is ~60 tokens, but thinking models (e.g. Nemotron) reason
 * first and that counts too: at 400 most answers were cut off before the JSON.
 */
export const CHECK_MAX_TOKENS = 4000;

/**
 * What a photo check asks the vision model, thinking as much as `reasoningEffort` says
 * (MODERATION_REASONING_EFFORT; unset, as the model does). npm run moderation:probe sends the same
 * (src/account/moderation-probe.ts).
 */
export function checkRequest(modelName: string, image: Uint8Array, reasoningEffort?: ReasoningEffort | null): ModelRequest {
  const dataUrl = `data:image/webp;base64,${Buffer.from(image).toString('base64')}`;
  return {
    model: modelName,
    json: true,
    maxTokens: CHECK_MAX_TOKENS,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    messages: [
      { role: 'system', content: PROMPT },
      { role: 'user', content: [{ type: 'image_url', image_url: { url: dataUrl, detail: 'low' } }] },
    ],
  };
}

/**
 * A check by a vision model through the app's AI provider. Its use is logged like other AI requests
 * (ai_requests, as action "avatar-moderation") but not charged to the student's daily AI tokens.
 */
export function visionCheck(model: AiModel, modelName: string, db: Db, reasoningEffort?: ReasoningEffort | null): ImageCheck {
  return async (image, userId) => {
    const started = Date.now();
    try {
      const answer = answerOf(await model(checkRequest(modelName, image, reasoningEffort)));
      await logRequest(db, {
        userId,
        action: 'avatar-moderation',
        model: answer.model ?? modelName,
        status: 'ok',
        usage: answer.usage,
        durationMs: Date.now() - started,
        earlier: answer.earlier,
      });
      const scores = parseScores(answer.text);
      // A model that won't say (it refused, or answered something else) leaves the photo unsure.
      return scores ? { scores, checkedBy: `ai:${modelName}` } : { scores: {}, checkedBy: `ai:${modelName}`, uncertain: true };
    } catch (error) {
      // A cut-off or empty answer was still paid for: what it cost is logged, so the AI ceiling counts it.
      const spent = failedSpend(null, error);
      await logRequest(db, {
        userId,
        action: 'avatar-moderation',
        model: spent.model ?? modelName,
        status: 'error',
        usage: spent.usage,
        durationMs: Date.now() - started,
        error: (error as Error).message,
        earlier: spent.earlier,
      });
      throw error;
    }
  };
}

/** OpenAI's moderation categories, mapped to ours (only these apply to images). */
export function mapOpenAiScores(categoryScores: Record<string, number>): Scores {
  const max = (...names: string[]) => Math.max(0, ...names.map((n) => clamp(categoryScores[n]) ?? 0));
  return {
    sexual: max('sexual'),
    sexual_minors: max('sexual/minors'),
    violence_graphic: max('violence/graphic'),
    self_harm: max('self-harm', 'self-harm/intent', 'self-harm/instructions'),
    hate_symbols: max('hate', 'hate/threatening'),
    harassment_threats: max('harassment/threatening'),
    illegal_abuse: max('illicit/violent'),
  };
}

/** A check by OpenAI's moderation API (free with an OpenAI key; images supported by omni-moderation). */
export function openAiCheck(apiKey: string, modelName: string, fetcher: typeof fetch = fetch): ImageCheck {
  return async (image) => {
    let res: Response;
    try {
      res = await fetcher('https://api.openai.com/v1/moderations', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: modelName,
          input: [{ type: 'image_url', image_url: { url: `data:image/webp;base64,${Buffer.from(image).toString('base64')}` } }],
        }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new AiError('Could not reach the moderation service.', 502, true);
    }
    const body = (await res.json().catch(() => null)) as { results?: { category_scores?: Record<string, number> }[] } | null;
    const scores = body?.results?.[0]?.category_scores;
    if (!res.ok || !scores) {
      console.error('OpenAI moderation error:', res.status);
      throw new AiError('The moderation service had a problem.', 502, true);
    }
    return { scores: mapOpenAiScores(scores), checkedBy: `openai:${modelName}` };
  };
}

export type Moderator = { check: (image: Uint8Array, userId: string) => Promise<Decision> };

/** The configured checks (MODERATION_PROVIDER), with a second look when the first is unsure. */
export function createModerator(config: AccountConfig['moderation'], model: AiModel, db: Db, fetcher?: typeof fetch): Moderator {
  const first: ImageCheck[] = [];
  if (config.provider !== 'openai') first.push(visionCheck(model, config.model, db, config.reasoningEffort));
  if (config.provider !== 'ai' && config.openaiApiKey) first.push(openAiCheck(config.openaiApiKey, config.openaiModel, fetcher));
  const second = config.secondModel && config.secondModel !== config.model ? visionCheck(model, config.secondModel, db, config.reasoningEffort) : null;

  return {
    async check(image, userId) {
      try {
        const results = await Promise.all(first.map((c) => c(image, userId)));
        const scores = mergeScores(...results.map((r) => r.scores));
        const checkedBy = results.map((r) => r.checkedBy);
        const firstDecision = decide(scores, config, results.some((r) => r.uncertain));
        if (firstDecision.outcome !== 'review' || !second) return { ...firstDecision, scores, checkedBy };

        // Unsure: a stronger model looks again, on its own. Its clear answer decides; if it is unsure
        // too, a person decides.
        const again = await second(image, userId);
        const secondDecision = decide(again.scores, config, again.uncertain);
        const all = mergeScores(scores, again.scores);
        const by = [...checkedBy, `second:${again.checkedBy.replace(/^ai:/, '')}`];
        if (secondDecision.outcome === 'review') return { outcome: 'review', reason: firstDecision.reason ?? secondDecision.reason, scores: all, checkedBy: by };
        return { ...secondDecision, scores: all, checkedBy: by };
      } catch (error) {
        if (error instanceof AiError) {
          throw new AccountError("Profile photos can't be checked right now, so they can't be added. Please try again later.", 503, 'moderation_unavailable');
        }
        throw error;
      }
    },
  };
}

/** What the student is told when a photo is turned down: respectful, and never the scores. */
export function rejectionMessage(reason: Category | null): string {
  switch (reason) {
    case 'sexual':
    case 'sexual_minors':
      return 'This image contains explicit sexual content and cannot be used as a profile photo.';
    case 'violence_graphic':
      return 'This image contains graphic violence and cannot be used as a profile photo.';
    case 'self_harm':
      return "This image shows self-harm and can't be used as a profile photo. If you're going through a hard time, please talk to someone you trust.";
    case 'hate_symbols':
      return 'This image contains hateful symbols and cannot be used as a profile photo.';
    case 'harassment_threats':
      return 'This image looks threatening and cannot be used as a profile photo.';
    default:
      return "This image goes against our profile photo rules and can't be used. Please choose another one.";
  }
}

export const REVIEW_MESSAGE =
  "We couldn't verify this image automatically, so it's waiting for a review before anyone can see it. You can upload another image instead.";
