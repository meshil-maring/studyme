// Runs the code sandbox's script (src/lib/code-runner-source.ts) in Node, as a Web Worker would,
// with real JavaScript and real Python (Pyodide from node_modules), to check both work end to end.
// Jest can't load Pyodide, so this is separate:  npm run check:runner
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { RUNNER_SOURCE } = await import(pathToFileURL(join(root, 'src/lib/code-runner-source.ts')).href);

// A worker-like global: postMessage collects answers. The runner is loaded as a module file, as in
// the web sandbox's module worker, so it imports Pyodide (from node_modules, by file URL) itself.
const waiting = new Map();
globalThis.self = globalThis;
globalThis.postMessage = (msg) => {
  if (msg.id && waiting.has(msg.id)) waiting.get(msg.id)(msg);
};
const runnerFile = join(mkdtempSync(join(tmpdir(), 'studyme-runner-')), 'runner.mjs');
writeFileSync(runnerFile, RUNNER_SOURCE);
await import(pathToFileURL(runnerFile).href);
// The module is imported by URL; Node's Pyodide wants its other files by path.
const pyodideDir = dirname(require.resolve('pyodide/package.json'));
const pyodideBase = `${pathToFileURL(pyodideDir).href}/`;
const pyodideIndex = `${pyodideDir}/`;

let next = 0;
const run = (language, code, inputs) =>
  new Promise((resolve) => {
    const id = `r${++next}`;
    waiting.set(id, resolve);
    self.onmessage({ data: { id, language, code, inputs, pyodideBase, pyodideIndex } });
  });

let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     expected ${JSON.stringify(expected)}\n     got      ${JSON.stringify(actual)}`}`);
}
const gots = (r) => r.results.map((x) => ('got' in x ? x.got : `error: ${x.error.split(':')[0]}`));

let r = await run('javascript', 'export function add(a, b) { console.log("adding"); return a + b; }', ['add(2, 3)', 'add([1], [2])', 'missing(1)']);
check('JavaScript: values, export lines, printing and errors', [gots(r), r.output], [['5', '"12"', 'error: ReferenceError'], 'adding\nadding']);

r = await run('javascript', 'let n = 0; function bump() { return ++n; }', ['bump()', 'bump()']);
check('JavaScript: each test starts afresh', gots(r), ['1', '1']);

r = await run('javascript', 'const s = new Set([3, 1]); function f() { return s; } function g() {}', ['f()', 'g()']);
check('JavaScript: sets and undefined', gots(r), ['[3,1]', 'null']);

r = await run('python', 'def add(a, b):\n    print("adding")\n    return a + b\n', ['add(2, 3)', 'add([1], [2])', 'add(1, "x")']);
check('Python: values, printing and errors', [gots(r), r.output], [['5', '[1, 2]', 'error: TypeError'], 'adding\nadding\nadding\n']);

r = await run('python', 'n = 0\ndef bump():\n    global n\n    n += 1\n    return n\n', ['bump()', 'bump()']);
check('Python: each test starts afresh', gots(r), ['1', '1']);

r = await run('python', 'def f():\n    return {"b": (1, 2), "a": {3, 1}}\n', ['f()']);
check('Python: tuples and sets as JSON', gots(r), ['{"b": [1, 2], "a": [1, 3]}']);

r = await run('python', 'def f(:\n', ['f()']);
check('Python: a syntax error is reported per test', gots(r), ['error: SyntaxError']);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
