import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { Platform } from 'react-native';

import { API_URL } from '@/services/api';

// Error reports, sent to our own server (backend src/app-errors/routes.ts), which writes each to its log: an error
// that showed an error screen (components/ui/error-screen.tsx), and one nothing caught, which on a phone closes the
// app. A report holds the error's message and the top of its stack, the screen's file (/note/[id], never which
// note) and the app's version and update. No account, and nothing the student wrote unless an error's message
// quotes it.

/** What caught the error: a screen's error screen, the whole app's, or nothing. */
export type ErrorPlace = 'screen' | 'app' | 'uncaught';

/** Most reports in one run of the app. The same error is reported once. */
export const MOST_REPORTS = 20;
/** How long a crash waits for its report to go before the app closes. */
export const CRASH_WAIT_MS = 1500;
// Within the server's limits: a longer field would get the whole report refused.
const NAME_CHARS = 100;
const MESSAGE_CHARS = 1000;
const STACK_CHARS = 4000;
const ROUTE_CHARS = 200;

let route: string | undefined;
const sent = new Set<string>();
let installed = false;

/** The screen showing, by its file's segments (['note', '[id]']), for the reports (components/error-route-keeper.tsx). */
export function setErrorRoute(segments: readonly string[]): void {
  route = `/${segments.join('/')}`.slice(0, ROUTE_CHARS);
}

/** The name, message and stack of anything thrown, cut to what the server takes. */
export function describeError(error: unknown): { name: string; message: string; stack?: string } {
  const fields = (typeof error === 'object' && error !== null ? error : {}) as { name?: unknown; message?: unknown; stack?: unknown };
  const name = typeof fields.name === 'string' && fields.name ? fields.name : 'Error';
  const message = typeof fields.message === 'string' ? fields.message : String(error);
  let stack = typeof fields.stack === 'string' ? fields.stack : undefined;
  // Android, iOS and Chrome start the stack with the name and message, which the report has already.
  const head = message ? `${name}: ${message}` : name;
  if (stack === head || stack?.startsWith(`${head}\n`)) stack = stack.slice(head.length + 1);
  return { name: name.slice(0, NAME_CHARS), message: message.slice(0, MESSAGE_CHARS), stack: stack?.slice(0, STACK_CHARS) || undefined };
}

/** Sends a report of this error, once in a run of the app. Never fails: a report that can't go is dropped. */
export async function reportError(error: unknown, where: ErrorPlace, fatal = false): Promise<void> {
  try {
    const { name, message, stack } = describeError(error);
    const key = `${where} ${name}: ${message}`;
    if (sent.has(key) || sent.size >= MOST_REPORTS) return;
    sent.add(key);
    await fetch(`${API_URL}/api/app-errors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Not the account's cookie either (on the web): nothing says who sent it.
      credentials: 'omit',
      body: JSON.stringify({
        where,
        fatal,
        name,
        message,
        stack,
        route,
        platform: Platform.OS,
        version: Constants.expoConfig?.version,
        update: Updates.updateId ?? undefined,
        channel: Updates.channel || undefined,
        dev: __DEV__,
      }),
    });
  } catch {
    // Reporting an error must not cause another.
  }
}

/** Waits for `promise`, but no more than `ms`. */
function within(promise: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void promise.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Reports errors nothing caught, once installed as the app starts (app/_layout.tsx): on a phone through React
 * Native's handler for them, on the web through the page's error event.
 */
export function installCrashReporting(): void {
  if (installed) return;
  installed = true;
  if (Platform.OS === 'web') {
    if (typeof window === 'undefined') return;
    // An error in a button's handler or a timer; the page carries on. Another site's script gives no error.
    window.addEventListener('error', (event) => {
      if (event.error) void reportError(event.error, 'uncaught');
    });
    return;
  }
  const previous = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    if (!isFatal) {
      void reportError(error, 'uncaught');
      previous(error, isFatal);
      return;
    }
    // React Native's own handler closes the app, so the report goes first: CRASH_WAIT_MS at most.
    void within(reportError(error, 'uncaught', true), CRASH_WAIT_MS).then(() => previous(error, isFatal));
  });
}
