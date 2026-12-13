import { act, renderHook } from '@testing-library/react-native';

import { confirm } from '@/lib/confirm';
import { AiRequestError, requestPrint, runAi } from '@/services/ai-api';
import { useStillAnswering } from '@/services/ai-waiting';

jest.mock('@/services/auth-fetch', () => ({ signedInFetchOptions: async () => ({ credentials: 'omit', headers: {} }) }));
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(async () => false) }));

const realFetch = global.fetch;
type Sent = { url: string; key: string | undefined };
let sent: Sent[] = [];

/**
 * Answers each request in turn: a body and status, 'offline' for no connection, or 'cut off' for a 200
 * whose body stopped arriving part way.
 */
function serve(...answers: ({ status: number; body: object } | 'offline' | 'cut off')[]) {
  sent = [];
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, key: (init.headers as Record<string, string>)['Idempotency-Key'] });
    const answer = answers.shift() ?? { status: 500, body: { error: 'No more answers.' } };
    if (answer === 'offline') throw new TypeError('Network request failed');
    if (answer === 'cut off')
      return {
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected end of JSON input');
        },
      };
    return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
  }) as unknown as typeof fetch;
}

const usage = { used: 1, limit: 10, left: 9, cost: 1 };
const ok = { status: 200, body: { cards: [], usage } };
const input = { title: 'Cells', body: 'The cell is the unit of life.', count: 5 };
const tooMany = { status: 429, body: { error: "That's a lot of AI requests at once. Try again in 20 seconds." } };
const STILL = 'This request is still being answered. Wait a moment, then try again.';
const running = { status: 409, body: { error: STILL, code: 'still_running' } };

afterEach(() => {
  global.fetch = realFetch;
  jest.clearAllMocks();
});

describe('AI requests sent again', () => {
  it('sends each request with an Idempotency-Key, and a new one for the next request', async () => {
    serve(ok, ok);
    await runAi('flashcards', input);
    await runAi('flashcards', input);
    expect(sent[0].key).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[1].key).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[1].key).not.toBe(sent[0].key);
  });

  it('sends the same request again with the same key when its answer never came', async () => {
    serve('offline', { status: 504, body: {} }, tooMany, ok, ok);
    await expect(runAi('flashcards', input)).rejects.toMatchObject({ status: 0 });
    await expect(runAi('flashcards', input)).rejects.toMatchObject({ status: 504 });
    // Refused for too many at once, which says nothing about the one sent before.
    await expect(runAi('flashcards', input)).rejects.toMatchObject({ status: 429 });
    await runAi('flashcards', input);
    expect(new Set(sent.map((s) => s.key)).size).toBe(1);

    // Answered: the next request is a new one.
    await runAi('flashcards', input);
    expect(sent[4].key).not.toBe(sent[3].key);
  });

  it('keeps the key when an answer was cut off on its way, so asking again gets it without paying twice', async () => {
    serve('cut off', ok);
    await expect(runAi('flashcards', input)).rejects.toMatchObject({ status: 0, message: expect.stringContaining("didn't arrive in full") });
    await runAi('flashcards', input);
    expect(sent[1].key).toBe(sent[0].key);
  });

  it('uses a new key after a refusal, and for a different request', async () => {
    serve({ status: 400, body: { error: 'Something in the request is missing or too long.' } }, 'offline', ok, ok);
    await expect(runAi('flashcards', input)).rejects.toMatchObject({ status: 400 });
    await expect(runAi('flashcards', input)).rejects.toMatchObject({ status: 0 });
    expect(sent[1].key).not.toBe(sent[0].key);

    // Another request (other input, or a fresh answer) doesn't take the key kept for that one.
    await runAi('flashcards', { ...input, count: 6 });
    await runAi('flashcards', input, { fresh: true });
    expect(sent[2].key).not.toBe(sent[1].key);
    expect(sent[3].key).not.toBe(sent[1].key);
    expect(sent[3].url).toMatch(/\/api\/ai\/flashcards\?fresh=1$/);
  });

  it('takes a new key when the server says the key was used for something else', async () => {
    serve({ status: 422, body: { error: 'This Idempotency-Key was already used for a different request.', code: 'key_reused' } }, ok);
    await expect(runAi('flashcards', input)).resolves.toMatchObject({ usage });
    expect(sent).toHaveLength(2);
    expect(sent[1].key).not.toBe(sent[0].key);
  });

  it('tells requests apart by path, length and content', () => {
    expect(requestPrint('/flashcards', 'abc')).toBe(requestPrint('/flashcards', 'abc'));
    expect(requestPrint('/flashcards', 'abc')).not.toBe(requestPrint('/flashcards', 'abd'));
    expect(requestPrint('/flashcards', 'abc')).not.toBe(requestPrint('/flashcards?fresh=1', 'abc'));
  });
});

describe('a request still being answered', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const pass = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

  it('is waited for, saying so meanwhile, and gives its answer without paying twice', async () => {
    const { result: shown } = await renderHook(() => useStillAnswering('flashcards'));
    const { result: other } = await renderHook(() => useStillAnswering('quiz'));
    serve(running, running, tooMany, ok);
    const done = jest.fn();
    const asked = runAi('flashcards', input).then(done);

    await pass(0);
    expect(shown.current).toBe(STILL);
    expect(other.current).toBeNull();
    expect(sent).toHaveLength(1);
    await pass(5_000);
    expect(sent).toHaveLength(2);
    await pass(10_000);
    expect(sent).toHaveLength(3);
    expect(done).not.toHaveBeenCalled();
    await pass(15_000);
    await asked;
    expect(done).toHaveBeenCalledWith({ cards: [], usage });
    expect(new Set(sent.map((s) => s.key)).size).toBe(1);
    expect(shown.current).toBeNull();
  });

  it("stops after a few minutes with the server's message, and keeps the key", async () => {
    const { result: shown } = await renderHook(() => useStillAnswering('flashcards'));
    serve(...Array.from({ length: 60 }, () => running));
    const failed = expect(runAi('flashcards', input)).rejects.toMatchObject({ status: 409, code: 'still_running', message: STILL });
    await pass(5 * 60_000);
    await failed;
    expect(shown.current).toBeNull();
    // Never more than the server's 10 requests a minute allows.
    expect(sent.length).toBeLessThan(20);

    const before = sent[0].key;
    serve(ok);
    await runAi('flashcards', input);
    expect(sent[0].key).toBe(before);
  });

  it('gets over a short loss of connection, but not a long one', async () => {
    serve(running, 'offline', 'offline', ok);
    const asked = runAi('flashcards', input);
    await pass(60_000);
    await expect(asked).resolves.toMatchObject({ usage });

    serve(running, 'offline', 'offline', 'offline', ok);
    const failed = expect(runAi('flashcards', input)).rejects.toMatchObject({ status: 0 });
    await pass(60_000);
    await failed;
    expect(sent).toHaveLength(4);
  });

  it("gives up when the AI fails, without asking it again", async () => {
    serve(running, { status: 502, body: { error: 'The AI gave an empty answer. Try again.' } }, ok);
    const failed = expect(runAi('flashcards', input)).rejects.toMatchObject({ status: 502 });
    await pass(60_000);
    await failed;
    expect(sent).toHaveLength(2);
  });
});

describe('out of AI credits', () => {
  const short = (extra: object = {}) => ({
    status: 429,
    body: {
      error: 'This needs 20 AI credits and you have 3 left today.',
      code: 'out_of_credits',
      needed: 20,
      left: 3,
      usage: { used: 0, limit: 3, left: 3, rollover: null },
      ...extra,
    },
  });

  it('offers the lighter version when it fits, and sends it on yes', async () => {
    jest.mocked(confirm).mockResolvedValueOnce(true);
    serve(short({ lighter: { model: 'fast', needed: 1 } }), ok);
    await expect(runAi('make_note', { topic: 'Cells' } as never)).resolves.toMatchObject({ usage });
    expect(confirm).toHaveBeenCalledWith(
      'Not enough AI credits',
      'This needs 20 AI credits and you have 3 left today.\n\nThe lighter version needs 1 AI credit. Use it instead?',
      'Use the lighter version',
      'default',
    );
    expect(sent[1].url).toMatch(/\/api\/ai\/make_note\?model=fast$/);
  });

  it('shows the message when the student says no, or there is no lighter version', async () => {
    serve(short({ lighter: { model: 'fast', needed: 1 } }), short());
    const said = runAi('make_note', { topic: 'Cells' } as never);
    await expect(said).rejects.toBeInstanceOf(AiRequestError);
    await expect(said).rejects.toMatchObject({ status: 429, code: 'out_of_credits', lighter: 1 });
    await expect(runAi('make_note', { topic: 'Cells' } as never)).rejects.toMatchObject({ code: 'out_of_credits', lighter: undefined });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(2);
  });

  it("doesn't ask when the caller handles it, or for the lighter version itself", async () => {
    serve(short({ lighter: { model: 'fast', needed: 1 } }), short({ lighter: { model: 'fast', needed: 1 } }));
    await expect(runAi('make_note', { topic: 'Cells' } as never, { offerLighter: false })).rejects.toMatchObject({ code: 'out_of_credits' });
    await expect(runAi('make_note', { topic: 'Cells' } as never, { model: 'fast' })).rejects.toMatchObject({ code: 'out_of_credits' });
    expect(confirm).not.toHaveBeenCalled();
  });
});
