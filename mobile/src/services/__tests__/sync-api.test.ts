import { postSync, SyncHttpError } from '@/services/sync-api';

jest.mock('@/services/auth-client', () => ({ authFetchOptions: async () => ({ credentials: 'omit', headers: {} }) }));

const answer = (status: number, body: unknown) =>
  jest.spyOn(global, 'fetch').mockResolvedValue(
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
  );

afterEach(() => jest.restoreAllMocks());

describe('postSync', () => {
  it("shows the server's own words when it refuses a sync", async () => {
    answer(429, { error: 'This account synced more than 120 times in a minute. Syncing carries on in a moment.', code: 'sync_too_often' });
    const error = await postSync({ cursor: 0, changes: [] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SyncHttpError);
    expect(error).toMatchObject({ status: 429, message: 'This account synced more than 120 times in a minute. Syncing carries on in a moment.' });
  });

  it('falls back to the status when the server sent no message', async () => {
    answer(502, '<html>Bad gateway</html>');
    await expect(postSync({ cursor: 0, changes: [] })).rejects.toMatchObject({ status: 502, message: 'The server said 502.' });
    answer(500, { error: 42 });
    await expect(postSync({ cursor: 0, changes: [] })).rejects.toMatchObject({ message: 'The server said 500.' });
  });

  it('still asks to sign in again when the session ended', async () => {
    answer(401, { error: 'Sign in first.' });
    await expect(postSync({ cursor: 0, changes: [] })).rejects.toMatchObject({ status: 401, message: 'Your session ended. Please sign in again.' });
  });

  it('returns the answer of a sync that went through', async () => {
    answer(200, { cursor: 5, changes: [], more: false });
    await expect(postSync({ cursor: 0, changes: [] })).resolves.toEqual({ cursor: 5, changes: [], more: false });
  });
});
