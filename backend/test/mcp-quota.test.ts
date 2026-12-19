import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { dayOf } from '../src/ai/usage.ts';
import { mcpAuditLog, mcpIdempotency, mcpUsage } from '../src/db/schema.ts';
import { KEY_STILL_RUNNING, KEY_USED_FOR_OTHER, READ_TOOLS, removeOldKeys } from '../src/mcp/quota.ts';
import type { PlanId } from '../src/plans/catalog.ts';
import { addSubscription } from '../src/plans/service.ts';
import { createTestServer } from './helpers.ts';
import { callTool, connect, mcp, registerClient, useServer } from './mcp-client.ts';

// The plans' daily MCP changes (src/mcp/quota.ts): which tools count, Free's 10 and Starter's 50, no
// daily limit from Plus up (but still the per-minute limit, and a flag on a busy paid day), changes that
// fail, bulk changes, two changes at once, the same change sent again with an idempotency_key, and the
// day starting at midnight India time.

/** Every tool, by whether it only reads (never counted) or changes something (counted). */
const READS = [
  'get_study_stats',
  'list_decks',
  'get_deck',
  'list_folders',
  'list_notes',
  'get_note',
  'get_note_part',
  'list_note_attachments',
  'get_user_learning_preferences',
  'generate_learning_path',
  'preview_learning_path',
  'get_learning_progress',
  'list_reminders',
];
const WRITES = [
  'create_deck',
  'add_cards',
  'update_deck',
  'delete_deck',
  'update_cards',
  'move_cards',
  'delete_cards',
  'create_note',
  'update_note',
  'edit_note_part',
  'move_notes',
  'delete_notes',
  'add_note_tab',
  'update_note_tab',
  'delete_note_tabs',
  'add_good_to_know',
  'upload_image',
  'attach_image_to_note',
  'create_note_with_images',
  'remove_note_attachment',
  'rename_folder',
  'move_folder',
  'delete_folder',
  'create_learning_path',
  'create_learning_schedule',
  'create_learning_exercises',
  'update_learning_path',
  'add_reminders',
  'update_reminders',
  'delete_reminders',
];

const LIMIT_MESSAGE = (limit: number, plan: string) =>
  new RegExp(
    `^Today's ${limit} changes from AI apps on the ${plan} plan are used up, so this change was not made\\. Reading still works, ` +
      'and changes can be made again after midnight India time \\(in \\d+ (h \\d+ )?min\\)\\.$',
  );

type Server = Awaited<ReturnType<typeof createTestServer>>;
let server: Server;
beforeAll(async () => {
  // The per-minute limits out of the way (one test puts them back), and a low flag so a busy day is quick to make.
  server = await createTestServer({ MCP_PER_MINUTE: '1000', MCP_WRITES_PER_MINUTE: '1000', MCP_FLAG_WRITES_PER_DAY: '12' });
  useServer(server);
});
afterAll(async () => {
  await server.close();
});

let made = 0;
/** A student on `plan` (Free unless given) with an AI app connected. */
async function student(plan: PlanId = 'free') {
  const { cookie, user } = await server.signUp(`quota-${++made}@example.com`);
  if (plan !== 'free') await addSubscription(server.db, { userId: user.id, plan, source: 'grant', startsAt: new Date(Date.now() - 60_000), endsAt: null });
  return { cookie, userId: user.id, token: await connect(cookie, await registerClient('Claude')) };
}

const makeDeck = (token: string, name: string, extra: Record<string, unknown> = {}) =>
  callTool(token, 'create_deck', { name, cards: [{ front: 'Q', back: 'A' }], ...extra });

/** As if the student's AI apps had already made `writes` changes today. */
async function setToday(userId: string, writes: number) {
  await server.db
    .insert(mcpUsage)
    .values({ userId, day: dayOf(new Date()), writes })
    .onConflictDoUpdate({ target: [mcpUsage.userId, mcpUsage.day], set: { writes } });
}

async function today(cookie: string) {
  const res = await server.request('/api/plans/mine', { headers: { Cookie: cookie } });
  return ((await res.json()) as { usage: { mcp: { writesToday: number; limit: number | null; resetsAt: string } } }).usage.mcp;
}

const deckNames = async (token: string) => ((await callTool(token, 'list_decks')).data as { name: string }[]).map((d) => d.name);

/** Runs `inside` while the database refuses every `op` on `table`, as if it had a problem. Returns what was logged as an error meanwhile. */
async function whileRefused(table: 'mcp_usage' | 'mcp_idempotency', op: 'INSERT' | 'UPDATE', inside: () => Promise<void>) {
  await server.db.execute(
    sql.raw(`CREATE OR REPLACE FUNCTION test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused for a test'; END $$`),
  );
  await server.db.execute(sql.raw(`CREATE TRIGGER test_refuse BEFORE ${op} ON ${table} FOR EACH ROW EXECUTE FUNCTION test_refuse()`));
  const logged: string[] = [];
  const errors = vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
    logged.push(parts.map(String).join(' '));
  });
  try {
    await inside();
  } finally {
    errors.mockRestore();
    await server.db.execute(sql.raw(`DROP TRIGGER test_refuse ON ${table}`));
  }
  return logged;
}

describe('which tools count', () => {
  it('counts every tool that changes something, and none that only reads', async () => {
    const { token } = await student();
    const res = await mcp(token, 'tools/list');
    const tools = ((await res.json()) as { result: { tools: { name: string; annotations?: { readOnlyHint?: boolean }; inputSchema: { properties?: Record<string, unknown> } }[] } }).result.tools;

    expect(tools.map((t) => t.name).sort()).toEqual([...READS, ...WRITES].sort());
    expect([...READ_TOOLS].sort()).toEqual([...READS].sort());
    for (const tool of tools) {
      const reads = READS.includes(tool.name);
      expect(tool.annotations?.readOnlyHint === true, tool.name).toBe(reads);
      // Only changes take an idempotency_key.
      expect('idempotency_key' in (tool.inputSchema.properties ?? {}), tool.name).toBe(!reads);
    }
  });
});

describe('Free: 10 changes a day', () => {
  it('makes 10 changes, then refuses the 11th and says why, while reading still works', async () => {
    const { token, cookie, userId } = await student();
    for (let i = 1; i <= 10; i++) expect((await makeDeck(token, `Deck ${i}`)).isError).toBe(false);

    const refused = await makeDeck(token, 'Deck 11');
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(LIMIT_MESSAGE(10, 'Free'));
    expect(await deckNames(token)).toHaveLength(10);
    const usage = await today(cookie);
    expect([usage.writesToday, usage.limit]).toEqual([10, 10]);
    expect(Date.parse(usage.resetsAt)).toBeGreaterThan(Date.now());

    const log = await server.db
      .select({ status: mcpAuditLog.status, detail: mcpAuditLog.detail })
      .from(mcpAuditLog)
      .where(and(eq(mcpAuditLog.userId, userId), eq(mcpAuditLog.status, 'refused')));
    expect(log).toEqual([{ status: 'refused', detail: { reason: 'daily_limit' } }]);
  });

  it('starts again at midnight India time', async () => {
    const { token, cookie, userId } = await student();
    await setToday(userId, 10);
    expect((await makeDeck(token, 'Too many')).isError).toBe(true);

    // The 10 were yesterday's.
    const yesterday = dayOf(new Date(Date.now() - 86_400_000));
    await server.db.update(mcpUsage).set({ day: yesterday }).where(and(eq(mcpUsage.userId, userId), eq(mcpUsage.day, dayOf(new Date()))));
    expect((await makeDeck(token, 'A new day')).isError).toBe(false);
    expect((await today(cookie)).writesToday).toBe(1);
  });

  it('does not count a change that fails', async () => {
    const { token, cookie } = await student();
    for (let i = 0; i < 3; i++) {
      const failed = await callTool(token, 'update_deck', { deck_id: 'nope', name: 'X' });
      expect(failed.isError).toBe(true);
    }
    expect((await today(cookie)).writesToday).toBe(0);
    expect((await makeDeck(token, 'Works')).isError).toBe(false);
    expect((await today(cookie)).writesToday).toBe(1);
  });

  it('counts a bulk change once, however many records it touches', async () => {
    const { token, cookie } = await student();
    const { deckId } = (await makeDeck(token, 'Big')).data as { deckId: string };
    const cards = Array.from({ length: 150 }, (_, i) => ({ front: `Q${i}`, back: `A${i}` }));
    expect((await callTool(token, 'add_cards', { deck_id: deckId, cards })).data).toMatchObject({ cardsAdded: 150 });
    expect((await today(cookie)).writesToday).toBe(2);

    const ids = ((await callTool(token, 'get_deck', { deck_id: deckId })).data as { cards: { id: string }[] }).cards.map((c) => c.id);
    expect(ids).toHaveLength(151);
    expect((await callTool(token, 'delete_cards', { card_ids: ids.slice(0, 150) })).isError).toBe(false);
    expect((await today(cookie)).writesToday).toBe(3);
  });

  it('never lets two changes at once both take the last one', async () => {
    const { token, cookie, userId } = await student();
    await setToday(userId, 9);
    const both = await Promise.all([makeDeck(token, 'First'), makeDeck(token, 'Second')]);
    expect(both.map((r) => r.isError).sort()).toEqual([false, true]);
    expect((await today(cookie)).writesToday).toBe(10);
    expect(await deckNames(token)).toHaveLength(1);
  });
});

describe('the same change sent again with an idempotency_key', () => {
  it('is made once and counted once, and gets the first answer back', async () => {
    const { token, cookie, userId } = await student();
    const first = await makeDeck(token, 'Biology', { idempotency_key: 'deck-biology-1' });
    const again = await makeDeck(token, 'Biology', { idempotency_key: 'deck-biology-1' });
    expect(first.isError).toBe(false);
    expect(again.text).toBe(first.text);
    expect(await deckNames(token)).toEqual(['Biology']);
    expect((await today(cookie)).writesToday).toBe(1);

    const log = await server.db
      .select({ status: mcpAuditLog.status, detail: mcpAuditLog.detail })
      .from(mcpAuditLog)
      .where(and(eq(mcpAuditLog.userId, userId), eq(mcpAuditLog.tool, 'create_deck')))
      .orderBy(mcpAuditLog.id);
    expect(log.map((l) => [l.status, (l.detail as { replayed?: boolean } | null)?.replayed ?? false])).toEqual([
      ['ok', false],
      ['ok', true],
    ]);
  });

  it('is refused for a different change, without counting it', async () => {
    const { token, cookie } = await student();
    expect((await makeDeck(token, 'Chemistry', { idempotency_key: 'k-2' })).isError).toBe(false);
    const other = await makeDeck(token, 'Physics', { idempotency_key: 'k-2' });
    expect([other.isError, other.text]).toEqual([true, KEY_USED_FOR_OTHER]);
    const otherTool = await callTool(token, 'update_deck', { deck_id: 'nope', name: 'X', idempotency_key: 'k-2' });
    expect([otherTool.isError, otherTool.text]).toEqual([true, KEY_USED_FOR_OTHER]);
    expect(await deckNames(token)).toEqual(['Chemistry']);
    expect((await today(cookie)).writesToday).toBe(1);
  });

  it('runs again when the first try failed', async () => {
    const { token, cookie } = await student();
    const tries = [
      await callTool(token, 'update_deck', { deck_id: 'nope', name: 'X', idempotency_key: 'k-3' }),
      await callTool(token, 'update_deck', { deck_id: 'nope', name: 'X', idempotency_key: 'k-3' }),
    ];
    // Both really ran (the tool's own error each time), and neither counted.
    expect(tries.map((t) => [t.isError, t.text === tries[0].text])).toEqual([
      [true, true],
      [true, true],
    ]);
    expect(tries[0].text).not.toBe(KEY_USED_FOR_OTHER);
    expect((await today(cookie)).writesToday).toBe(0);
  });

  it('lets the key go when the change fails before it is made', async () => {
    const { token, cookie } = await student();
    await whileRefused('mcp_usage', 'INSERT', async () => {
      expect((await makeDeck(token, 'Geography', { idempotency_key: 'k-8' })).isError).toBe(true);
    });
    // Sent again once the database is back, it runs instead of being told it is still being made.
    expect((await makeDeck(token, 'Geography', { idempotency_key: 'k-8' })).isError).toBe(false);
    expect(await deckNames(token)).toEqual(['Geography']);
    expect((await today(cookie)).writesToday).toBe(1);
  });

  it('keeps a change that was made when its answer cannot be saved, and does not make it twice', async () => {
    const { token, cookie } = await student();
    const logged = await whileRefused('mcp_idempotency', 'UPDATE', async () => {
      expect((await makeDeck(token, 'History', { idempotency_key: 'k-9' })).isError).toBe(false);
      const again = await makeDeck(token, 'History', { idempotency_key: 'k-9' });
      expect([again.isError, again.text]).toEqual([true, KEY_STILL_RUNNING]);
    });
    expect(logged.some((line) => line.startsWith('MCP: a change was made, but its answer or the review flag could not be saved:'))).toBe(true);
    expect(await deckNames(token)).toEqual(['History']);
    expect((await today(cookie)).writesToday).toBe(1);
  });

  it("gets its first answer back even when the day's changes are used up", async () => {
    const { token, cookie, userId } = await student();
    await setToday(userId, 9);
    const tenth = await makeDeck(token, 'Last one', { idempotency_key: 'k-5' });
    expect(tenth.isError).toBe(false);
    expect((await makeDeck(token, 'Last one', { idempotency_key: 'k-5' })).text).toBe(tenth.text);
    expect((await makeDeck(token, 'One more', { idempotency_key: 'k-6' })).text).toMatch(LIMIT_MESSAGE(10, 'Free'));
    expect((await today(cookie)).writesToday).toBe(10);
    // The refused change didn't keep its key: tomorrow it can run.
    expect(await server.db.select().from(mcpIdempotency).where(and(eq(mcpIdempotency.userId, userId), eq(mcpIdempotency.key, 'k-6')))).toEqual([]);
  });

  it('keeps a key for a day, and each user has their own', async () => {
    const one = await student();
    const two = await student();
    expect((await makeDeck(one.token, 'Mine', { idempotency_key: 'shared-key' })).isError).toBe(false);
    expect((await makeDeck(two.token, 'Mine too', { idempotency_key: 'shared-key' })).isError).toBe(false);
    expect([await deckNames(one.token), await deckNames(two.token)]).toEqual([['Mine'], ['Mine too']]);

    // A day later the key is free again: the same call makes a second deck.
    const dayAgo = new Date(Date.now() - 25 * 3_600_000).toISOString();
    await server.db.update(mcpIdempotency).set({ createdAt: dayAgo }).where(eq(mcpIdempotency.userId, one.userId));
    expect((await makeDeck(one.token, 'Mine', { idempotency_key: 'shared-key' })).isError).toBe(false);
    expect(await deckNames(one.token)).toEqual(['Mine', 'Mine']);

    // The hourly sweep removes keys older than a day.
    await server.db.update(mcpIdempotency).set({ createdAt: dayAgo }).where(eq(mcpIdempotency.userId, two.userId));
    expect(await removeOldKeys(server.db)).toBeGreaterThanOrEqual(1);
    expect(await server.db.select().from(mcpIdempotency).where(eq(mcpIdempotency.userId, two.userId))).toEqual([]);
  });
});

describe('Starter: 50 changes a day', () => {
  it('makes the 50th change and refuses the 51st', async () => {
    const { token, cookie, userId } = await student('starter');
    await setToday(userId, 49);
    expect((await makeDeck(token, 'Fiftieth')).isError).toBe(false);
    expect((await makeDeck(token, 'Fifty-first')).text).toMatch(LIMIT_MESSAGE(50, 'Starter'));
    expect(await today(cookie)).toMatchObject({ writesToday: 50, limit: 50 });
  });
});

describe('Plus, Pro and Pro Max: no daily limit', () => {
  it('never refuses a change for the day, but still counts them', async () => {
    for (const plan of ['plus', 'pro', 'pro_max'] as const) {
      const { token, cookie, userId } = await student(plan);
      await setToday(userId, 1_000);
      expect((await makeDeck(token, `${plan} deck`)).isError, plan).toBe(false);
      expect(await today(cookie)).toMatchObject({ writesToday: 1_001, limit: null });
    }
  });

  it('flags a paid day with more changes than MCP_FLAG_WRITES_PER_DAY for review, without blocking', async () => {
    const { token, userId } = await student('plus');
    const flagged = async () =>
      (await server.db.select({ flaggedAt: mcpUsage.flaggedAt }).from(mcpUsage).where(eq(mcpUsage.userId, userId)))[0]?.flaggedAt ?? null;
    await setToday(userId, 11);
    expect((await makeDeck(token, 'Twelfth')).isError).toBe(false);
    expect(await flagged()).toBeNull();
    expect((await makeDeck(token, 'Thirteenth')).isError).toBe(false);
    expect(await flagged()).not.toBeNull();
    expect((await makeDeck(token, 'Fourteenth')).isError).toBe(false);
  });

  it('keeps the per-minute limit on changes', async () => {
    const limited = await createTestServer({ MCP_PER_MINUTE: '1000', MCP_WRITES_PER_MINUTE: '2' });
    useServer(limited);
    try {
      const { cookie, user } = await limited.signUp('quota-per-minute@example.com');
      await addSubscription(limited.db, { userId: user.id, plan: 'pro_max', source: 'grant', startsAt: new Date(Date.now() - 60_000), endsAt: null });
      const token = await connect(cookie, await registerClient('Claude'));
      for (const name of ['One', 'Two']) expect((await makeDeck(token, name)).isError).toBe(false);
      const third = await mcp(token, 'tools/call', { name: 'create_deck', arguments: { name: 'Three', cards: [{ front: 'Q', back: 'A' }] } });
      expect(third.status).toBe(429);
      expect(await third.text()).toMatch(/Too many changes/);
    } finally {
      useServer(server);
      await limited.close();
    }
  });
});
