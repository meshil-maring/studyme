import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { subscriptions } from '../src/db/schema.ts';
import { configWarnings, readEnv } from '../src/env.ts';
import { ImageError } from '../src/files/images.ts';
import { MB, sizeText } from '../src/files/quota.ts';
import { storeImage } from '../src/files/uploads.ts';
import { storeImportFile } from '../src/handwriting/diagrams.ts';
import { LAUNCH_PLANS, PLAN_IDS, type PlanId } from '../src/plans/catalog.ts';
import { addSubscription, publishPlanVersion } from '../src/plans/service.ts';
import { createTestServer } from './helpers.ts';

// Storage per plan (src/files/quota.ts): each plan's storage at every place files are stored
// (attachments, AI apps' images, handwriting imports and the drawings they keep), moving between
// plans (every file kept, nothing new while over), and what the app is told.

type Server = Awaited<ReturnType<typeof createTestServer>>;

const DAY = 86_400_000;
const KB = 1024;

/** Plan storage from the plan configuration, in MB. */
const STORAGE_MB: Record<PlanId, number> = { free: 100, starter: 200, plus: 300, pro: 1_024, pro_max: 10_240 };

let made = 0;
async function newUser(server: Server) {
  const { cookie, user } = await server.signUp(`storage-${++made}@example.com`);
  return { id: user.id, cookie };
}

const post = (server: Server, cookie: string, path: string, body?: unknown) =>
  server.request(path, { method: 'POST', headers: { Cookie: cookie }, body: body === undefined ? undefined : JSON.stringify(body) });

const pathOf = (url: string) => {
  const u = new URL(url);
  return u.pathname + u.search;
};

/** Uploads an attachment of `size` bytes the way the app does: asks for a link, PUTs it, completes it. */
async function upload(server: Server, cookie: string, id: string, size: number) {
  const asked = await post(server, cookie, '/api/files/uploads', { id, size, mimeType: 'application/pdf' });
  if (asked.status !== 200) return { status: asked.status, body: (await asked.json()) as Record<string, unknown>, key: '' };
  const { key, url } = (await asked.json()) as { key: string; url: string };
  const put = await server.request(pathOf(url), { method: 'PUT', body: new Uint8Array(size), headers: { 'Content-Type': 'application/pdf' } });
  expect(put.status).toBe(200);
  const done = await post(server, cookie, '/api/files/uploads/complete', { id });
  return { status: done.status, body: (await done.json()) as Record<string, unknown>, key };
}

async function mine(server: Server, cookie: string) {
  const res = await server.request('/api/plans/mine', { headers: { Cookie: cookie } });
  expect(res.status).toBe(200);
  return (await res.json()) as { plan: { id: string }; usage: { storage: { usedBytes: number; limitBytes: number } } };
}

describe("each plan's storage", () => {
  let server: Server;
  beforeAll(async () => {
    server = await createTestServer();
  });
  afterAll(async () => {
    await server.close();
  });

  it('is what the app is told, for every plan', async () => {
    for (const id of PLAN_IDS) {
      const user = await newUser(server);
      if (id !== 'free') await addSubscription(server.db, { userId: user.id, plan: id, source: 'grant', startsAt: new Date(Date.now() - DAY), endsAt: null });
      const { plan, usage } = await mine(server, user.cookie);
      expect(plan.id).toBe(id);
      expect(usage.storage).toEqual({ usedBytes: 0, limitBytes: STORAGE_MB[id] * MB });
    }
  });
});

describe('storage on a small plan', () => {
  let server: Server;
  beforeAll(async () => {
    server = await createTestServer();
    // Small versions of Free (1 MB) and Starter (2 MB), so small files fill them.
    await publishPlanVersion(server.db, 'free', { ...LAUNCH_PLANS.free, storageMb: 1 }, { by: 'test' });
    await publishPlanVersion(server.db, 'starter', { ...LAUNCH_PLANS.starter, storageMb: 2 }, { by: 'test' });
  });
  afterAll(async () => {
    await server.close();
  });

  it('refuses a file that does not fit, and says how much is left', async () => {
    const user = await newUser(server);
    expect((await upload(server, user.cookie, 'a', 600 * KB)).status).toBe(200);
    const refused = await upload(server, user.cookie, 'b', 600 * KB);
    expect(refused.status).toBe(413);
    expect(refused.body).toEqual({
      error: "This file needs 600 KB, but only 424 KB of your Free plan's 1 MB of file storage is left. Delete files you no longer need to make room.",
      code: 'storage_full',
      usedBytes: 600 * KB,
      limitBytes: MB,
    });
  });

  it('gives more room on a bigger plan; after moving down every file is kept, but nothing new until back under', async () => {
    const user = await newUser(server);
    const a = await upload(server, user.cookie, 'a', 600 * KB);
    const trial = await addSubscription(server.db, { userId: user.id, plan: 'starter', source: 'trial', startsAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + 6 * DAY) });
    const b = await upload(server, user.cookie, 'b', 600 * KB);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect((await mine(server, user.cookie)).usage.storage).toEqual({ usedBytes: 1_200 * KB, limitBytes: 2 * MB });

    // Back on Free (1 MB) with 1.2 MB stored.
    await server.db.update(subscriptions).set({ revokedAt: new Date().toISOString() }).where(eq(subscriptions.id, trial.id));
    const over = await upload(server, user.cookie, 'c', 100);
    expect(over.status).toBe(413);
    expect(over.body).toEqual({
      error:
        'Your files take up 1.2 MB, more than the 1 MB your Free plan includes, so nothing new can be stored. ' +
        'Everything you have is kept: delete files you no longer need to get back under 1 MB.',
      code: 'storage_full',
      usedBytes: 1_200 * KB,
      limitBytes: MB,
    });
    expect((await mine(server, user.cookie)).usage.storage).toEqual({ usedBytes: 1_200 * KB, limitBytes: MB });
    const kept = await post(server, user.cookie, '/api/files/download-urls', { keys: [a.key, b.key] });
    expect(Object.keys(((await kept.json()) as { urls: Record<string, string> }).urls).sort()).toEqual([a.key, b.key].sort());

    // Deleting an attachment in the app (it syncs as deleted) makes room again.
    const row = { id: 'b', card_id: 'c1', kind: 'file', name: 'b.pdf', remote_key: b.key, deleted_at: null as string | null };
    const sync = (data: typeof row, modifiedAt: string) => post(server, user.cookie, '/api/sync', { cursor: 0, changes: [{ table: 'attachments', id: 'b', data, modifiedAt }] });
    expect((await sync(row, '2026-12-09T10:00:00.000Z')).status).toBe(200);
    expect((await sync({ ...row, deleted_at: '2026-12-09T11:00:00.000Z' }, '2026-12-09T11:00:00.000Z')).status).toBe(200);
    expect((await mine(server, user.cookie)).usage.storage.usedBytes).toBe(600 * KB);
    expect((await upload(server, user.cookie, 'c', 300 * KB)).status).toBe(200);
  });

  it('checks again when an upload is finished, in case the plan got smaller meanwhile', async () => {
    const user = await newUser(server);
    const grant = await addSubscription(server.db, { userId: user.id, plan: 'starter', source: 'grant', startsAt: new Date(Date.now() - DAY), endsAt: null });
    const asked = await post(server, user.cookie, '/api/files/uploads', { id: 'late', size: 1_500 * KB, mimeType: 'application/pdf' });
    expect(asked.status).toBe(200);
    const { key, url } = (await asked.json()) as { key: string; url: string };
    expect((await server.request(pathOf(url), { method: 'PUT', body: new Uint8Array(1_500 * KB), headers: { 'Content-Type': 'application/pdf' } })).status).toBe(200);

    await server.db.update(subscriptions).set({ revokedAt: new Date().toISOString() }).where(eq(subscriptions.id, grant.id));
    const done = await post(server, user.cookie, '/api/files/uploads/complete', { id: 'late' });
    expect(done.status).toBe(413);
    expect(await done.json()).toMatchObject({ code: 'storage_full', usedBytes: 0, limitBytes: MB });
    expect(await server.storage.size(key)).toBeNull();
    expect((await mine(server, user.cookie)).usage.storage.usedBytes).toBe(0);
  });

  it("counts AI apps' images and the drawings imports keep against the same storage", async () => {
    const user = await newUser(server);
    expect((await upload(server, user.cookie, 'fill', MB - 2 * KB)).status).toBe(200);
    // A noisy picture, so its PNG is well over the 2 KB left.
    const png = await sharp({ create: { width: 120, height: 120, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 40 } } })
      .png()
      .toBuffer();
    const deps = { db: server.db, storage: server.storage, config: server.env.files };
    const later = new Date(Date.now() + DAY).toISOString();

    const refused = await storeImage(deps, user.id, { bytes: png, fileName: 'noise.png' }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ImageError);
    expect(refused).toMatchObject({ status: 413, message: expect.stringMatching(/of your Free plan's 1 MB of file storage is left/) });
    expect(await storeImportFile({ db: server.db, storage: server.storage }, user.id, new Uint8Array(4 * KB), 'image/jpeg', { expiresAt: later })).toBeNull();

    await addSubscription(server.db, { userId: user.id, plan: 'starter', source: 'grant', startsAt: new Date(Date.now() - DAY), endsAt: null });
    expect(await storeImage(deps, user.id, { bytes: png, fileName: 'noise.png' })).toMatchObject({ size: png.length });
    expect(await storeImportFile({ db: server.db, storage: server.storage }, user.id, new Uint8Array(4 * KB), 'image/jpeg', { expiresAt: later })).toMatchObject({
      key: expect.stringMatching(new RegExp(`^u/${user.id}/`)),
    });
  });

  it("checks a handwriting import's files against the plan when they are added and when they are uploaded", async () => {
    const user = await newUser(server);
    const grant = await addSubscription(server.db, { userId: user.id, plan: 'starter', source: 'grant', startsAt: new Date(Date.now() - DAY), endsAt: null });
    const importId = randomUUID();
    expect((await post(server, user.cookie, '/api/handwriting/imports', { id: importId })).status).toBe(200);

    // Too big for Starter's 2 MB from the start.
    const tooBig = await post(server, user.cookie, `/api/handwriting/imports/${importId}/files`, { id: randomUUID(), name: 'big.jpg', size: 2 * MB + 1, mimeType: 'image/jpeg' });
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toMatchObject({ code: 'storage_full', limitBytes: 2 * MB });

    // Fits in Starter when added, but the plan is Free's 1 MB by the time it is uploaded.
    const fileId = randomUUID();
    const added = await post(server, user.cookie, `/api/handwriting/imports/${importId}/files`, { id: fileId, name: 'page.jpg', size: 1_500 * KB, mimeType: 'image/jpeg' });
    expect(added.status).toBe(200);
    const { upload: link } = (await added.json()) as { upload: { key: string; url: string } };
    expect((await server.request(pathOf(link.url), { method: 'PUT', body: new Uint8Array(1_500 * KB), headers: { 'Content-Type': 'image/jpeg' } })).status).toBe(200);
    await server.db.update(subscriptions).set({ revokedAt: new Date().toISOString() }).where(eq(subscriptions.id, grant.id));
    const done = await post(server, user.cookie, `/api/handwriting/imports/${importId}/files/${fileId}/complete`);
    expect(done.status).toBe(413);
    expect(await done.json()).toMatchObject({ error: expect.stringMatching(/Free plan's 1 MB/), code: 'storage_full', limitBytes: MB });
    expect(await server.storage.size(link.key)).toBeNull();
  });
});

describe('storage settings and wording', () => {
  it('warns that FILE_QUOTA_MB does nothing any more', () => {
    const source = { NODE_ENV: 'test', FILE_QUOTA_MB: '1024' };
    expect(configWarnings(source, readEnv(source))).toEqual([expect.stringMatching(/^FILE_QUOTA_MB no longer does anything/)]);
    expect(configWarnings({ NODE_ENV: 'test' }, readEnv({ NODE_ENV: 'test' }))).toEqual([]);
  });

  it('writes sizes the way people read them', () => {
    expect([1, 350 * KB, 1_200 * KB, 1.5 * MB, 12.34 * MB, 100 * MB, 1_024 * MB, 10_240 * MB].map(sizeText)).toEqual([
      '1 KB',
      '350 KB',
      '1.2 MB',
      '1.5 MB',
      '12.3 MB',
      '100 MB',
      '1 GB',
      '10 GB',
    ]);
  });
});
