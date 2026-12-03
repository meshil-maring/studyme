// Talks to the code sandbox (a Web Worker or a hidden web view): one run at a time, each with a
// time limit. A run that takes too long (an endless loop) is stopped by throwing the sandbox away;
// a new one starts for the next run. The platform parts only say how to start, message and stop
// a sandbox (components/paths/code-sandbox*.tsx).
import { MAX_CODE_CHARS, RUN_TIMEOUT_MS, type RunOutcome, type RunRequest } from './code-runner';

export type SandboxTransport = {
  /** Starts the sandbox; it calls `onMessage` with each message it sends back. */
  start(onMessage: (msg: unknown) => void): void;
  send(msg: Record<string, unknown>): void;
  stop(): void;
};

type Reply = { id?: string; type?: string; results?: unknown; output?: unknown; error?: unknown };

export class SandboxClient {
  private transport: SandboxTransport | null = null;
  private ready: Promise<void> | null = null;
  private markReady: (() => void) | null = null;
  private waiting = new Map<string, (reply: Reply) => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private next = 0;
  private pythonLoaded = false;

  constructor(
    private readonly makeTransport: () => SandboxTransport,
    private readonly pyodideBase: string,
    private readonly timers: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } = { setTimeout, clearTimeout },
  ) {}

  /** Runs code against the inputs, after any run already going. */
  run(request: RunRequest): Promise<RunOutcome> {
    const result = this.queue.then(() => this.runNow(request));
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Throws the sandbox away (e.g. when the screen closes). The next run starts a new one. */
  stop(): void {
    this.transport?.stop();
    this.transport = null;
    this.ready = null;
    this.pythonLoaded = false;
    for (const resolve of this.waiting.values()) resolve({ error: 'stopped' });
    this.waiting.clear();
  }

  private start(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve) => {
      this.markReady = resolve;
    });
    const transport = this.makeTransport();
    this.transport = transport;
    transport.start((raw) => {
      if (this.transport !== transport) return; // a message from a sandbox already thrown away
      const msg = (typeof raw === 'string' ? safeParse(raw) : raw) as Reply | null;
      if (!msg) return;
      if (msg.type === 'ready') this.markReady?.();
      else if (msg.type === 'failed') {
        // The sandbox couldn't start (e.g. the browser refused it): say so now, not at the time limit.
        const error = typeof msg.error === 'string' && msg.error ? msg.error : 'unknown';
        for (const resolve of this.waiting.values()) resolve({ error: `The code runner could not start (${error}). Please try again.` });
        this.waiting.clear();
        this.stop();
      }
      else if (typeof msg.id === 'string') this.waiting.get(msg.id)?.(msg);
    });
    return this.ready;
  }

  private async runNow(request: RunRequest): Promise<RunOutcome> {
    if (request.code.length > MAX_CODE_CHARS) return { ok: false, error: 'That code is too long to run here.' };
    const limit =
      request.language === 'python' ? (this.pythonLoaded ? RUN_TIMEOUT_MS.python : RUN_TIMEOUT_MS.pythonFirst) : RUN_TIMEOUT_MS.javascript;
    const id = `run${++this.next}`;
    return new Promise<RunOutcome>((resolve) => {
      const timer = this.timers.setTimeout(() => {
        this.waiting.delete(id);
        this.stop();
        resolve({
          ok: false,
          timedOut: true,
          error: `Your code took longer than ${Math.round(limit / 1000)} seconds, so it was stopped. Check for a loop that never ends.`,
        });
      }, limit);
      this.waiting.set(id, (reply) => {
        this.timers.clearTimeout(timer);
        this.waiting.delete(id);
        if (typeof reply.error === 'string') {
          resolve({ ok: false, error: reply.error === 'stopped' ? 'The run was stopped.' : reply.error });
          return;
        }
        if (request.language === 'python') this.pythonLoaded = true;
        resolve({
          ok: true,
          results: Array.isArray(reply.results) ? (reply.results as ({ got: string } | { error: string })[]) : [],
          output: typeof reply.output === 'string' ? reply.output : '',
        });
      });
      this.start().then(() => {
        if (this.waiting.has(id)) {
          this.transport?.send({ id, language: request.language, code: request.code, inputs: request.inputs, pyodideBase: this.pyodideBase });
        }
      });
    });
  }
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
