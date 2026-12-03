import { gradeRun, matches, pyodideBase, PYODIDE_VERSION, runnableLanguage, type RunOutcome } from '@/lib/code-runner';
import type { CodingTest } from '@/lib/paths';
import { SandboxClient, type SandboxTransport } from '@/lib/sandbox-client';
import { inProcessRunner } from '@/test-utils/js-runner';

describe('languages', () => {
  it('knows the languages it can run, by their usual names', () => {
    expect(['JavaScript', 'js', 'Node.js', 'python', 'Python 3', 'py'].map(runnableLanguage)).toEqual(['javascript', 'javascript', 'javascript', 'python', 'python', 'python']);
    expect(['java', 'C++', '', null].map(runnableLanguage)).toEqual([null, null, null, null]);
  });

  it('downloads Python from the website, by version', () => {
    expect(pyodideBase()).toBe(`https://studymeai.com/pyodide/${PYODIDE_VERSION}/`);
  });

  it('asks for the Pyodide version that is installed', () => {
    expect(PYODIDE_VERSION).toBe(require('pyodide/package.json').version);
  });
});

describe('comparing results', () => {
  it('compares values, not spelling', () => {
    expect(matches('[1, 2]', '[1,2]')).toBe(true);
    expect(matches('{"a": 1, "b": 2}', '{"b":2,"a":1}')).toBe(true);
    expect(matches('0.3', '0.30000000000000004')).toBe(true);
    expect(matches('"hi"', '"hi"')).toBe(true);
    expect(matches('hi', '"hi"')).toBe(true);
    expect(matches('[1, 2]', '[2, 1]')).toBe(false);
    expect(matches('1', '"1"')).toBe(false);
    expect(matches('true', '1')).toBe(false);
  });
});

describe('marking a run', () => {
  const tests: CodingTest[] = [
    { visible: true, input: 'add(1, 2)', expected: '3' },
    { visible: true, input: 'add(-1, 1)', expected: '0', label: 'negatives' },
    { visible: false, input: 'add(10**6, 1)', expected: '1000001', label: 'big numbers' },
  ];

  it('passes when every test, hidden ones too, gives the right value', () => {
    const outcome: RunOutcome = { ok: true, results: [{ got: '3' }, { got: '0' }, { got: '1000001' }], output: '' };
    expect(gradeRun(tests, outcome)).toEqual({ result: { ran: true, testsRun: 3, testsPassed: 3, failures: [] }, score: 1, passed: true });
  });

  it("shows what went wrong, but never a hidden test's input or answer", () => {
    const outcome: RunOutcome = { ok: true, results: [{ got: '3' }, { error: 'TypeError: x' }, { got: '7' }], output: '' };
    const { result, score, passed } = gradeRun(tests, outcome);
    expect(passed).toBe(false);
    expect(score).toBeCloseTo(1 / 3);
    expect(result.failures).toEqual([
      { label: 'negatives', expected: '0', got: 'TypeError: x' },
      { label: 'Hidden test 3 (big numbers)', expected: '', got: '' },
    ]);
    expect(JSON.stringify(result)).not.toContain('1000001');
    expect(JSON.stringify(result)).not.toContain('10**6');
  });

  it('records a run that could not happen', () => {
    expect(gradeRun(tests, { ok: false, error: 'took too long', timedOut: true })).toEqual({
      result: { ran: false, testsRun: 0, testsPassed: 0, error: 'took too long' },
      score: 0,
      passed: false,
    });
  });
});

describe('the sandbox client', () => {
  /** A sandbox that answers when told to, for checking the client's rules. */
  function fakeSandbox() {
    const made: { sent: Record<string, unknown>[]; stopped: boolean; reply: (msg: unknown) => void }[] = [];
    const make = (): SandboxTransport => {
      const s = { sent: [] as Record<string, unknown>[], stopped: false, reply: (_: unknown) => {} };
      made.push(s);
      return {
        start: (onMessage) => {
          s.reply = onMessage;
          onMessage({ type: 'ready' });
        },
        send: (msg) => s.sent.push(msg),
        stop: () => {
          s.stopped = true;
        },
      };
    };
    return { made, make };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));
  /** Lets queued promise steps run (with fake timers, setTimeout won't). */
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  it('sends a run and returns its results', async () => {
    const box = fakeSandbox();
    const client = new SandboxClient(box.make, 'https://x/pyodide/');
    const running = client.run({ language: 'javascript', code: 'f', inputs: ['f()'] });
    await flush();
    const sent = box.made[0].sent[0];
    expect(sent).toMatchObject({ language: 'javascript', code: 'f', inputs: ['f()'], pyodideBase: 'https://x/pyodide/' });
    box.made[0].reply(JSON.stringify({ id: sent.id, results: [{ got: '1' }], output: 'hi' }));
    expect(await running).toEqual({ ok: true, results: [{ got: '1' }], output: 'hi' });
  });

  it('stops a run that takes too long and starts a new sandbox for the next', async () => {
    jest.useFakeTimers();
    try {
      const box = fakeSandbox();
      const client = new SandboxClient(box.make, '');
      const looping = client.run({ language: 'javascript', code: 'while(true){}', inputs: ['1'] });
      await settle();
      jest.advanceTimersByTime(5_001);
      expect(await looping).toMatchObject({ ok: false, timedOut: true });
      expect(box.made[0].stopped).toBe(true);

      const next = client.run({ language: 'javascript', code: 'x', inputs: ['1'] });
      await settle();
      expect(box.made).toHaveLength(2);
      const sent = box.made[1].sent[0];
      // A late answer from the old sandbox is ignored.
      box.made[0].reply({ id: sent.id, results: [{ got: '"old"' }] });
      box.made[1].reply({ id: sent.id, results: [{ got: '1' }] });
      expect(await next).toMatchObject({ ok: true, results: [{ got: '1' }] });
    } finally {
      jest.useRealTimers();
    }
  });

  it('gives Python more time the first time, while it downloads', async () => {
    jest.useFakeTimers();
    try {
      const box = fakeSandbox();
      const client = new SandboxClient(box.make, '');
      const first = client.run({ language: 'python', code: 'x', inputs: ['1'] });
      await settle();
      jest.advanceTimersByTime(30_000);
      box.made[0].reply({ id: box.made[0].sent[0].id, results: [{ got: '1' }] });
      expect(await first).toMatchObject({ ok: true });
      const second = client.run({ language: 'python', code: 'while True: pass', inputs: ['1'] });
      await settle();
      jest.advanceTimersByTime(15_001);
      expect(await second).toMatchObject({ ok: false, timedOut: true });
    } finally {
      jest.useRealTimers();
    }
  });

  it('says at once when the sandbox could not start, and starts a new one next time', async () => {
    let made = 0;
    const client = new SandboxClient(() => {
      const attempt = ++made;
      let reply: (msg: unknown) => void = () => {};
      return {
        start: (onMessage) => {
          reply = onMessage;
          // The first sandbox fails to start; the second is fine.
          onMessage(attempt === 1 ? { type: 'failed', error: 'blocked by the browser' } : { type: 'ready' });
        },
        send: (msg) => reply({ id: msg.id, results: [{ got: '1' }] }),
        stop: () => {},
      };
    }, '');
    const first = client.run({ language: 'javascript', code: 'x', inputs: ['1'] });
    expect(await first).toEqual({ ok: false, error: 'The code runner could not start (blocked by the browser). Please try again.' });
    expect(await client.run({ language: 'javascript', code: 'x', inputs: ['1'] })).toMatchObject({ ok: true });
    expect(made).toBe(2);
  });

  it('refuses code that is far too long', async () => {
    const client = new SandboxClient(fakeSandbox().make, '');
    expect(await client.run({ language: 'javascript', code: 'x'.repeat(60_000), inputs: [] })).toMatchObject({ ok: false });
  });

  it('runs real JavaScript through the real sandbox script', async () => {
    const client = inProcessRunner();
    const outcome = await client.run({ language: 'javascript', code: 'function twice(xs) { return xs.map((x) => x * 2); }', inputs: ['twice([1, 2])', 'twice(null)'] });
    expect(outcome).toMatchObject({ ok: true, results: [{ got: '[2,4]' }, { error: expect.stringMatching(/^TypeError/) }] });
    const tests: CodingTest[] = [
      { visible: true, input: 'twice([1, 2])', expected: '[2, 4]' },
      { visible: false, input: 'twice(null)', expected: '[]' },
    ];
    expect(gradeRun(tests, outcome)).toMatchObject({ score: 0.5, passed: false });
  });
});
