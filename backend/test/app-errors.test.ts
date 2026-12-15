import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { APP_ERRORS_PER_MINUTE, appErrorRoutes, LOGGED_STACK_LINES, MAX_REPORT_BYTES } from '../src/app-errors/routes.ts';
import { createTestServer } from './helpers.ts';

// Error reports from the app (mobile/src/services/crash-reports.ts), written to the server's log.

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer();
});
afterAll(() => server.close());

/** A crash as a phone sends it: the stack without its first line, which repeated the message. */
const crash = {
  where: 'uncaught',
  fatal: true,
  name: 'TypeError',
  message: "Cannot read property 'title' of undefined",
  stack: '    at NoteScreen (address at index.android.bundle:1:2345)\n    at renderWithHooks (address at index.android.bundle:1:6789)',
  route: '/note/[id]',
  platform: 'android',
  version: '1.0.1',
  update: '0667dbdc-4b1c-4b03-baac-00498d65b040',
  channel: 'preview',
  dev: false,
};

/** Sends a report to the test server: its answer, and the lines it logged meanwhile. */
async function send(body: unknown, headers: Record<string, string> = {}) {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const res = await server.request('/api/app-errors', {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { res, lines: log.mock.calls.map((call) => call.join(' ')) };
  } finally {
    log.mockRestore();
  }
}

describe('error reports from the app', () => {
  it('logs a crash as one line: what failed, where, and in which update', async () => {
    const { res, lines } = await send(crash);
    expect(res.status).toBe(204);
    expect(lines).toEqual([
      "App crash (not caught, android 1.0.1, update 0667dbdc-4b1c-4b03-baac-00498d65b040 on preview, at /note/[id]): TypeError: Cannot read property 'title' of undefined | at NoteScreen (address at index.android.bundle:1:2345) | at renderWithHooks (address at index.android.bundle:1:6789)",
    ]);
  });

  it('logs an error screen as an error, with only what the app knew', async () => {
    expect((await send({ where: 'screen', message: 'boom', platform: 'web' })).lines).toEqual(['App error (one screen, web): Error: boom']);
    const whole = await send({ where: 'app', name: 'RangeError', message: '', platform: 'ios', version: '1.0.1', dev: true, update: null, route: null });
    expect(whole.res.status).toBe(204);
    expect(whole.lines).toEqual(['App error (whole app, ios 1.0.1, development): RangeError']);
  });

  it('keeps a report on one line, so it cannot add lines of its own to the log', async () => {
    const { lines } = await send({
      where: 'screen',
      message: 'boom\nApp crash (not caught, android 9.9.9): forged\r\n\u2028\u0000',
      stack: 'a\r\nb\rc\u2028d\u001b[31m',
      route: '/x\n/y',
      platform: 'android',
    });
    expect(lines).toEqual(['App error (one screen, android, at /x /y): Error: boom App crash (not caught, android 9.9.9): forged | a | b | c d [31m']);
    expect(lines[0]).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
  });

  it('writes only the top of the stack, without blank lines', async () => {
    const frames = Array.from({ length: LOGGED_STACK_LINES + 5 }, (_, i) => `at frame${i} (bundle:1:${i})`);
    const { lines } = await send({ ...crash, stack: `\n${frames.join('\n\n')}\n` });
    expect(lines[0].split(' | ').slice(1)).toEqual(frames.slice(0, LOGGED_STACK_LINES));
  });

  it('logs nothing about who sent it, even from a signed-in app', async () => {
    const { cookie, user } = await server.signUp('reporter@example.com');
    const { res, lines } = await send(crash, { Cookie: cookie, 'X-Forwarded-For': '203.0.113.7', 'X-Real-IP': '203.0.113.7' });
    expect(res.status).toBe(204);
    expect(lines).toHaveLength(1);
    for (const who of ['203.0.113.7', 'reporter', user.id]) expect(lines[0]).not.toContain(who);
  });

  it('takes reports from the web app (CORS)', async () => {
    const preflight = await server.request('/api/app-errors', {
      method: 'OPTIONS',
      headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('http://localhost:8081');
    const { res } = await send({ where: 'screen', message: 'boom', platform: 'web' });
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:8081');
  });

  it('refuses what is not an error report, and logs nothing', async () => {
    const wrong = [
      'not json',
      {},
      { ...crash, where: 'elsewhere' },
      { ...crash, message: undefined },
      { ...crash, message: 'x'.repeat(1001) },
      { ...crash, platform: '' },
      { ...crash, fatal: 'yes' },
    ];
    for (const body of wrong) {
      const { res, lines } = await send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(lines).toEqual([]);
    }
  });

  it('refuses a report too big to be one', async () => {
    const { res, lines } = await send({ ...crash, stack: 'x'.repeat(MAX_REPORT_BYTES) });
    expect(res.status).toBe(413);
    expect(lines).toEqual([]);
  });

  it('takes so many reports a minute, from everyone together, and the rest are not logged', async () => {
    let time = 0;
    const lines: string[] = [];
    const app = new Hono().route('/api/app-errors', appErrorRoutes({ perMinute: 2, now: () => time, log: (line) => lines.push(line) }));
    const post = async () =>
      (await app.request('/api/app-errors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(crash) })).status;
    expect([await post(), await post(), await post()]).toEqual([204, 204, 429]);
    expect(lines).toHaveLength(2);
    time += 60_000;
    expect(await post()).toBe(204);
    expect(lines).toHaveLength(3);
  });

  it(`takes ${APP_ERRORS_PER_MINUTE} a minute unless told otherwise`, async () => {
    const lines: string[] = [];
    const app = new Hono().route('/api/app-errors', appErrorRoutes({ log: (line) => lines.push(line) }));
    const statuses: number[] = [];
    for (let i = 0; i <= APP_ERRORS_PER_MINUTE; i++) {
      const res = await app.request('/api/app-errors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(crash) });
      statuses.push(res.status);
    }
    expect(statuses.filter((status) => status === 204)).toHaveLength(APP_ERRORS_PER_MINUTE);
    expect(statuses.at(-1)).toBe(429);
    expect(lines).toHaveLength(APP_ERRORS_PER_MINUTE);
  });
});
