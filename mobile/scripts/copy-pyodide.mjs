// Copies Python (Pyodide, from node_modules/pyodide) into public/pyodide/<version>/, which the
// website serves at https://studymeai.com/pyodide/<version>/. The code sandbox downloads it from
// there the first time a student runs Python (src/lib/code-runner.ts pyodideBase), so it isn't in
// the app itself (about 12 MB). The version is in the path, so the files can be cached for good.
//
// Runs on `npm install` (postinstall). The output is not committed (see .gitignore).
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = dirname(require.resolve('pyodide/package.json'));
const { version } = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));

// The app asks for this version; they must agree or Python can't load.
const runner = readFileSync(join(root, 'src/lib/code-runner.ts'), 'utf8');
const wanted = /PYODIDE_VERSION = '([^']+)'/.exec(runner)?.[1];
if (wanted !== version) {
  throw new Error(`src/lib/code-runner.ts PYODIDE_VERSION is ${wanted}, but pyodide ${version} is installed. Make them match.`);
}

const FILES = ['pyodide.js', 'pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];
const base = join(root, 'public/pyodide');
const out = join(base, version);

// Older versions are removed, so the website only carries the one in use.
if (existsSync(base)) for (const dir of readdirSync(base)) if (dir !== version) rmSync(join(base, dir), { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const file of FILES) copyFileSync(join(pkgDir, file), join(out, file));
console.log(`Pyodide ${version} copied to public/pyodide/${version}/`);
