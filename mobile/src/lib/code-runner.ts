// Running and marking code exercises. The code runs in a sandbox (lib/code-runner-source.ts,
// components/paths/code-sandbox*.tsx); this file decides what to run and what the results mean.
import { Platform } from 'react-native';

import type { AttemptResult, CodingTest } from './paths';
import { RUNNABLE_LANGUAGES } from './paths';

/** Must match the pyodide package in package.json (scripts/copy-pyodide.mjs checks). */
export const PYODIDE_VERSION = '314.0.8';
/** How long one run may take before the sandbox is stopped. Python's first run also downloads it. */
export const RUN_TIMEOUT_MS = { javascript: 5_000, python: 15_000, pythonFirst: 90_000 } as const;

const WEB_SITE = (process.env.EXPO_PUBLIC_WEB_URL || 'https://studymeai.com').replace(/\/+$/, '');

/** Where the sandbox downloads Python from: the website (public/pyodide, see scripts/copy-pyodide.mjs). */
export function pyodideBase(origin?: string): string {
  const site = Platform.OS === 'web' && origin ? origin : WEB_SITE;
  return `${site}/pyodide/${PYODIDE_VERSION}/`;
}

export type RunnableLanguage = (typeof RUNNABLE_LANGUAGES)[number];

/** The language name as the app runs it, if it can: "JS", "Node.js" → javascript, "Python 3" → python. */
export function runnableLanguage(language: string | null | undefined): RunnableLanguage | null {
  const l = (language ?? '').toLowerCase().trim();
  if (/^(javascript|js|node(\.?js)?|ecmascript)$/.test(l)) return 'javascript';
  if (/^(python|py|python ?3)$/.test(l)) return 'python';
  return null;
}

export type RunRequest = { language: RunnableLanguage; code: string; inputs: string[] };
export type RunOutcome =
  | { ok: true; results: ({ got: string } | { error: string })[]; output: string }
  | { ok: false; error: string; timedOut?: boolean };

/** Most characters of student code sent to the sandbox. */
export const MAX_CODE_CHARS = 50_000;

// --- comparing results --------------------------------------------------------------------------

function parse(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return a === b;
}

/**
 * Whether the value the code gave (JSON) is the expected one (JSON): numbers may differ by
 * rounding, object keys may be in any order. Expected text that isn't JSON is compared as text.
 */
export function matches(expected: string, got: string): boolean {
  const e = parse(expected);
  const g = parse(got);
  if (e.ok && g.ok) return same(e.value, g.value);
  if (!e.ok && g.ok && typeof g.value === 'string') return g.value.trim() === expected.trim();
  return expected.trim() === got.trim();
}

/**
 * Marks a run: tests passed, and what went wrong in the first few that failed. A hidden test's
 * input and expected value are never shown, so they can't be copied into the answer.
 */
export function gradeRun(tests: CodingTest[], outcome: RunOutcome): { result: AttemptResult; score: number; passed: boolean } {
  if (!outcome.ok) {
    return { result: { ran: false, testsRun: 0, testsPassed: 0, error: outcome.error }, score: 0, passed: false };
  }
  let passed = 0;
  const failures: NonNullable<AttemptResult['failures']> = [];
  tests.forEach((test, i) => {
    const r = outcome.results[i];
    const ok = r !== undefined && 'got' in r && matches(test.expected, r.got);
    if (ok) {
      passed++;
      return;
    }
    if (failures.length >= 5) return;
    const got = !r ? 'no result' : 'error' in r ? r.error : r.got;
    failures.push(
      test.visible
        ? { label: test.label || test.input, expected: test.expected, got: got.slice(0, 500) }
        : { label: `Hidden test ${i + 1}${test.label ? ` (${test.label})` : ''}`, expected: '', got: 'error' in (r ?? {}) ? got.slice(0, 500) : '' },
    );
  });
  const score = tests.length > 0 ? passed / tests.length : 0;
  return {
    result: { ran: true, testsRun: tests.length, testsPassed: passed, failures },
    score,
    passed: tests.length > 0 && passed === tests.length,
  };
}
