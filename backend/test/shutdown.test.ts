// Stopping the server on a deploy (src/shutdown.ts): requests in progress finish, new connections are
// refused, and the server still stops when something never finishes.
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { configWarnings, readEnv } from '../src/env.ts';
import { DEFAULT_GRACE_MS, graceMs, stopOnSignal } from '../src/shutdown.ts';

describe('graceMs', () => {
  it("leaves 3 seconds of Railway's draining time to close the database", () => {
    expect(graceMs('200')).toBe(197_000);
    expect(graceMs(' 30 ')).toBe(27_000);
    expect(graceMs('2')).toBe(1_000);
  });

  it('gives 10 seconds when the draining time is not set or not a number', () => {
    for (const value of [undefined, '', '0', '-5', 'abc']) expect(graceMs(value)).toBe(DEFAULT_GRACE_MS);
  });
});

describe('the warning about the draining time', () => {
  const warning = (source: NodeJS.ProcessEnv, isDev: boolean) =>
    configWarnings(source, { ...readEnv({ NODE_ENV: 'test' }), isDev }).filter((w) => w.includes('RAILWAY_DEPLOYMENT_DRAINING_SECONDS'));

  it('shows in production when it is not set', () => {
    expect(warning({}, false)).toEqual([expect.stringMatching(/Railway stops this server at once/)]);
    expect(warning({ RAILWAY_DEPLOYMENT_DRAINING_SECONDS: '0' }, false)).toHaveLength(1);
  });

  it('does not show once it is set, or on a computer', () => {
    expect(warning({ RAILWAY_DEPLOYMENT_DRAINING_SECONDS: '200' }, false)).toEqual([]);
    expect(warning({}, true)).toEqual([]);
  });
});

describe('stopOnSignal', () => {
  const cleanup: (() => void)[] = [];
  afterEach(() => {
    for (const done of cleanup.splice(0)) done();
  });

  /** A server whose /slow requests wait until finish() is called. */
  async function start() {
    let finish = () => {};
    const waiting = new Promise<void>((resolve) => (finish = resolve));
    const server: Server = createServer((req, res) => {
      if (req.url === '/slow') void waiting.then(() => res.end('finished'));
      else res.end('quick');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => {
      finish();
      server.closeAllConnections();
      server.close();
    });
    return { server, port: (server.address() as AddressInfo).port, finish };
  }

  function get(port: number, path: string): Promise<{ status: number; body: string } | { error: string }> {
    return new Promise((resolve) => {
      const req = request({ host: '127.0.0.1', port, path, agent: false }, (res) => {
        let body = '';
        res.on('data', (chunk: Buffer) => (body += chunk.toString()));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        res.on('error', (error) => resolve({ error: error.message }));
      });
      req.on('error', (error: NodeJS.ErrnoException) => resolve({ error: error.code ?? error.message }));
      req.end();
    });
  }

  function setUp(server: Server, grace: number, closeDatabase = vi.fn(async () => {})) {
    const steps: string[] = [];
    const exit = vi.fn((code: number) => void steps.push(`exit ${code}`));
    const logs: string[] = [];
    const log = { log: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m) };
    const importWorker = { stop: vi.fn(() => void steps.push('imports stopped')), drain: vi.fn(async () => {}) };
    const timer = setInterval(() => {}, 60_000);
    const closing = vi.fn(async () => {
      steps.push('database closed');
      await closeDatabase();
    });
    const stopper = stopOnSignal({ server, importWorker, closeDatabase: closing, timers: [timer] }, { graceMs: grace, exit, log });
    cleanup.push(() => {
      clearInterval(timer);
      stopper.dispose();
    });
    return { stopper, steps, exit, logs, importWorker, timer, closing };
  }

  it('lets a request in progress finish, refuses new connections, then closes the database and exits', async () => {
    const { server, port, finish } = await start();
    const { stopper, steps, exit, logs, timer } = setUp(server, 5_000);
    const clear = vi.spyOn(globalThis, 'clearInterval');
    cleanup.push(() => clear.mockRestore());

    const slow = get(port, '/slow');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const stopped = stopper.stop('SIGTERM');

    expect(logs[0]).toMatch(/^SIGTERM: stopping\. New connections are refused; requests in progress have 5 seconds to finish\.$/);
    expect(steps).toEqual(['imports stopped']);
    expect(clear).toHaveBeenCalledWith(timer);
    expect(await get(port, '/quick')).toEqual({ error: 'ECONNREFUSED' });

    finish();
    expect(await slow).toEqual({ status: 200, body: 'finished' });
    await stopped;
    expect(steps).toEqual(['imports stopped', 'database closed', 'exit 0']);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(logs.at(-1)).toMatch(/^Stopped in [\d.]+ seconds?\.$/);
  });

  it('cuts off what is still in progress when the time runs out, and still exits', async () => {
    const { server, port } = await start();
    const { stopper, steps, logs } = setUp(server, 300);

    const slow = get(port, '/slow');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await stopper.stop('SIGTERM');

    expect(await slow).toEqual({ error: 'ECONNRESET' });
    expect(logs).toContain('Requests still in progress after 0.3 seconds were cut off.');
    expect(steps).toEqual(['imports stopped', 'database closed', 'exit 0']);
  });

  it('exits even when the database does not close', async () => {
    const { server } = await start();
    const { stopper, steps, logs } = setUp(server, 1_000, vi.fn(() => new Promise<void>(() => {})));

    await stopper.stop('SIGTERM');

    expect(logs).toContain('The database took longer than 2 seconds to close.');
    expect(steps).toEqual(['imports stopped', 'database closed', 'exit 0']);
  });

  it('exits at once on a second signal', async () => {
    const { server, port } = await start();
    const { stopper, exit, logs } = setUp(server, 5_000);

    void get(port, '/slow');
    await new Promise((resolve) => setTimeout(resolve, 50));
    void stopper.stop('SIGINT');
    await stopper.stop('SIGINT');

    expect(exit).toHaveBeenCalledWith(1);
    expect(logs).toContain('SIGINT again: stopping at once.');
  });

  it('stops on SIGTERM and SIGINT, until disposed', async () => {
    const { server } = await start();
    const { stopper, exit, importWorker } = setUp(server, 1_000);
    const before = { term: process.listenerCount('SIGTERM'), int: process.listenerCount('SIGINT') };

    process.emit('SIGTERM');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(importWorker.stop).toHaveBeenCalledTimes(1);

    stopper.dispose();
    expect([process.listenerCount('SIGTERM'), process.listenerCount('SIGINT')]).toEqual([before.term - 1, before.int - 1]);
  });
});
