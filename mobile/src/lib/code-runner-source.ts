// The script that runs a student's code, inside a sandbox: a Web Worker on the web, a hidden web
// view on phones (components/paths/code-sandbox*.tsx). It never runs in the app's own JavaScript,
// so a mistake (or an endless loop) can't touch the student's data or freeze the app: the app
// stops the sandbox when it runs out of time.
//
// No imports here: scripts/check-code-runner.mjs loads this file in Node to try both languages.
//
// Message in:  { id, language: 'javascript' | 'python', code, inputs: string[], pyodideBase }
// Message out: { id, results: [{ got } | { error }], output } or { id, error } (e.g. Python
//              couldn't be downloaded), and { type: 'ready' } once the sandbox is listening.
// Each input is an expression (e.g. "add(2, 3)") evaluated after running the code afresh, so one
// test can't affect another. `got` is the value as JSON.

/** Python side: runs the code and each expression in a fresh namespace, printing captured. */
export const PY_HARNESS = String.raw`
import json, sys, io

def _studyme_jsonable(v):
    if isinstance(v, (set, frozenset)):
        try:
            return sorted(v)
        except TypeError:
            return list(v)
    if isinstance(v, (bytes, bytearray)):
        return v.decode("utf-8", "replace")
    if hasattr(v, "tolist"):
        return v.tolist()
    return repr(v)

def __studyme_run(code, inputs_json):
    results = []
    printed = io.StringIO()
    for expr in json.loads(inputs_json):
        scope = {"__name__": "__main__"}
        old = sys.stdout
        sys.stdout = printed
        try:
            exec(code, scope)
            value = eval(expr, scope)
            results.append({"got": json.dumps(value, default=_studyme_jsonable)})
        except BaseException as e:
            results.append({"error": type(e).__name__ + ": " + str(e)})
        finally:
            sys.stdout = old
    return json.dumps({"results": results, "output": printed.getvalue()[:4000]})
`;

const RUNNER_BODY = String.raw`
// A worker (the web sandbox's module worker) or a web view page (phones).
var isWorker = typeof window === 'undefined' && typeof postMessage === 'function';
function send(msg) {
  if (isWorker) postMessage(msg);
  else window.ReactNativeWebView.postMessage(JSON.stringify(msg));
}

var pyodideReady = null;
/** Phones' web view: Pyodide's classic script, which defines loadPyodide. */
function loadScript(url) {
  return new Promise(function (resolve, reject) {
    var s = document.createElement('script');
    s.src = url;
    s.onload = resolve;
    s.onerror = function () { reject(new Error('download')); };
    document.head.appendChild(s);
  });
}
/**
 * Pyodide's loadPyodide. In a worker it is imported as a module: Pyodide only runs in module
 * workers, and from the web sandbox's opaque origin a CORS module import (which the website
 * allows) works where importScripts is refused. In the web view, by script.
 */
function pyodideLoader(base) {
  if (isWorker) {
    return import(base + 'pyodide.mjs').then(
      function (m) { return m.loadPyodide; },
      function () { throw new Error('download'); }
    );
  }
  return loadScript(base + 'pyodide.js').then(function () { return loadPyodide; });
}
// index: where Pyodide finds its other files; the same as base except in the Node check, where
// Pyodide wants a file path but the import needs a URL.
function getPyodide(base, index) {
  if (!pyodideReady) {
    pyodideReady = pyodideLoader(base)
      .then(function (load) { return load({ indexURL: index || base }); })
      .then(function (py) { py.runPython(PY_HARNESS); return py; });
    pyodideReady.catch(function () { pyodideReady = null; });
  }
  return pyodideReady;
}

function show(v) {
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}
function toJson(v) {
  if (v === undefined) return 'null';
  if (typeof v === 'number' && !isFinite(v)) return JSON.stringify(String(v));
  if (v instanceof Set) v = Array.from(v);
  if (v instanceof Map) v = Object.fromEntries(v);
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'function') return JSON.stringify('[function]');
  try { var s = JSON.stringify(v); return s === undefined ? 'null' : s; } catch (e) { return JSON.stringify(String(v)); }
}

function runJs(req) {
  // "export" lines are allowed (students copy them from modules): they are just declarations here.
  var code = req.code.replace(/^\s*export\s+default\s+/gm, '').replace(/^\s*export\s+/gm, '');
  var output = [];
  var fakeConsole = {
    log: function () { output.push(Array.prototype.map.call(arguments, show).join(' ')); },
  };
  fakeConsole.info = fakeConsole.warn = fakeConsole.error = fakeConsole.log;
  var results = req.inputs.map(function (input) {
    try {
      var module = { exports: {} };
      var fn = new Function('console', 'module', 'exports', '"use strict";\n' + code + '\n;return (' + input + ');');
      return { got: toJson(fn(fakeConsole, module, module.exports)) };
    } catch (e) {
      return { error: (e && e.name ? e.name + ': ' : '') + (e && e.message ? e.message : String(e)) };
    }
  });
  return Promise.resolve({ results: results, output: output.join('\n').slice(0, 4000) });
}

function runPy(req) {
  return getPyodide(req.pyodideBase, req.pyodideIndex).then(function (py) {
    var run = py.globals.get('__studyme_run');
    try {
      return JSON.parse(run(req.code, JSON.stringify(req.inputs)));
    } finally {
      if (run.destroy) run.destroy();
    }
  });
}

function handle(req) {
  var run = req.language === 'python' ? runPy : runJs;
  Promise.resolve()
    .then(function () { return run(req); })
    .then(function (out) { send({ id: req.id, results: out.results, output: out.output }); })
    .catch(function (e) {
      var msg = e && e.message === 'download'
        ? 'Python could not be downloaded. Check your internet connection and try again.'
        : 'The code could not be run: ' + (e && e.message ? e.message : String(e));
      send({ id: req.id, error: msg });
    });
}

if (isWorker) self.onmessage = function (e) { handle(e.data); };
else window.__studymeRun = handle;
send({ type: 'ready' });
`;

/** The whole sandbox script. */
export const RUNNER_SOURCE = `(function () {\nvar PY_HARNESS = ${JSON.stringify(PY_HARNESS)};\n${RUNNER_BODY}\n})();`;

/** Marks messages from the web sandbox frame, so the page ignores any other postMessage. */
export const FRAME_TAG = 'studymeSandbox';

/**
 * The web sandbox: a page for an iframe with sandbox="allow-scripts" (and not allow-same-origin),
 * so it has an opaque origin: no cookies, no access to the app's storage or local database, and the
 * StudyMe server's CORS refuses it. It starts the runner in a module Worker (Pyodide needs one; an
 * endless loop is stopped by removing the frame) and passes messages between the page and the Worker.
 * Without this, code run in a Worker made by the page itself could act as the signed-in student.
 */
export function sandboxFrameHtml(): string {
  // '<' escaped so nothing in the source can close the <script> early.
  const source = JSON.stringify(RUNNER_SOURCE).replace(/</g, '\\u003c');
  return (
    '<!doctype html><html><head><meta charset="utf-8"></head><body><script>\n' +
    '(function () {\n' +
    `  var TAG = ${JSON.stringify(FRAME_TAG)};\n` +
    '  function up(data) { var m = {}; m[TAG] = true; m.data = data; parent.postMessage(m, "*"); }\n' +
    '  var worker;\n' +
    // A data: URL: from an opaque origin a blob: module worker is refused, a data: one isn't.
    `  try { worker = new Worker("data:text/javascript;charset=utf-8," + encodeURIComponent(${source}), { type: "module" }); }\n` +
    '  catch (e) { up({ type: "failed", error: String(e && e.message || e) }); return; }\n' +
    '  worker.onmessage = function (e) { up(e.data); };\n' +
    '  worker.onerror = function (e) { up({ type: "failed", error: (e.message || "The code runner stopped.") + (e.filename ? " (" + e.filename + ":" + e.lineno + ")" : "") }); };\n' +
    '  addEventListener("message", function (e) { if (e.source === parent) worker.postMessage(e.data); });\n' +
    '})();\n' +
    '</script></body></html>'
  );
}
