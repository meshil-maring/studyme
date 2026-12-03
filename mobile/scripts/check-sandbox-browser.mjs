// Checks the web code sandbox in a real browser (headless Chrome or Edge): the frame made by
// src/lib/code-runner-source.ts sandboxFrameHtml runs JavaScript and Python, stops an endless loop,
// and keeps code away from the student's session and storage. A small server stands in for
// studymeai.com: the page's isolation headers, a session cookie, Python under /pyodide/, and an
// "API" that answers with private data only to the page's own origin with its cookie (as the real
// server's CORS does). As a control, the same request from a Worker made by the page itself (the
// old design) must get through, which shows what the frame protects against.
//
//   npm run check:sandbox        (needs Chrome or Edge, and `npm install` for public/pyodide)
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { sandboxFrameHtml, FRAME_TAG, RUNNER_SOURCE } = await import(pathToFileURL(join(root, 'src/lib/code-runner-source.ts')).href);
const version = /PYODIDE_VERSION = '([^']+)'/.exec(readFileSync(join(root, 'src/lib/code-runner.ts'), 'utf8'))[1];
const pyodideDir = join(root, 'public/pyodide', version);
if (!existsSync(pyodideDir)) throw new Error(`No ${pyodideDir}: run npm install first.`);

const BROWSERS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const browser = process.env.BROWSER ?? BROWSERS.find((b) => existsSync(b));
if (!browser) throw new Error('No Chrome or Edge found; set BROWSER to one.');

const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.zip': 'application/zip', '.json': 'application/json' };

const page = (origin) => `<!doctype html><html><head><meta charset="utf-8"></head><body><pre id="out">running</pre><script>
const TAG = ${JSON.stringify(FRAME_TAG)};
const FRAME = ${JSON.stringify(sandboxFrameHtml()).replace(/</g, '\\u003c')};
const RUNNER = ${JSON.stringify(RUNNER_SOURCE).replace(/</g, '\\u003c')};
const BASE = ${JSON.stringify(`${origin}/pyodide/${version}/`)};
const SECRET = ${JSON.stringify(`${origin}/api/secret`)};
const results = {};
const done = () => { document.getElementById('out').textContent = JSON.stringify(results); fetch('/result', { method: 'POST', body: JSON.stringify(results) }); };

// The same steps as components/paths/code-sandbox.web.tsx.
function sandbox() {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.style.display = 'none';
  let ready, waiting = new Map(), n = 0;
  const isReady = new Promise((r) => (ready = r));
  addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow || !e.data || e.data[TAG] !== true) return;
    const msg = e.data.data;
    if (msg.type === 'ready') ready();
    else if (msg.type === 'failed') { results.failed = msg.error; done(); }
    else if (waiting.has(msg.id)) waiting.get(msg.id)(msg);
  });
  frame.srcdoc = FRAME;
  document.body.appendChild(frame);
  return {
    frame,
    run: (language, code, inputs, ms) => isReady.then(() => new Promise((resolve) => {
      const id = 'r' + ++n;
      const timer = setTimeout(() => { waiting.delete(id); resolve({ timedOut: true }); }, ms);
      waiting.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      frame.contentWindow.postMessage({ id, language, code, inputs, pyodideBase: BASE }, '*');
    })),
  };
}

const steal = '(() => { try { const x = new XMLHttpRequest(); x.open("GET", ' + JSON.stringify(SECRET) + ', false); x.withCredentials = true; x.send(); return x.status + " " + x.responseText; } catch (e) { return "blocked"; } })()';
const storage = '(() => { try { indexedDB.open("studyme"); return "opened"; } catch (e) { return "blocked " + e.name; } })()';

(async () => {
  try {
    let box = sandbox();
    let r = await box.run('javascript', 'function add(a, b) { return a + b; }', ['add(2, 3)', 'self.origin', storage, steal], 20000);
    results.js = r.results;
    if (${JSON.stringify(Boolean(process.env.DEBUG))}) {
      const probe = await box.run('javascript', '', [
        '(() => { try { importScripts(' + JSON.stringify(BASE + 'pyodide.js') + '); return typeof loadPyodide; } catch (e) { return String(e); } })()',
        '(() => { try { const x = new XMLHttpRequest(); x.open("GET", ' + JSON.stringify(BASE + 'pyodide.js') + ', false); x.send(); return x.status + " " + x.responseText.length; } catch (e) { return String(e); } })()',
      ], 20000);
      results.probe = probe.results;
    }
    r = await box.run('python', 'def add(a, b):\\n    return a + b\\n', ['add(2, 3)', 'sum(x * x for x in range(4))'], 120000);
    results.python = r.results || r;
    r = await box.run('javascript', 'while (true) {}', ['1'], 3000);
    results.loop = r.timedOut ? 'stopped' : 'not stopped';
    box.frame.remove();
    box = sandbox();
    r = await box.run('javascript', 'const x = 1;', ['x + 1'], 20000);
    results.afterLoop = r.results;

    // Control: the old design, a Worker made by the page itself, with the page's origin.
    const worker = new Worker(URL.createObjectURL(new Blob([RUNNER], { type: 'text/javascript' })));
    results.control = await new Promise((resolve) => {
      worker.onmessage = (e) => { if (e.data.id === 'c') resolve(e.data.results[0]); };
      worker.postMessage({ id: 'c', language: 'javascript', code: '', inputs: [steal], pyodideBase: BASE });
    });
  } catch (e) {
    results.error = String(e);
  }
  done();
})();
</script></body></html>`;

let finish;
const finished = new Promise((r) => (finish = r));

const server = createServer((req, res) => {
  const origin = `http://127.0.0.1:${server.address().port}`;
  const url = new URL(req.url, origin);
  if (process.env.DEBUG) console.log(req.method, req.url, 'origin:', req.headers.origin ?? '-', 'mode:', req.headers['sec-fetch-mode'] ?? '-', 'dest:', req.headers['sec-fetch-dest'] ?? '-');
  if (url.pathname === '/result' && req.method === 'POST') {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      res.writeHead(204);
      res.end();
      finish(body);
    });
    return;
  }
  if (url.pathname === '/') {
    res.writeHead(200, {
      'Content-Type': 'text/html',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Set-Cookie': 'session=private; Path=/; SameSite=Lax',
    });
    return res.end(page(origin));
  }
  if (url.pathname === '/api/secret') {
    // Like the real server: credentials only for the app's own origin.
    const allowed = req.headers.origin === origin;
    const headers = allowed ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true' } : {};
    const signedIn = (req.headers.cookie ?? '').includes('session=private');
    res.writeHead(signedIn ? 200 : 401, { ...headers, 'Content-Type': 'text/plain', 'Cross-Origin-Resource-Policy': 'same-origin' });
    return res.end(signedIn ? 'PRIVATE-DATA' : 'no session');
  }
  if (url.pathname.startsWith(`/pyodide/${version}/`)) {
    const file = normalize(join(pyodideDir, url.pathname.slice(`/pyodide/${version}/`.length)));
    if (!file.startsWith(pyodideDir) || !existsSync(file)) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    return res.end(readFileSync(file));
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const address = `http://127.0.0.1:${server.address().port}/`;

// The page sends its results back; the browser is closed once they arrive (or after 3 minutes).
const child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${join(tmpdir(), `studyme-sandbox-check-${process.pid}`)}`, address]);
const timeout = setTimeout(() => finish(null), 180_000);
const text = await finished;
clearTimeout(timeout);
child.kill();
server.close();

let results;
try {
  results = JSON.parse(text);
} catch {
  console.error('The page did not report back in time.');
  process.exit(1);
}

const got = (list, i) => (list?.[i] && 'got' in list[i] ? list[i].got : `error: ${list?.[i]?.error}`);
let failed = 0;
function check(name, ok, detail) {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     ${detail}`}`);
}
check('JavaScript runs in the sandbox', got(results.js, 0) === '5', JSON.stringify(results.js?.[0] ?? results));
check('the sandbox has an opaque origin', got(results.js, 1) === '"null"', got(results.js, 1));
check("the sandbox can't open the app's storage", /^"blocked/.test(got(results.js, 2)), got(results.js, 2));
check("the sandbox can't read the API with the student's session", !got(results.js, 3).includes('PRIVATE-DATA'), got(results.js, 3));
check('Python runs from the self-hosted Pyodide', got(results.python, 0) === '5' && got(results.python, 1) === '14', JSON.stringify(results.python));
check('an endless loop is stopped', results.loop === 'stopped', results.loop);
check('a new sandbox works after that', got(results.afterLoop, 0) === '2', JSON.stringify(results.afterLoop));
check('control: a Worker made by the page itself does reach the API (what the frame prevents)', JSON.stringify(results.control ?? '').includes('PRIVATE-DATA'), JSON.stringify(results.control));
if (results.probe) console.log('probe:', JSON.stringify(results.probe));
if (results.error || results.failed) console.log('Page error:', results.error ?? results.failed);

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
