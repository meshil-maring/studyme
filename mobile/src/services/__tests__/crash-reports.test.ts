import { Platform } from 'react-native';

import { API_URL } from '@/services/api';

// The app's version and update, as a phone running an EAS update has them.
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.0.1' } } }));
jest.mock('expo-updates', () => ({ __esModule: true, updateId: '0667dbdc-4b1c-4b03-baac-00498d65b040', channel: 'preview' }));

type Reports = typeof import('@/services/crash-reports');
type Handler = (error: unknown, isFatal?: boolean) => void;

/**
 * A new copy of the module, as in a new run of the app. React Native's Platform is not copied: the module reads it
 * through a getter after the copy is made, so it gets the test's own (switched by `on`).
 */
function fresh() {
  let reports!: Reports;
  let updates!: { updateId: string | null; channel: string };
  jest.isolateModules(() => {
    reports = jest.requireActual<Reports>('@/services/crash-reports');
    updates = jest.requireMock('expo-updates');
  });
  return { reports, updates };
}

const phone = Platform.OS;
const on = (os: typeof Platform.OS) => Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });

const realFetch = global.fetch;
let sent: { url: string; init: RequestInit }[] = [];
/** Takes each report and answers with `answer` (by default 204). */
function serve(answer: () => Promise<unknown> = async () => ({ ok: true, status: 204 })) {
  sent = [];
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return answer();
  }) as unknown as typeof fetch;
}
const body = (i: number) => JSON.parse(sent[i].init.body as string) as Record<string, unknown>;

/** React Native's handler for errors nothing caught, which closes the app on a fatal one. */
const realErrorUtils = (global as { ErrorUtils?: unknown }).ErrorUtils;
function fakeErrorUtils() {
  const previous = jest.fn<void, [unknown, boolean | undefined]>();
  let handler: Handler | undefined;
  const utils = { getGlobalHandler: () => previous, setGlobalHandler: jest.fn((next: Handler) => void (handler = next)) };
  Object.assign(global, { ErrorUtils: utils });
  return { previous, utils, crash: (error: unknown, isFatal: boolean) => handler!(error, isFatal) };
}

afterEach(() => {
  on(phone);
  global.fetch = realFetch;
  Object.assign(global, { ErrorUtils: realErrorUtils });
  jest.useRealTimers();
});

describe('an error report', () => {
  it('holds the error, the screen it was on and the version of the app', async () => {
    const { reports } = fresh();
    serve();
    reports.setErrorRoute(['note', '[id]']);
    const error = new TypeError("Cannot read property 'title' of undefined");
    error.stack = "TypeError: Cannot read property 'title' of undefined\n    at NoteScreen (address at index.android.bundle:1:2345)";
    await reports.reportError(error, 'screen');

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(`${API_URL}/api/app-errors`);
    // Without the account's cookie: nothing says who sent it.
    expect(sent[0].init).toMatchObject({ method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' } });
    expect(body(0)).toEqual({
      where: 'screen',
      fatal: false,
      name: 'TypeError',
      message: "Cannot read property 'title' of undefined",
      // Its first line, the name and message again, left out.
      stack: '    at NoteScreen (address at index.android.bundle:1:2345)',
      route: '/note/[id]',
      platform: Platform.OS,
      version: '1.0.1',
      update: '0667dbdc-4b1c-4b03-baac-00498d65b040',
      channel: 'preview',
      dev: true,
    });
  });

  it('leaves out what the app does not know, rather than send null', async () => {
    const { reports, updates } = fresh();
    serve();
    // The app as built, before any update; no screen shown yet.
    updates.updateId = null;
    updates.channel = '';
    await reports.reportError(new Error('Could not open the database'), 'app');
    const sentBody = body(0);
    for (const field of ['update', 'channel', 'route']) expect(sentBody).not.toHaveProperty(field);
    expect(Object.values(sentBody)).not.toContain(null);
  });

  it('goes once for the same error, and at most MOST_REPORTS times in a run of the app', async () => {
    const { reports } = fresh();
    serve();
    await reports.reportError(new Error('Could not read the deck'), 'screen');
    await reports.reportError(new Error('Could not read the deck'), 'screen');
    expect(sent).toHaveLength(1);
    // The same message caught somewhere else is another report.
    await reports.reportError(new Error('Could not read the deck'), 'app');
    expect(sent).toHaveLength(2);
    for (let i = 0; i < reports.MOST_REPORTS + 5; i++) await reports.reportError(new Error(`Error ${i}`), 'uncaught');
    expect(sent).toHaveLength(reports.MOST_REPORTS);
  });

  it('is cut to what the server takes', async () => {
    const { reports } = fresh();
    serve();
    reports.setErrorRoute(['x'.repeat(300)]);
    const error = new Error('m'.repeat(5000));
    error.name = 'N'.repeat(300);
    error.stack = 's'.repeat(10_000);
    await reports.reportError(error, 'screen');
    const sentBody = body(0) as Record<string, string>;
    expect([sentBody.name.length, sentBody.message.length, sentBody.stack.length, sentBody.route.length]).toEqual([100, 1000, 4000, 200]);
  });

  it('is sent for anything thrown, not only errors', async () => {
    const { reports } = fresh();
    serve();
    await reports.reportError('Could not save', 'uncaught');
    await reports.reportError({ code: 7 }, 'uncaught');
    await reports.reportError(undefined, 'uncaught');
    expect([0, 1, 2].map((i) => [body(i).name, body(i).message, body(i).stack])).toEqual([
      ['Error', 'Could not save', undefined],
      ['Error', '[object Object]', undefined],
      ['Error', 'undefined', undefined],
    ]);
  });

  it('never fails, even with the server out of reach', async () => {
    const { reports } = fresh();
    serve(async () => {
      throw new TypeError('Network request failed');
    });
    await expect(reports.reportError(new Error('Offline'), 'screen')).resolves.toBeUndefined();
    expect(sent).toHaveLength(1);
  });
});

describe("a stack's first line", () => {
  const { describeError } = fresh().reports;
  const withStack = (error: Error, stack: string) => Object.assign(error, { stack });

  it('is left out when it repeats the name and message (Android, iOS, Chrome)', () => {
    expect(describeError(withStack(new TypeError('x'), 'TypeError: x\n    at a (b:1:2)')).stack).toBe('    at a (b:1:2)');
    expect(describeError(withStack(new Error(), 'Error\n    at a (b:1:2)')).stack).toBe('    at a (b:1:2)');
    expect(describeError(withStack(new Error('x'), 'Error: x')).stack).toBeUndefined();
  });

  it('stays when it is something else: a place in the code (Safari, Firefox), or another message', () => {
    expect(describeError(withStack(new Error('x'), 'a@b:1:2\nc@d:3:4')).stack).toBe('a@b:1:2\nc@d:3:4');
    expect(describeError(withStack(new Error('x'), 'Error: xy\n    at a')).stack).toBe('Error: xy\n    at a');
  });
});

describe('on a phone, an error nothing caught', () => {
  it('that closes the app is reported first, and then the app closes', async () => {
    const { reports } = fresh();
    const errorUtils = fakeErrorUtils();
    let answer!: () => void;
    serve(() => new Promise((resolve) => (answer = () => resolve({ ok: true, status: 204 }))));
    reports.installCrashReporting();

    const crash = new Error('Could not start');
    errorUtils.crash(crash, true);
    expect(sent).toHaveLength(1);
    expect(body(0)).toMatchObject({ where: 'uncaught', fatal: true, message: 'Could not start' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(errorUtils.previous).not.toHaveBeenCalled();

    answer();
    await new Promise((resolve) => setImmediate(resolve));
    expect(errorUtils.previous).toHaveBeenCalledWith(crash, true);
  });

  it(`that closes the app waits no more than CRASH_WAIT_MS for its report`, async () => {
    jest.useFakeTimers();
    const { reports } = fresh();
    const errorUtils = fakeErrorUtils();
    serve(() => new Promise(() => undefined));
    reports.installCrashReporting();

    const crash = new Error('Could not start');
    errorUtils.crash(crash, true);
    await jest.advanceTimersByTimeAsync(reports.CRASH_WAIT_MS - 1);
    expect(errorUtils.previous).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(errorUtils.previous).toHaveBeenCalledWith(crash, true);
  });

  it('that does not close the app is reported, and React Native carries on at once', () => {
    const { reports } = fresh();
    const errorUtils = fakeErrorUtils();
    serve();
    reports.installCrashReporting();

    const error = new Error('Could not plan the reminders');
    errorUtils.crash(error, false);
    expect(errorUtils.previous).toHaveBeenCalledWith(error, false);
    expect(body(0)).toMatchObject({ where: 'uncaught', fatal: false, message: 'Could not plan the reminders' });
  });

  it('is handled once however often reporting is installed', () => {
    const { reports } = fresh();
    const errorUtils = fakeErrorUtils();
    reports.installCrashReporting();
    reports.installCrashReporting();
    expect(errorUtils.utils.setGlobalHandler).toHaveBeenCalledTimes(1);
  });
});

describe('on the web, an error nothing caught', () => {
  it("is reported from the page's error event", () => {
    const { reports } = fresh();
    on('web');
    const listeners: ((event: { error: unknown }) => void)[] = [];
    const page = global as unknown as { window?: { addEventListener?: unknown } };
    const realWindow = page.window;
    page.window = { addEventListener: (type: string, listener: (event: { error: unknown }) => void) => type === 'error' && listeners.push(listener) };
    try {
      serve();
      reports.installCrashReporting();
      expect(listeners).toHaveLength(1);
      listeners[0]({ error: new Error('Could not draw the chart') });
      // Another site's script: the browser gives no error.
      listeners[0]({ error: null });
      expect(sent).toHaveLength(1);
      expect(body(0)).toMatchObject({ where: 'uncaught', fatal: false, message: 'Could not draw the chart', platform: 'web' });
    } finally {
      page.window = realWindow;
    }
  });
});
