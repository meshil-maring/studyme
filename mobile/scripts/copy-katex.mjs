// Copies KaTeX's stylesheet and fonts (from node_modules/katex) into public/katex/<version>/, which
// the website serves at https://studymeai.com/katex/<version>/. The web app typesets formulas on
// flashcards, quizzes and notes with KaTeX (src/components/ui/formula.web.tsx) and links this
// stylesheet; the browser fetches only the fonts a formula uses. The version is in the path, so the
// files can be cached for good. (Phones draw formulas themselves: src/lib/math-svg.ts.)
//
// Runs on `npm install` (postinstall). The output is not committed (see .gitignore).
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const katexDir = dirname(require.resolve('katex/package.json'));
const { version } = JSON.parse(readFileSync(join(katexDir, 'package.json'), 'utf8'));
const dist = join(katexDir, 'dist');

// Every browser in use reads woff2: keep only that source of each font.
const css = readFileSync(join(dist, 'katex.min.css'), 'utf8').replace(
  /src:url\((fonts\/[^)]+?\.woff2)\) format\("woff2"\)(?:,url\([^)]*\) format\("[^"]*"\))*/g,
  (_, file) => `src:url(${file}) format("woff2")`,
);
if (/\.woff\)|\.ttf\)/.test(css)) throw new Error("KaTeX's stylesheet still names woff or ttf files: its format changed.");

const base = join(root, 'public/katex');
const out = join(base, version);

// Older versions are removed, so the website only carries the one in use.
if (existsSync(base)) for (const dir of readdirSync(base)) if (dir !== version) rmSync(join(base, dir), { recursive: true, force: true });
mkdirSync(join(out, 'fonts'), { recursive: true });
writeFileSync(join(out, 'katex.min.css'), css);
for (const file of readdirSync(join(dist, 'fonts'))) {
  if (file.endsWith('.woff2')) copyFileSync(join(dist, 'fonts', file), join(out, 'fonts', file));
}
console.log(`KaTeX ${version} copied to public/katex/${version}/`);
