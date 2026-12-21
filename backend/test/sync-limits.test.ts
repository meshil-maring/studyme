import { randomBytes } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { readEnv } from '../src/env.ts';
import { createSyncLimits, growthOf, ROW_BYTES, storedBytes } from '../src/sync/limits.ts';
import type { Change, SyncResponse } from '../src/sync/sync.ts';
import { createTestServer } from './helpers.ts';

const KB = 1024;
const MB = 1024 * KB;

// Random text, so Postgres can't compress it away and the stored size is about its length.
const noise = (bytes: number) => randomBytes(Math.ceil((bytes * 3) / 4)).toString('base64').slice(0, bytes);

const deck = (id: string, description: string, modifiedAt = '2026-12-22T10:00:00.000Z', extra: Record<string, unknown> = {}): Change => ({
  table: 'decks',
  id,
  data: { id, name: id, description, deleted_at: null, ...extra },
  modifiedAt,
});

type Server = Awaited<ReturnType<typeof createTestServer>>;

function syncer(server: Server, cookie: string) {
  return (changes: Change[] = [], cursor = 0) =>
    server.request('/api/sync', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify({ cursor, changes }) });
}

describe('syncs a minute', () => {
  let server: Server;
  beforeAll(async () => {
    server = await createTestServer({ SYNC_PER_MINUTE: '3' });
  });
  afterAll(() => server.close());

  it('gives one account at most SYNC_PER_MINUTE syncs a minute, and says when to go on', async () => {
    const busy = syncer(server, (await server.signUp('busy-sync@example.com')).cookie);
    const calm = syncer(server, (await server.signUp('calm-sync@example.com')).cookie);
    for (let i = 0; i < 3; i++) expect((await busy()).status).toBe(200);
    const refused = await busy([deck('d1', 'kept on the device')]);
    expect(refused.status).toBe(429);
    const body = (await refused.json()) as { error: string; code: string; retryAfterSeconds: number };
    expect(body).toMatchObject({ code: 'sync_too_often', error: expect.stringMatching(/more than 3 times in a minute/) });
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
    expect(refused.headers.get('retry-after')).toBe(String(body.retryAfterSeconds));
    // The refused change wasn't saved: the device sends it again later.
    expect(((await (await calm()).json()) as SyncResponse).changes).toEqual([]);
    // Another account has its own minute.
    expect((await calm()).status).toBe(200);
  });

  it('lets an account sync again once the minute has passed', async () => {
    const limits = createSyncLimits({ perMinute: 2, maxBytes: 0 });
    const start = 1_000_000;
    expect(await limits.check(server.db, 'u1', [], start)).toBeNull();
    expect(await limits.check(server.db, 'u1', [], start + 1000)).toBeNull();
    expect(await limits.check(server.db, 'u1', [], start + 2000)).toMatchObject({ status: 429 });
    expect(await limits.check(server.db, 'u1', [], start + 61_000)).toBeNull();
  });
});

describe('synced data an account may hold', () => {
  let server: Server;
  beforeAll(async () => {
    server = await createTestServer({ SYNC_MAX_MB: '1' });
  });
  afterAll(() => server.close());

  it('reads the settings, with 0 for no limit', () => {
    expect(readEnv({ NODE_ENV: 'test' }).sync).toEqual({ perMinute: 120, maxBytes: 200 * MB });
    expect(readEnv({ NODE_ENV: 'test', SYNC_PER_MINUTE: '0', SYNC_MAX_MB: '0' }).sync).toEqual({ perMinute: 0, maxBytes: 0 });
    expect(readEnv({ NODE_ENV: 'test', SYNC_PER_MINUTE: 'lots', SYNC_MAX_MB: '-1' }).sync).toEqual({ perMinute: 120, maxBytes: 200 * MB });
  });

  it('refuses syncs that add more at the cap, but still takes edits, deletions and pulls', async () => {
    const { cookie, user } = await server.signUp('full-sync@example.com');
    const sync = syncer(server, cookie);
    const kept = [0, 1, 2, 3].map((i) => deck(`big${i}`, noise(220 * KB)));
    expect((await sync(kept)).status).toBe(200);
    expect(await storedBytes(server.db, user.id)).toBeGreaterThan(880 * KB);

    // A new row would take it over 1 MB.
    const refused = await sync([deck('more', noise(200 * KB))]);
    expect(refused.status).toBe(413);
    expect(await refused.json()).toMatchObject({
      code: 'sync_full',
      limitBytes: MB,
      usedBytes: expect.any(Number),
      error: expect.stringMatching(/the most one account can sync \(1 MB\)/),
    });
    // So does a row that grows.
    const grown = { ...kept[0], data: { ...kept[0].data, description: `${kept[0].data.description}${noise(200 * KB)}` }, modifiedAt: '2026-12-22T11:00:00.000Z' };
    expect((await sync([grown])).status).toBe(413);

    // An edit that keeps the size, a deletion and a pull still go through.
    const renamed = { ...kept[1], data: { ...kept[1].data, name: 'big1' }, modifiedAt: '2026-12-22T11:00:00.000Z' };
    expect((await sync([renamed])).status).toBe(200);
    const deleted = { ...kept[2], data: { ...kept[2].data, deleted_at: '2026-12-22T11:00:00.000Z' }, modifiedAt: '2026-12-22T11:00:00.000Z' };
    expect((await sync([deleted])).status).toBe(200);
    const pulled = await sync();
    expect(pulled.status).toBe(200);
    const ids = ((await pulled.json()) as SyncResponse).changes.map((c) => c.id).sort();
    expect(ids).toEqual(['big0', 'big1', 'big2', 'big3']);

    // Another account isn't held back by this one.
    const other = syncer(server, (await server.signUp('roomy-sync@example.com')).cookie);
    expect((await other([deck('more', noise(200 * KB))])).status).toBe(200);
  });

  it('lets a row near the cap grow, as long as the account stays under it', async () => {
    const { cookie } = await server.signUp('nearly-full@example.com');
    const sync = syncer(server, cookie);
    const kept = [0, 1, 2, 3].map((i) => deck(`big${i}`, noise(220 * KB)));
    expect((await sync(kept)).status).toBe(200);
    // Sends 230 KB, which looks like too much, but only 10 KB of it is new.
    const longer = { ...kept[3], data: { ...kept[3].data, description: `${kept[3].data.description}${noise(10 * KB)}` }, modifiedAt: '2026-12-22T11:00:00.000Z' };
    expect((await sync([longer])).status).toBe(200);
  });

  it('counts each stored row as its data plus ROW_BYTES', async () => {
    const { cookie, user } = await server.signUp('row-bytes@example.com');
    expect((await syncer(server, cookie)([deck('a', 'x'), deck('b', 'y'), deck('c', 'z')])).status).toBe(200);
    const [{ data }] = (await server.db.execute(sql`SELECT sum(pg_column_size(data)) AS data FROM synced_rows WHERE user_id = ${user.id}`))
      .rows as { data: string | number }[];
    expect(await storedBytes(server.db, user.id)).toBe(Number(data) + 3 * ROW_BYTES);
  });

  it('counts a row going in, a row growing, and an unchanged row the same way Postgres stores them', async () => {
    const { cookie, user } = await server.signUp('growth@example.com');
    const row = deck('d1', 'a description', '2026-12-22T10:00:00.000Z', { b: 1, a: 2 });
    expect((await syncer(server, cookie)([row])).status).toBe(200);

    expect(await growthOf(server.db, user.id, [])).toBe(0);
    // The same row, its keys in another order: nothing added.
    const reordered = { ...row, data: Object.fromEntries(Object.entries(row.data).reverse()) };
    expect(await growthOf(server.db, user.id, [reordered])).toBe(0);
    // A bit longer: just the difference.
    expect(await growthOf(server.db, user.id, [{ ...row, data: { ...row.data, description: 'a description!!' } }])).toBe(2);
    // Shorter: negative.
    expect(await growthOf(server.db, user.id, [{ ...row, data: { ...row.data, description: 'a' } }])).toBeLessThan(0);
    // A new row: all of it, plus ROW_BYTES.
    const fresh = deck('d2', 'x');
    const [{ n }] = (await server.db.execute(sql`SELECT octet_length(${JSON.stringify(fresh.data)}::jsonb::text) AS n`)).rows as { n: number }[];
    expect(await growthOf(server.db, user.id, [fresh])).toBe(Number(n) + ROW_BYTES);
    // Being deleted: its deleted_at time doesn't count, more than that does.
    const deleted = { ...row, data: { ...row.data, deleted_at: '2026-12-22T11:00:00.000Z' } };
    expect(await growthOf(server.db, user.id, [deleted])).toBe(0);
    expect(await growthOf(server.db, user.id, [{ ...deleted, data: { ...deleted.data, description: `a description${'x'.repeat(100)}` } }])).toBeGreaterThan(30);

    // Only a row going from live to deleted gets that leeway, not one deleted already.
    expect((await syncer(server, cookie)([{ ...deleted, modifiedAt: '2026-12-22T11:00:00.000Z' }])).status).toBe(200);
    const again = { ...deleted, data: { ...deleted.data, description: 'a description!!' } };
    expect(await growthOf(server.db, user.id, [again])).toBe(2);
  });

  it('caps nothing with SYNC_MAX_MB=0', async () => {
    const { user } = await server.signUp('no-cap@example.com');
    const limits = createSyncLimits({ perMinute: 0, maxBytes: 0 });
    expect(await limits.check(server.db, user.id, [deck('huge', noise(2 * MB))])).toBeNull();
  });

  it('measures again instead of going on refusing once an account is back under the cap', async () => {
    const { cookie, user } = await server.signUp('back-under@example.com');
    expect((await syncer(server, cookie)([0, 1, 2, 3].map((i) => deck(`big${i}`, noise(230 * KB))))).status).toBe(200);
    const limits = createSyncLimits({ perMinute: 0, maxBytes: MB });
    const more = [deck('more', noise(200 * KB))];
    const start = Date.now();
    expect(await limits.check(server.db, user.id, more, start)).toMatchObject({ status: 413 });

    // The account gets smaller some other way (an admin clean-up, say).
    await server.db.execute(sql`DELETE FROM synced_rows WHERE user_id = ${user.id} AND row_id IN ('big0', 'big1')`);
    expect(await limits.check(server.db, user.id, more, start + 30_000)).toMatchObject({ status: 413 });
    expect(await limits.check(server.db, user.id, more, start + 61_000)).toBeNull();
  });

  it('adds what was synced to the estimate, so a fast-growing account is measured again', async () => {
    const { user } = await server.signUp('estimate@example.com');
    const limits = createSyncLimits({ perMinute: 0, maxBytes: MB });
    const start = Date.now();
    const batch = [deck('a', noise(300 * KB))];
    expect(await limits.check(server.db, user.id, batch, start)).toBeNull();
    // Saved somewhere the estimate can see (the route calls saved() after each sync)…
    await server.db.execute(
      sql`INSERT INTO synced_rows (user_id, table_name, row_id, data, modified_at, rev)
          VALUES (${user.id}, 'decks', 'a', ${JSON.stringify({ blob: noise(800 * KB) })}::jsonb, now(), nextval('sync_rev'))`,
    );
    limits.saved(user.id, [deck('a', noise(800 * KB))]);
    // …so the next sync that would cross the cap is looked at properly within the same minute.
    expect(await limits.check(server.db, user.id, [deck('b', noise(300 * KB))], start + 1000)).toMatchObject({ status: 413 });
  });
});
