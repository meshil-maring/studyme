// Do profile-photo checks still run out of room on the free vision model with its thinking turned down?
// On production 7 of 10 were cut off: the model spent the whole 4000-token limit thinking (README "Account &
// profile"). This sends the server's photo check (src/account/moderation.ts) as it is today and with one change
// at a time (src/account/moderation-probe.ts), on ten harmless pictures it draws itself, and says how each did.
// No student's photo and no database: nothing is logged, and nobody's AI credits are used.
//   npm run moderation:probe                   → what it would send; nothing is sent
//   npm run moderation:probe -- --yes          → send it: at most 30 requests, to a free model only
// Options:
//   --model <id>          default nvidia/nemotron-3.5-super-vl:free (production's); must end in ":free"
//   --variants a,b        default today,effort-none,effort-low; also limit-12000
//   --images <folder>     your own pictures (.jpg, .png, .webp) instead of the drawn ones; never students' photos
// The key is OPENROUTER_API_KEY (or AI_API_KEY) from .env or the terminal. It is never printed.
import {
  createSender,
  drawnImages,
  FAILURES_TO_STOP,
  folderImages,
  GAP_MS,
  MAX_REQUESTS,
  picturesPerVariant,
  probeArgs,
  runProbe,
  summarize,
  VARIANTS,
} from '../src/account/moderation-probe.ts';
import { readEnv } from '../src/env.ts';

let args;
try {
  args = probeArgs(process.argv.slice(2));
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
const env = readEnv();
if (env.ai.provider !== 'openrouter') {
  console.error('The probe uses OpenRouter\'s `reasoning` setting: set AI_PROVIDER to openrouter (or leave it unset).');
  process.exit(1);
}
const images = args.imagesFolder ? await folderImages(args.imagesFolder) : await drawnImages();
if (images.length === 0) {
  console.error(`No .jpg, .png or .webp pictures in ${args.imagesFolder}.`);
  process.exit(1);
}
const perVariant = picturesPerVariant(images.length, args.variants.length);
const planned = perVariant * args.variants.length;

console.log(`Model: ${args.model} (free)`);
console.log(`Key: ${env.ai.apiKey ? 'set' : 'NOT SET (OPENROUTER_API_KEY)'}`);
console.log(`Pictures: ${images.slice(0, perVariant).map((i) => i.name).join(', ')}${args.imagesFolder ? ` (from ${args.imagesFolder})` : ' (drawn here)'}`);
console.log('Each picture is checked once with each of:');
for (const variant of args.variants) {
  const change = JSON.stringify(VARIANTS[variant]);
  console.log(`  ${variant.padEnd(12)} ${change === '{}' ? "the server's request as it is (limit 4000)" : `the same, with ${change}`}`);
}
console.log(`${planned} requests (at most ${MAX_REQUESTS}), started ${GAP_MS / 1000} s apart, each waiting up to 3 minutes for its answer.`);
console.log(`It stops after ${FAILURES_TO_STOP} failures in a row, or when the service says it is busy or refuses the key.`);
if (!args.send) {
  console.log('\nNothing was sent. To send it: npm run moderation:probe -- --yes');
  process.exit(0);
}
if (!env.ai.apiKey) {
  console.error('\nSet OPENROUTER_API_KEY (in .env or the terminal) first.');
  process.exit(1);
}

console.log('');
const send = createSender({ apiKey: env.ai.apiKey, baseURL: env.ai.baseURL, appURL: env.baseURL });
const { results, stopped } = await runProbe({
  send,
  model: args.model,
  variants: args.variants,
  images,
  onResult: (r, done, total) => {
    const tokens = r.outputTokens === null ? '' : `${r.outputTokens} tokens${r.reasoningTokens === null ? '' : ` (${r.reasoningTokens} thinking)`}`;
    const score = r.highestScore === null ? '' : `highest score ${r.highestScore.toFixed(2)}`;
    const note = r.message ? `: ${r.message}` : '';
    console.log(`[${String(done).padStart(2)}/${total}] ${r.variant.padEnd(12)} ${r.image.padEnd(12)} ${r.outcome.padEnd(10)} ${String(r.status).padEnd(4)} ${r.seconds.toFixed(1).padStart(5)} s  ${tokens}  ${score}${note}`);
  },
});
if (stopped) console.log(`\nStopped early. ${stopped}`);

const summary = summarize(results, args.variants);
console.log('');
console.table(
  summary.map((s) => ({
    variant: s.variant,
    sent: s.sent,
    answered: s.answered,
    'cut off': s.cutOff,
    'no scores': s.noScores,
    refused: s.refused,
    'other errors': s.otherErrors,
    'tokens (median)': s.medianTokens,
    'tokens (most)': s.mostTokens,
    'seconds (median)': s.medianSeconds?.toFixed(1),
    'seconds (most)': s.mostSeconds?.toFixed(1),
    'highest score': s.highestScore?.toFixed(2),
  })),
);
const cost = summary.reduce((sum, s) => sum + s.cost, 0);
console.log(`Cost reported by OpenRouter: $${cost.toFixed(6)}.`);
console.log('Harmless pictures should score near 0: a high score means the check would reject or hold an ordinary photo.');
console.log('Paste everything above, from "Model:", back into the chat.');
