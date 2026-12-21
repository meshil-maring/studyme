import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { eq } from 'drizzle-orm';

import { files } from '../src/db/schema.ts';
import { readEnv } from '../src/env.ts';
import { LINK_SECONDS, r2Storage } from '../src/files/storage.ts';
import { removeExpiredUploads } from '../src/files/uploads.ts';
import { LAUNCH_PLANS } from '../src/plans/catalog.ts';
import { publishPlanVersion } from '../src/plans/service.ts';
import { createTestServer } from './helpers.ts';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer({ MAX_FILE_MB: '1' });
  // A 2 MB Free plan, so filling it takes only small files (test/storage.test.ts covers the plans).
  await publishPlanVersion(server.db, 'free', { ...LAUNCH_PLANS.free, storageMb: 2 }, { by: 'test' });
});
afterAll(() => server.close());

const MB = 1024 * 1024;

function post(cookie: string, path: string, body: unknown) {
  return server.request(path, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });
}

/** Turns an absolute link from the server into a path for app.request. */
const pathOf = (url: string) => {
  const u = new URL(url);
  return u.pathname + u.search;
};

async function upload(cookie: string, id: string, bytes: Uint8Array<ArrayBuffer>, mimeType = 'image/png') {
  const res = await post(cookie, '/api/files/uploads', { id, size: bytes.length, mimeType });
  expect(res.status).toBe(200);
  const { key, url } = (await res.json()) as { key: string; url: string };
  const put = await server.request(pathOf(url), { method: 'PUT', body: bytes, headers: { 'Content-Type': mimeType } });
  expect(put.status).toBe(200);
  return { key, complete: await post(cookie, '/api/files/uploads/complete', { id }) };
}

async function downloadUrls(cookie: string, keys: string[]) {
  const res = await post(cookie, '/api/files/download-urls', { keys });
  expect(res.status).toBe(200);
  return ((await res.json()) as { urls: Record<string, string> }).urls;
}

describe('files', () => {
  it('needs a signed-in user', async () => {
    const res = await server.request('/api/files/uploads', { method: 'POST', body: '{}' });
    expect(res.status).toBe(401);
  });

  it('uploads a file and downloads it again', async () => {
    const { cookie, user } = await server.signUp('files@example.com');
    const bytes = new TextEncoder().encode('a picture');
    const { key, complete } = await upload(cookie, 'att-1', bytes);
    expect(complete.status).toBe(200);
    expect(key).toBe(`u/${user.id}/att-1`);

    const urls = await downloadUrls(cookie, [key]);
    const res = await server.request(pathOf(urls[key]));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  it("never gives out links to another user's files", async () => {
    const owner = await server.signUp('owner@example.com');
    const other = await server.signUp('other@example.com');
    const { key } = await upload(owner.cookie, 'private', new Uint8Array([1, 2, 3]));
    expect(await downloadUrls(other.cookie, [key])).toEqual({});
  });

  it('rejects tampered or expired links', async () => {
    const { cookie } = await server.signUp('tamper@example.com');
    const { key } = await upload(cookie, 'att-1', new Uint8Array([1]));
    const url = new URL((await downloadUrls(cookie, [key]))[key]);

    url.pathname = url.pathname.replace('att-1', 'att-2');
    expect((await server.request(pathOf(url.toString()))).status).toBe(403);

    url.pathname = url.pathname.replace('att-2', 'att-1');
    url.searchParams.set('expires', '1000');
    expect((await server.request(pathOf(url.toString()))).status).toBe(403);
  });

  it('only accepts images, PDFs and audio', async () => {
    const { cookie } = await server.signUp('types@example.com');
    const res = await post(cookie, '/api/files/uploads', { id: 'x', size: 10, mimeType: 'text/html' });
    expect(res.status).toBe(415);
  });

  it('refuses files over the size limit', async () => {
    const { cookie } = await server.signUp('big@example.com');
    const res = await post(cookie, '/api/files/uploads', { id: 'big', size: MB + 1, mimeType: 'application/pdf' });
    expect(res.status).toBe(413);
  });

  it('checks the size the file really has, not the size the app said', async () => {
    const { cookie } = await server.signUp('liar@example.com');
    const res = await post(cookie, '/api/files/uploads', { id: 'big', size: 10, mimeType: 'application/pdf' });
    const { url, key } = (await res.json()) as { url: string; key: string };
    // The dev server's own limit stops it at once; R2 may take it (its docs don't say it checks the
    // signed length), so "complete" checks too.
    const put = await server.request(pathOf(url), { method: 'PUT', body: new Uint8Array(MB + 1) });
    expect(put.status).toBe(413);
    expect((await post(cookie, '/api/files/uploads/complete', { id: 'big' })).status).toBe(409);
    expect(await downloadUrls(cookie, [key])).toEqual({});
  });

  it('keeps each user within their storage quota', async () => {
    const { cookie } = await server.signUp('quota@example.com');
    expect((await upload(cookie, 'a', new Uint8Array(MB))).complete.status).toBe(200);
    expect((await upload(cookie, 'b', new Uint8Array(MB - 10))).complete.status).toBe(200);
    const res = await post(cookie, '/api/files/uploads', { id: 'c', size: 100, mimeType: 'image/png' });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ code: 'storage_full', usedBytes: 2 * MB - 10, limitBytes: 2 * MB });
    // Uploading the same attachment again replaces it instead of counting twice.
    expect((await upload(cookie, 'a', new Uint8Array(MB))).complete.status).toBe(200);
  });

  it('takes only a file of the type and size the upload link was made for', async () => {
    const { cookie } = await server.signUp('signed-link@example.com');
    const res = await post(cookie, '/api/files/uploads', { id: 'att-1', size: 3, mimeType: 'image/png' });
    const { url } = (await res.json()) as { url: string };
    const put = (body: Uint8Array<ArrayBuffer>, type: string) =>
      server.request(pathOf(url), { method: 'PUT', body, headers: { 'Content-Type': type } });

    expect((await put(new Uint8Array(3), 'image/jpeg')).status).toBe(403);
    expect((await put(new Uint8Array(4), 'image/png')).status).toBe(403);
    expect((await put(new Uint8Array(2), 'image/png')).status).toBe(403);
    // The size in the link can't be changed either.
    const bigger = new URL(url);
    bigger.searchParams.set('size', '4');
    expect((await server.request(pathOf(bigger.toString()), { method: 'PUT', body: new Uint8Array(4), headers: { 'Content-Type': 'image/png' } })).status).toBe(403);

    expect((await put(new Uint8Array(3), 'image/png')).status).toBe(200);
  });

  it('removes an upload that is never completed, an hour after its link', async () => {
    const { cookie, user } = await server.signUp('unfinished@example.com');
    const res = await post(cookie, '/api/files/uploads', { id: 'left', size: 2, mimeType: 'image/png' });
    const { url, key } = (await res.json()) as { url: string; key: string };
    await server.request(pathOf(url), { method: 'PUT', body: new Uint8Array(2), headers: { 'Content-Type': 'image/png' } });
    const done = await upload(cookie, 'done', new Uint8Array([1, 2]));
    expect(done.complete.status).toBe(200);

    await removeExpiredUploads(server.db, server.storage, new Date(Date.now() + 59 * 60_000));
    expect(await server.storage.size(key)).toBe(2);

    await removeExpiredUploads(server.db, server.storage, new Date(Date.now() + 61 * 60_000));
    expect(await server.storage.size(key)).toBeNull();
    expect(await server.db.select().from(files).where(eq(files.key, key))).toEqual([]);
    // A completed upload has no expiry, so it stays.
    expect(await server.storage.size(done.key)).toBe(2);
    expect(await server.db.select({ userId: files.userId }).from(files).where(eq(files.key, done.key))).toEqual([{ userId: user.id }]);
  });

  it('also removes never-completed uploads from before they had an expiry', async () => {
    const { user } = await server.signUp('old-pending@example.com');
    const key = `u/${user.id}/old`;
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
    await server.db.insert(files).values({ key, userId: user.id, size: 1, mimeType: 'image/png', createdAt: twoHoursAgo });
    await server.storage.put(key, new Uint8Array(5000), 'image/png');

    await removeExpiredUploads(server.db, server.storage);
    expect(await server.storage.size(key)).toBeNull();
    expect(await server.db.select().from(files).where(eq(files.key, key))).toEqual([]);
  });

  it('gives an upload asked for again a fresh hour', async () => {
    const { cookie, user } = await server.signUp('retried@example.com');
    const key = `u/${user.id}/again`;
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
    await server.db.insert(files).values({ key, userId: user.id, size: 2, mimeType: 'image/png', createdAt: twoHoursAgo });

    const res = await post(cookie, '/api/files/uploads', { id: 'again', size: 2, mimeType: 'image/png' });
    const { url } = (await res.json()) as { url: string };
    await server.request(pathOf(url), { method: 'PUT', body: new Uint8Array(2), headers: { 'Content-Type': 'image/png' } });
    await removeExpiredUploads(server.db, server.storage);
    expect(await server.storage.size(key)).toBe(2);
    expect((await post(cookie, '/api/files/uploads/complete', { id: 'again' })).status).toBe(200);
  });

  it('lets an attachment keep a never-completed upload only if it is no bigger than the link asked for', async () => {
    const { cookie } = await server.signUp('pointed-at@example.com');
    const ask = async (id: string, size: number) =>
      ((await (await post(cookie, '/api/files/uploads', { id, size, mimeType: 'image/png' })).json()) as { key: string }).key;
    const honest = await ask('honest', 3);
    const liar = await ask('liar', 1);
    const empty = await ask('empty', 1);
    await server.storage.put(honest, new Uint8Array(3), 'image/png');
    // As if the storage had taken a body bigger than the link was signed for.
    await server.storage.put(liar, new Uint8Array(5000), 'image/png');
    // Synced attachment rows pointing at all three, so they count as in use.
    const changes = ['honest', 'liar', 'empty'].map((id, i) => ({
      table: 'attachments',
      id,
      data: { id, card_id: 'c1', kind: 'image', name: `${id}.png`, remote_key: [honest, liar, empty][i], deleted_at: null },
      modifiedAt: '2026-12-21T10:00:00.000Z',
    }));
    expect((await post(cookie, '/api/sync', { cursor: 0, changes })).status).toBe(200);

    await removeExpiredUploads(server.db, server.storage, new Date(Date.now() + 61 * 60_000));
    expect(Object.keys(await downloadUrls(cookie, [honest, liar, empty]))).toEqual([honest]);
    expect(await server.storage.size(honest)).toBe(3);
    expect(await server.storage.size(liar)).toBeNull();
    expect(await server.db.select().from(files).where(eq(files.key, liar))).toEqual([]);
    expect(await server.db.select().from(files).where(eq(files.key, empty))).toEqual([]);
  });

  it('removes the stored file once its attachment is deleted', async () => {
    const { cookie } = await server.signUp('delete@example.com');
    const { key } = await upload(cookie, 'att-1', new Uint8Array([1, 2]));
    const row = { id: 'att-1', card_id: 'c1', kind: 'image', name: 'a.png', remote_key: key, deleted_at: null as string | null };
    const sync = (data: typeof row, modifiedAt: string) =>
      post(cookie, '/api/sync', { cursor: 0, changes: [{ table: 'attachments', id: 'att-1', data, modifiedAt }] });

    await sync(row, '2026-11-26T10:00:00.000Z');
    expect(Object.keys(await downloadUrls(cookie, [key]))).toEqual([key]);

    // An older deletion loses to the newer copy, so the file stays.
    await sync({ ...row, name: 'renamed.png' }, '2026-11-26T12:00:00.000Z');
    await sync({ ...row, deleted_at: '2026-11-26T11:00:00.000Z' }, '2026-11-26T11:00:00.000Z');
    expect(Object.keys(await downloadUrls(cookie, [key]))).toEqual([key]);

    await sync({ ...row, deleted_at: '2026-11-26T13:00:00.000Z' }, '2026-11-26T13:00:00.000Z');
    expect(await downloadUrls(cookie, [key])).toEqual({});
  });
});

describe('upload links per hour', () => {
  let limited: Awaited<ReturnType<typeof createTestServer>>;
  beforeAll(async () => {
    limited = await createTestServer({ FILE_UPLOADS_PER_HOUR: '2' });
  });
  afterAll(() => limited.close());

  it('gives one account at most FILE_UPLOADS_PER_HOUR links an hour', async () => {
    const one = await limited.signUp('busy@example.com');
    const other = await limited.signUp('calm@example.com');
    const ask = (cookie: string, id: string) =>
      limited.request('/api/files/uploads', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify({ id, size: 1, mimeType: 'image/png' }) });

    expect((await ask(one.cookie, 'a')).status).toBe(200);
    // A refused request (here: a type that isn't allowed) doesn't use one up.
    expect((await limited.request('/api/files/uploads', { method: 'POST', headers: { Cookie: one.cookie }, body: JSON.stringify({ id: 'x', size: 1, mimeType: 'text/html' }) })).status).toBe(415);
    expect((await ask(one.cookie, 'b')).status).toBe(200);
    const third = await ask(one.cookie, 'c');
    expect(third.status).toBe(429);
    expect(Number(third.headers.get('retry-after'))).toBeGreaterThan(3000);
    expect(((await third.json()) as { error: string }).error).toMatch(/at most 2/);
    // Another account has its own.
    expect((await ask(other.cookie, 'a')).status).toBe(200);
  });
});

describe('file storage settings', () => {
  it('needs all four R2 settings or none', () => {
    expect(() => readEnv({ NODE_ENV: 'test', R2_BUCKET: 'notes' })).toThrow(/R2_ACCOUNT_ID/);
    const env = readEnv({ NODE_ENV: 'test', R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'b', R2_SECRET_ACCESS_KEY: 'c', R2_BUCKET: 'd' });
    expect(env.files.r2?.bucket).toBe('d');
  });

  it('will not quietly keep files on the server disk in production', () => {
    expect(() => readEnv({ NODE_ENV: 'production', BETTER_AUTH_SECRET: 'x'.repeat(40) })).toThrow(/R2_/);
  });
});

describe('R2 links', () => {
  const r2 = r2Storage({ accountId: 'acct', accessKeyId: 'AKID', secretAccessKey: 'secret', bucket: 'studyme' });

  it('signs upload links for the bucket, with the type and size as signed headers', async () => {
    const url = new URL(await r2.uploadUrl('u/user-1/att-1', { mimeType: 'image/png', size: 1234 }));
    expect(url.origin).toBe('https://acct.r2.cloudflarestorage.com');
    expect(url.pathname).toBe('/studyme/u/user-1/att-1');
    expect(url.searchParams.get('X-Amz-Expires')).toBe(String(LINK_SECONDS));
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('signs another type or size differently', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-21T10:00:00Z'));
      const signature = async (mimeType: string, size: number) =>
        new URL(await r2.uploadUrl('u/user-1/att-1', { mimeType, size })).searchParams.get('X-Amz-Signature');
      const png = await signature('image/png', 1234);
      expect(await signature('image/png', 1234)).toBe(png);
      expect(await signature('image/jpeg', 1234)).not.toBe(png);
      expect(await signature('image/png', 1235)).not.toBe(png);
    } finally {
      vi.useRealTimers();
    }
  });

  it('makes downloads come back with the stored type', async () => {
    const url = new URL(await r2.downloadUrl('u/user-1/att-1', 'application/pdf'));
    expect(url.searchParams.get('response-content-type')).toBe('application/pdf');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });
});
