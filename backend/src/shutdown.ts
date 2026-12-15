// Stopping the server without cutting off what it is doing (src/server.ts). On a deploy Railway starts
// the new server, sends its traffic there, and then sends this one SIGTERM; after its draining time,
// RAILWAY_DEPLOYMENT_DRAINING_SECONDS (0 unless set), it kills it. In that time the server takes no new
// connections, lets the requests in progress finish (an AI answer can take up to 3 minutes), closes
// the database and exits. Handwriting imports being read stop at once: the next server picks them up
// again (src/handwriting/worker.ts, recover), and pages already read are not read again.
import type { Server } from 'node:http';

import type { ImportWorker } from './handwriting/worker.ts';

/** How long requests in progress get without RAILWAY_DEPLOYMENT_DRAINING_SECONDS (Ctrl-C on a computer). */
export const DEFAULT_GRACE_MS = 10_000;
/** Kept back from Railway's draining time, to close the database and exit before Railway kills the server. */
const MARGIN_MS = 3_000;
const MIN_GRACE_MS = 1_000;
/** The longest closing the database may take. */
const CLOSE_DATABASE_MS = 2_000;

/** How long requests in progress may take to finish, from RAILWAY_DEPLOYMENT_DRAINING_SECONDS. */
export function graceMs(drainingSeconds: string | undefined): number {
  const seconds = Number(drainingSeconds?.trim() || NaN);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_GRACE_MS;
  return Math.max(MIN_GRACE_MS, seconds * 1000 - MARGIN_MS);
}

export type Running = {
  server: Pick<Server, 'close' | 'closeAllConnections'>;
  importWorker: Pick<ImportWorker, 'stop' | 'drain'>;
  closeDatabase: () => Promise<void>;
  /** The repeating jobs (sweeps), stopped first. */
  timers: NodeJS.Timeout[];
};

type Options = {
  graceMs: number;
  exit?: (code: number) => void;
  log?: Pick<Console, 'log' | 'warn' | 'error'>;
};

/**
 * Stops the server on SIGTERM (a deploy, Railway) or SIGINT (Ctrl-C); a second signal exits at once.
 * Returns stop, which does the same, and dispose, which removes the signal handlers (for tests).
 */
export function stopOnSignal(running: Running, { graceMs, exit = (code) => process.exit(code), log = console }: Options) {
  let stopping = false;

  async function stop(signal: string): Promise<void> {
    if (stopping) {
      log.warn(`${signal} again: stopping at once.`);
      exit(1);
      return;
    }
    stopping = true;
    const started = Date.now();
    log.log(`${signal}: stopping. New connections are refused; requests in progress have ${seconds(graceMs)} to finish.`);
    for (const timer of running.timers) clearInterval(timer);
    running.importWorker.stop();
    const closed = new Promise<void>((resolve) => running.server.close(() => resolve()));
    if (!(await within(Promise.all([closed, running.importWorker.drain()]), graceMs))) {
      log.warn(`Requests still in progress after ${seconds(graceMs)} were cut off.`);
      running.server.closeAllConnections();
    }
    const database = running.closeDatabase().catch((error: unknown) => log.error('Could not close the database:', error));
    if (!(await within(database, CLOSE_DATABASE_MS))) log.warn(`The database took longer than ${seconds(CLOSE_DATABASE_MS)} to close.`);
    log.log(`Stopped in ${seconds(Date.now() - started)}.`);
    exit(0);
  }

  const onSignal = (signal: NodeJS.Signals) => void stop(signal);
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  return {
    stop,
    dispose() {
      process.off('SIGTERM', onSignal);
      process.off('SIGINT', onSignal);
    },
  };
}

/** True if the promise settles within ms, false if the time runs out first. */
async function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true, () => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function seconds(ms: number): string {
  const s = Math.round(ms / 100) / 10;
  return `${s} second${s === 1 ? '' : 's'}`;
}
