import { importApi } from '@/services/handwriting-import-api';

jest.mock('@/services/auth-fetch', () => ({ signedInFetchOptions: async () => ({ credentials: 'omit', headers: {} }) }));

const realFetch = global.fetch;

/** Answers the one request: a body and status, or 'cut off' for a 200 whose body stopped arriving part way. */
function serve(answer: { status: number; body: object | null } | 'cut off') {
  global.fetch = jest.fn(async () => {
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

afterEach(() => {
  global.fetch = realFetch;
});

describe('Handwriting import requests', () => {
  it("says an answer that was cut off on its way didn't arrive, like no connection", async () => {
    serve('cut off');
    await expect(importApi.retry('import-1')).rejects.toMatchObject({ status: 0, message: expect.stringContaining("didn't arrive in full") });
  });

  it("shows the server's own words for a refusal, and asks to sign in again after a 401", async () => {
    serve({ status: 409, body: { error: 'Only an import that stopped can be tried again.' } });
    await expect(importApi.retry('import-1')).rejects.toMatchObject({ status: 409, message: 'Only an import that stopped can be tried again.' });
    serve({ status: 401, body: null });
    await expect(importApi.retry('import-1')).rejects.toMatchObject({ status: 401, message: 'Your session ended. Please sign in again.' });
  });
});
