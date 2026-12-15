import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { createThrottle } from '../ai/throttle.ts';

// Error reports from the app (mobile/src/services/crash-reports.ts): an error that showed an error screen, or one
// nothing caught, which on a phone closes the app. Each is written to the server's log as one line starting with
// "App crash" (the app closed) or "App error", to search for in Railway's log. No sign-in, and nothing about who
// sent it: no account and no IP address, only what failed, on which screen, and in which version of the app.

/** Most reports taken in a minute, from everyone together; past that they are refused (429) and not logged. */
export const APP_ERRORS_PER_MINUTE = 30;
/** The largest report; the app sends far less (a message and the top of the stack). */
export const MAX_REPORT_BYTES = 16 * 1024;
/** Lines of the stack written to the log: its top points to the cause. */
export const LOGGED_STACK_LINES = 10;

// Whatever the app doesn't know may be left out or null: a report isn't refused for a missing detail.
const report = z.object({
  /** What caught it: a screen's error screen, the whole app's, or nothing (then `fatal` if the app closed). */
  where: z.enum(['screen', 'app', 'uncaught']),
  fatal: z.boolean().nullish(),
  name: z.string().max(100).nullish(),
  message: z.string().max(1000),
  stack: z.string().max(8000).nullish(),
  /** The screen's file in the app, such as /note/[id] (never the note's id). */
  route: z.string().max(200).nullish(),
  platform: z.string().min(1).max(20),
  version: z.string().max(50).nullish(),
  /** The EAS update the app was running, and its channel. */
  update: z.string().max(100).nullish(),
  channel: z.string().max(50).nullish(),
  /** A development build, not one students use. */
  dev: z.boolean().nullish(),
});

export type AppErrorReport = z.infer<typeof report>;

const PLACES: Record<AppErrorReport['where'], string> = { screen: 'one screen', app: 'whole app', uncaught: 'not caught' };

/** On one line: control characters, line breaks among them, become spaces, so a report can't add lines of its own. */
const oneLine = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();

/**
 * The log line for a report, for example:
 * App crash (not caught, android 1.0.1, update 0667dbdc-… on preview, at /note/[id]): TypeError: … | at … | at …
 */
export function appErrorLine(r: AppErrorReport): string {
  const name = oneLine(r.name ?? '') || 'Error';
  const message = oneLine(r.message);
  const context = [
    PLACES[r.where],
    oneLine(`${r.platform} ${r.version ?? ''}`),
    r.dev ? 'development' : '',
    r.update ? oneLine(`update ${r.update}${r.channel ? ` on ${r.channel}` : ''}`) : '',
    r.route ? `at ${oneLine(r.route)}` : '',
  ].filter(Boolean);
  // The app sends the stack without its first line, which repeats the name and message.
  const lines = (r.stack ?? '').split(/\r\n|\r|\n/).map(oneLine).filter(Boolean).slice(0, LOGGED_STACK_LINES);
  const error = message ? `${name}: ${message}` : name;
  return [`${r.fatal ? 'App crash' : 'App error'} (${context.join(', ')}): ${error}`, ...lines].join(' | ');
}

/**
 * POST /api/app-errors: an error report from the app → 204, once it is in the log. 400 when it isn't one,
 * 413 when it is too big, 429 when over APP_ERRORS_PER_MINUTE. Tests pass their own limit, clock and log.
 */
export function appErrorRoutes({
  perMinute = APP_ERRORS_PER_MINUTE,
  now = Date.now,
  log = (line: string) => console.error(line),
}: { perMinute?: number; now?: () => number; log?: (line: string) => void } = {}) {
  const throttle = createThrottle(perMinute);
  return new Hono().post(
    '/',
    bodyLimit({ maxSize: MAX_REPORT_BYTES, onError: (c) => c.json({ error: 'The error report is too big.' }, 413) }),
    async (c) => {
      const parsed = report.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'That is not an error report.' }, 400);
      if (!throttle.take('everyone', now())) return c.json({ error: 'Too many error reports just now.' }, 429);
      log(appErrorLine(parsed.data));
      return c.body(null, 204);
    },
  );
}
