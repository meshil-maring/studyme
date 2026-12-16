import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { adsOf, grantReward } from '../src/ads/service.ts';
import { balanceOf, charge } from '../src/ai/credits.ts';
import type { PlayClient } from '../src/billing/google.ts';
import { account, accountAuditLog, accountMembers, files, session, subscriptions, syncedRows, user } from '../src/db/schema.ts';
import { createMailer, refusedForGood } from '../src/email.ts';
import { readEnv } from '../src/env.ts';
import { usedBytes } from '../src/files/quota.ts';
import { countWrite, writesToday } from '../src/mcp/quota.ts';
import { ADDED_USER_DOMAIN } from '../src/members/household.ts';
import { keepParentAlive } from '../src/members/switch.ts';
import type { PlanId } from '../src/plans/catalog.ts';
import { addSubscription, endSubscription } from '../src/plans/service.ts';
import { startMissingTrials } from '../src/plans/trial.ts';
import type { Change, SyncResponse } from '../src/sync/sync.ts';
import { createTestServer } from './helpers.ts';

// Users on one plan (src/members): a Pro or Pro Max account adds people, each with notes and study history
// of their own, who share its plan, AI credits and storage. A device signs in as the main account and switches
// between them; an added user has no email, password or sign-in of its own.

type Server = Awaited<ReturnType<typeof createTestServer>>;
type Json = Record<string, any>;

const PASSWORD = 'correct-horse-battery';

/** The Cookie header after a response: the cookies it sets replace those of the same name, as a browser keeps them. */
function keep(jar: string, res: Response): string {
  const cookies = new Map(jar.split('; ').filter(Boolean).map((c) => [c.slice(0, c.indexOf('=')), c] as const));
  for (const set of res.headers.getSetCookie()) {
    const pair = set.split(';')[0];
    const name = pair.slice(0, pair.indexOf('='));
    if (/max-age=0\b/i.test(set) || pair.endsWith('=')) cookies.delete(name);
    else cookies.set(name, pair);
  }
  return [...cookies.values()].join('; ');
}

function client(server: Server) {
  async function call(path: string, { method = 'GET', cookie = '', body }: { method?: string; cookie?: string; body?: unknown } = {}) {
    const res = await server.request(path, {
      method,
      headers: cookie ? { Cookie: cookie } : {},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as Json | null, res };
  }

  /** A main account on `plan` (given, from a minute ago), signed in on a device. */
  async function mainAccount(email: string, plan: PlanId | null = 'pro') {
    const { cookie, user: made } = await server.signUp(email, PASSWORD);
    if (plan && plan !== 'free') {
      await addSubscription(server.db, { userId: made.id, plan, source: 'grant', startsAt: new Date(Date.now() - 60_000), endsAt: null });
    }
    return { id: made.id, name: email.split('@')[0], cookie };
  }

  async function add(cookie: string, name: string): Promise<string> {
    const res = await call('/api/members', { method: 'POST', cookie, body: { name } });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json!.added as string;
  }

  /** Switches the device with `cookie` to `userId`, and gives its cookie after. */
  async function switchTo(cookie: string, userId: string) {
    const res = await call('/api/auth/members/switch', { method: 'POST', cookie, body: { userId } });
    return { ...res, cookie: keep(cookie, res.res) };
  }

  /** The session the cookie is for: { session, user }, or null. */
  const sessionOf = async (cookie: string) => (await call('/api/auth/get-session', { cookie })).json as Json | null;

  async function sync(cookie: string, changes: Change[] = []) {
    const res = await call('/api/sync', { method: 'POST', cookie, body: { cursor: 0, changes } });
    expect(res.status).toBe(200);
    return res.json as unknown as SyncResponse;
  }

  return { call, mainAccount, add, switchTo, sessionOf, sync };
}

const deck = (id: string, name: string): Change => ({ table: 'decks', id, data: { id, name, description: '' }, modifiedAt: new Date().toISOString() });

describe('users on one plan', () => {
  let server: Server;
  let api: ReturnType<typeof client>;
  beforeAll(async () => {
    server = await createTestServer();
    api = client(server);
  });
  afterAll(() => server.close());

  it("can't be added on a plan for one person, and it says which plans are for more", async () => {
    const main = await api.mainAccount('solo@example.com', null);
    const view = await api.call('/api/members', { cookie: main.cookie });
    expect(view.status).toBe(200);
    expect(view.json).toMatchObject({
      users: [{ id: main.id, name: 'solo', main: true, you: true, avatarUrl: null }],
      plan: { name: 'Free', maxUsers: 1 },
      manage: true,
      canAdd: false,
      addProblem: 'Adding users is part of Pro and Pro Max. This account is on Free.',
    });
    const refused = await api.call('/api/members', { method: 'POST', cookie: main.cookie, body: { name: 'Alex' } });
    expect(refused.status).toBe(403);
    expect(refused.json).toMatchObject({ code: 'plan_locked' });
    expect(await server.db.select().from(accountMembers).where(eq(accountMembers.ownerId, main.id))).toHaveLength(0);
  });

  it('are up to 3 people on Pro and 5 on Pro Max, the main account included', async () => {
    const pro = await api.mainAccount('pro-room@example.com', 'pro');
    await api.add(pro.cookie, 'Alex');
    await api.add(pro.cookie, 'Sam');
    const full = await api.call('/api/members', { cookie: pro.cookie });
    expect(full.json!.users.map((u: Json) => u.name)).toEqual(['pro-room', 'Alex', 'Sam']);
    expect(full.json).toMatchObject({ plan: { name: 'Pro', maxUsers: 3 }, canAdd: false });
    expect(full.json!.addProblem).toBe('Pro is for up to 3 people, the main account included. Remove a user to add someone else.');
    const refused = await api.call('/api/members', { method: 'POST', cookie: pro.cookie, body: { name: 'Kim' } });
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: 'plan_full' });

    const max = await api.mainAccount('max-room@example.com', 'pro_max');
    for (const name of ['Ann', 'Ben', 'Cal', 'Dev']) await api.add(max.cookie, name);
    expect((await api.call('/api/members', { method: 'POST', cookie: max.cookie, body: { name: 'Eve' } })).status).toBe(409);
  });

  it("aren't added twice by name, nor with a name the account rules refuse", async () => {
    const main = await api.mainAccount('names@example.com', 'pro_max');
    await api.add(main.cookie, 'Alex');
    const twice = await api.call('/api/members', { method: 'POST', cookie: main.cookie, body: { name: 'ALEX' } });
    expect(twice.status).toBe(409);
    expect(twice.json).toMatchObject({ code: 'name_taken' });
    // The main account's name counts too.
    expect((await api.call('/api/members', { method: 'POST', cookie: main.cookie, body: { name: 'names' } })).json).toMatchObject({ code: 'name_taken' });
    expect((await api.call('/api/members', { method: 'POST', cookie: main.cookie, body: { name: 'A' } })).status).toBe(400);
    expect((await api.call('/api/members', { method: 'POST', cookie: main.cookie, body: {} })).status).toBe(400);
  });

  it('are accounts with no email, password or sign-in of their own, and no trial', async () => {
    const main = await api.mainAccount('made@example.com', 'pro');
    const id = await api.add(main.cookie, 'Alex');
    const [row] = await server.db.select().from(user).where(eq(user.id, id));
    expect(row).toMatchObject({ name: 'Alex', email: `${id}@${ADDED_USER_DOMAIN}`, emailVerified: false });
    expect(await server.db.select().from(account).where(eq(account.userId, id))).toHaveLength(0);
    expect(await server.db.select().from(accountMembers).where(eq(accountMembers.memberId, id))).toEqual([
      expect.objectContaining({ memberId: id, ownerId: main.id }),
    ]);
    expect(await server.db.select().from(subscriptions).where(eq(subscriptions.userId, id))).toHaveLength(0);
    const events = await server.db.select().from(accountAuditLog).where(eq(accountAuditLog.userId, main.id));
    expect(events.map((e) => e.event)).toContain('members.added');
  });

  it('only the main account adds, renames and removes them', async () => {
    const main = await api.mainAccount('boss-only@example.com', 'pro');
    const alex = await api.add(main.cookie, 'Alex');
    const sam = await api.add(main.cookie, 'Sam');
    const asAlex = (await api.switchTo(main.cookie, alex)).cookie;
    const view = await api.call('/api/members', { cookie: asAlex });
    expect(view.json).toMatchObject({ manage: false, canAdd: false, addProblem: 'Only the main account can add, rename or remove users. Switch to it first.' });
    expect(view.json!.users.map((u: Json) => [u.name, u.main, u.you])).toEqual([
      ['boss-only', true, false],
      ['Alex', false, true],
      ['Sam', false, false],
    ]);
    for (const [method, path, body] of [
      ['POST', '/api/members', { name: 'Kim' }],
      ['PATCH', `/api/members/${sam}`, { name: 'Samuel' }],
      ['DELETE', `/api/members/${sam}`, undefined],
    ] as const) {
      const res = await api.call(path, { method, cookie: asAlex, body });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.json).toMatchObject({ code: 'main_only' });
    }
    // Someone else's user isn't the main account's to change.
    const other = await api.mainAccount('someone-else@example.com', 'pro');
    const theirs = await api.add(other.cookie, 'Zed');
    expect((await api.call(`/api/members/${theirs}`, { method: 'PATCH', cookie: main.cookie, body: { name: 'Mine' } })).status).toBe(404);
    expect((await api.call(`/api/members/${theirs}`, { method: 'DELETE', cookie: main.cookie })).status).toBe(404);
    expect((await api.call(`/api/members/${main.id}`, { method: 'DELETE', cookie: main.cookie })).status).toBe(404);

    const renamed = await api.call(`/api/members/${sam}`, { method: 'PATCH', cookie: main.cookie, body: { name: 'Samuel' } });
    expect(renamed.status).toBe(200);
    expect(renamed.json!.users.map((u: Json) => u.name)).toEqual(['boss-only', 'Alex', 'Samuel']);
  });
});

describe('switching user on a device', () => {
  let server: Server;
  let api: ReturnType<typeof client>;
  beforeAll(async () => {
    server = await createTestServer();
    api = client(server);
  });
  afterAll(() => server.close());

  it("goes from the main account to an added user, between added users, and back to the main account's own sign-in", async () => {
    const main = await api.mainAccount('family@example.com', 'pro');
    const alex = await api.add(main.cookie, 'Alex');
    const sam = await api.add(main.cookie, 'Sam');
    const root = (await api.sessionOf(main.cookie))!.session;

    const toAlex = await api.switchTo(main.cookie, alex);
    expect(toAlex.status).toBe(200);
    expect(toAlex.json).toEqual({ user: { id: alex, name: 'Alex' } });
    const asAlex = (await api.sessionOf(toAlex.cookie))!;
    expect(asAlex.user.id).toBe(alex);
    expect(asAlex.session.parentSessionId).toBe(root.id);
    // The main account's sign-in on the device is left as it was.
    expect((await api.sessionOf(main.cookie))!.session).toMatchObject({ id: root.id, createdAt: root.createdAt });

    const toSam = await api.switchTo(toAlex.cookie, sam);
    expect(toSam.status).toBe(200);
    expect((await api.sessionOf(toSam.cookie))!.session).toMatchObject({ userId: sam, parentSessionId: root.id });
    // Alex's session on the device has ended.
    expect(await api.sessionOf(toAlex.cookie)).toBeNull();

    const back = await api.switchTo(toSam.cookie, main.id);
    expect(back.status).toBe(200);
    expect(back.json).toEqual({ user: { id: main.id, name: 'family' } });
    const restored = (await api.sessionOf(back.cookie))!.session;
    expect(restored).toMatchObject({ id: root.id, createdAt: root.createdAt, userId: main.id });
    expect(await api.sessionOf(toSam.cookie)).toBeNull();
    expect(await server.db.select().from(session).where(eq(session.userId, sam))).toHaveLength(0);

    // Switching to oneself changes nothing.
    const same = await api.switchTo(back.cookie, main.id);
    expect(same.status).toBe(200);
    expect((await api.sessionOf(same.cookie))!.session.id).toBe(root.id);
  });

  it("only reaches the users on the device's plan", async () => {
    const main = await api.mainAccount('ours@example.com', 'pro');
    await api.add(main.cookie, 'Alex');
    const other = await api.mainAccount('theirs@example.com', 'pro');
    const zed = await api.add(other.cookie, 'Zed');
    for (const target of [zed, other.id, 'no-such-user']) {
      const res = await api.switchTo(main.cookie, target);
      expect(res.status, target).toBe(404);
      expect(res.json).toMatchObject({ code: 'NOT_ON_PLAN' });
      expect(res.res.headers.getSetCookie()).toEqual([]);
    }
    expect((await api.switchTo('', zed)).status).toBe(401);
  });

  it("needs the main account's sign-in: an added user signed in some other way can't switch", async () => {
    const main = await api.mainAccount('rooted@example.com', 'pro');
    const alex = await api.add(main.cookie, 'Alex');
    const sam = await api.add(main.cookie, 'Sam');
    // A session for Alex with no main account's session over it (none is ever made, but if one were).
    const asAlex = (await api.switchTo(main.cookie, alex)).cookie;
    const alexSession = (await api.sessionOf(asAlex))!.session;
    await server.db.update(session).set({ parentSessionId: null }).where(eq(session.id, alexSession.id));
    const res = await api.switchTo(asAlex, sam);
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: 'SIGN_IN_MAIN' });
  });

  it("says so when the main account's sign-in has ended, instead of switching back", async () => {
    const main = await api.mainAccount('expired-root@example.com', 'pro');
    const alex = await api.add(main.cookie, 'Alex');
    const root = (await api.sessionOf(main.cookie))!.session;
    const asAlex = (await api.switchTo(main.cookie, alex)).cookie;
    await server.db.update(session).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(session.id, root.id));
    const res = await api.switchTo(asAlex, main.id);
    expect(res.status).toBe(401);
    expect(res.json).toMatchObject({ code: 'MAIN_SIGNED_OUT' });
  });

  it('signs the device out when an added user signs out', async () => {
    const main = await api.mainAccount('sign-out@example.com', 'pro');
    const alex = await api.add(main.cookie, 'Alex');
    const asAlex = (await api.switchTo(main.cookie, alex)).cookie;
    const out = await api.call('/api/auth/sign-out', { method: 'POST', cookie: asAlex, body: {} });
    expect(out.status).toBe(200);
    expect(await api.sessionOf(asAlex)).toBeNull();
    expect(await api.sessionOf(main.cookie)).toBeNull();
    expect(await server.db.select().from(session).where(eq(session.userId, main.id))).toHaveLength(0);
  });

  it("ends an added user's session when the main account signs that device out from another one", async () => {
    const main = await api.mainAccount('two-devices@example.com', 'pro');
    const alex = await api.add(main.cookie, 'Alex');
    const root = (await api.sessionOf(main.cookie))!.session;
    const asAlex = (await api.switchTo(main.cookie, alex)).cookie;

    const signIn = await api.call('/api/auth/sign-in/email', { method: 'POST', body: { email: 'two-devices@example.com', password: PASSWORD } });
    const otherDevice = keep('', signIn.res);
    const devices = await api.call('/api/account/sessions', { cookie: otherDevice });
    expect(devices.json!.sessions.map((s: Json) => s.id)).toContain(root.id);
    expect((await api.call(`/api/account/sessions/${root.id}`, { method: 'DELETE', cookie: otherDevice })).status).toBe(200);
    expect(await api.sessionOf(asAlex)).toBeNull();
    expect(await server.db.select().from(session).where(eq(session.userId, alex))).toHaveLength(0);
  });

  it("keeps the main account's sign-in alive while an added user's session is", async () => {
    const main = await api.mainAccount('alive@example.com', 'pro');
    const alex = await api.add(main.cookie, 'Alex');
    const root = (await api.sessionOf(main.cookie))!.session;
    const child = (await api.sessionOf((await api.switchTo(main.cookie, alex)).cookie))!.session;
    const soon = new Date(Date.now() + 60 * 60_000);
    const later = new Date(Date.now() + 7 * 86_400_000);
    await server.db.update(session).set({ expiresAt: soon }).where(eq(session.id, root.id));
    await server.db.update(session).set({ expiresAt: later }).where(eq(session.id, child.id));
    await keepParentAlive(server.db, child.id);
    const [kept] = await server.db.select({ expiresAt: session.expiresAt }).from(session).where(eq(session.id, root.id));
    expect(kept.expiresAt.getTime()).toBe(later.getTime());
    // Never shortened.
    await server.db.update(session).set({ expiresAt: soon }).where(eq(session.id, child.id));
    await keepParentAlive(server.db, child.id);
    const [still] = await server.db.select({ expiresAt: session.expiresAt }).from(session).where(eq(session.id, root.id));
    expect(still.expiresAt.getTime()).toBe(later.getTime());
    // The main account's own session has no parent: nothing to do.
    await keepParentAlive(server.db, root.id);
  });
});

describe('an added user', () => {
  let server: Server;
  let api: ReturnType<typeof client>;
  let main: Awaited<ReturnType<ReturnType<typeof client>['mainAccount']>>;
  let alex: string;
  let asAlex: string;
  beforeAll(async () => {
    server = await createTestServer();
    api = client(server);
    main = await api.mainAccount('holder@example.com', 'pro');
    alex = await api.add(main.cookie, 'Alex');
    asAlex = (await api.switchTo(main.cookie, alex)).cookie;
  });
  afterAll(() => server.close());

  it("has the main account's plan, and says whose it is", async () => {
    const mine = await api.call('/api/plans/mine', { cookie: asAlex });
    expect(mine.status).toBe(200);
    expect(mine.json).toMatchObject({ plan: { id: 'pro', maxUsers: 3 }, source: 'grant', sharedBy: { id: main.id, name: 'holder' } });
    expect((await api.call('/api/plans/mine', { cookie: main.cookie })).json).toMatchObject({ plan: { id: 'pro' }, sharedBy: null });
    const profile = await api.call('/api/account/profile', { cookie: asAlex });
    expect(profile.json).toMatchObject({ id: alex, name: 'Alex', addedBy: { id: main.id, name: 'holder' } });
    expect((await api.call('/api/account/profile', { cookie: main.cookie })).json).toMatchObject({ addedBy: null });
  });

  it("uses the plan's one pool of AI credits, storage and AI apps' changes", async () => {
    const before = await balanceOf(server.db, main.id);
    expect(await balanceOf(server.db, alex)).toEqual(before);
    const charged = await charge(server.db, { userId: alex, action: 'test', model: 'test-model', credits: 5 });
    expect(charged.kind).toBe('charged');
    expect((await balanceOf(server.db, main.id)).left).toBe(before.left - 5);
    expect((await balanceOf(server.db, alex)).left).toBe(before.left - 5);

    await server.db.insert(files).values({ key: `${alex}/a.png`, userId: alex, size: 1000, mimeType: 'image/png', uploadedAt: new Date().toISOString() });
    await server.db.insert(files).values({ key: `${main.id}/b.png`, userId: main.id, size: 500, mimeType: 'image/png', uploadedAt: new Date().toISOString() });
    expect(await usedBytes(server.db, main.id)).toBe(1500);
    expect(await usedBytes(server.db, alex)).toBe(1500);

    await countWrite(server.db, alex, null);
    expect(await writesToday(server.db, main.id)).toBe(1);
    expect(await writesToday(server.db, alex)).toBe(1);
  });

  it('has notes, decks and study history of its own', async () => {
    await api.sync(asAlex, [deck('alex-deck', "Alex's deck")]);
    await api.sync(main.cookie, [deck('main-deck', 'Main deck')]);
    expect((await api.sync(asAlex)).changes.map((c) => c.id)).toEqual(['alex-deck']);
    expect((await api.sync(main.cookie)).changes.map((c) => c.id)).toEqual(['main-deck']);
  });

  it('changes its own name and photo, and nothing that is the main account’s', async () => {
    const renamed = await api.call('/api/account/profile', { method: 'PATCH', cookie: asAlex, body: { name: 'Alexander' } });
    expect(renamed.status).toBe(200);
    expect(renamed.json).toMatchObject({ name: 'Alexander' });
    for (const [method, path, body] of [
      ['GET', '/api/account/security', undefined],
      ['GET', '/api/account/sessions', undefined],
      ['POST', '/api/account/sessions/revoke-others', {}],
      ['DELETE', '/api/account/sessions/anything', undefined],
      ['PATCH', '/api/account/privacy', { signInAlerts: true }],
      ['POST', '/api/account/email/change', { newEmail: 'alex@example.com' }],
      ['POST', '/api/account/email/cancel', {}],
      ['POST', '/api/account/password/change', { currentPassword: 'x', newPassword: 'y', confirmPassword: 'y' }],
      ['POST', '/api/account/password/reset', {}],
      ['POST', '/api/account/delete/request', { confirmation: 'DELETE' }],
      ['POST', '/api/account/delete/cancel', {}],
    ] as const) {
      const res = await api.call(path, { method, cookie: asAlex, body });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.json, `${method} ${path}`).toMatchObject({ code: 'added_user' });
    }
    // Linking a Google sign-in would give it a way in of its own.
    const link = await api.call('/api/auth/link-social', { method: 'POST', cookie: asAlex, body: { provider: 'google', callbackURL: '/' } });
    expect(link.status).toBe(403);
    expect(link.json).toMatchObject({ code: 'ADDED_USER' });
    // The main account still can do what it could.
    expect((await api.call('/api/account/security', { cookie: main.cookie })).status).toBe(200);
  });

  it('is never emailed: its stand-in address takes no mail, and nobody can sign up with one like it', async () => {
    const before = server.emails.length;
    const res = await api.call('/api/auth/request-password-reset', { method: 'POST', body: { email: `${alex}@${ADDED_USER_DOMAIN}` } });
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 10));
    expect(server.emails.length).toBe(before);

    const signUp = await api.call('/api/auth/sign-up/email', {
      method: 'POST',
      body: { email: `someone@${ADDED_USER_DOMAIN}`, password: PASSWORD, name: 'Someone' },
    });
    expect(signUp.status).toBe(400);
    expect(signUp.json).toMatchObject({ code: 'INVALID_EMAIL' });

    const mailer = createMailer(readEnv({ NODE_ENV: 'test', FILES_DIR: '/tmp/x' }));
    const sent = mailer.send({ to: `${alex}@${ADDED_USER_DOMAIN}`, subject: 'Hi', text: 'Hi', html: 'Hi' });
    await expect(sent).rejects.toSatisfy(refusedForGood);
  });

  it('gets no free trial when trials start for everyone without one', async () => {
    await startMissingTrials(server.db, 7);
    expect(await server.db.select().from(subscriptions).where(eq(subscriptions.userId, alex))).toHaveLength(0);
  });
});

describe('buying a plan, and ads, with users on the plan', () => {
  it("can't be bought by an added user: the main account buys, for everyone on its plan", async () => {
    // Google is a fake that knows no purchase, and says which it was asked about.
    const asked: string[] = [];
    const google: PlayClient = {
      async getPurchase(token) {
        asked.push(token);
        return null;
      },
      acknowledge: async () => {
        throw new Error('Nothing is bought in this test.');
      },
      stopRenewal: async () => {
        throw new Error('Nothing is bought in this test.');
      },
    };
    const server = await createTestServer({}, { play: { client: google, isFromGoogle: async () => false, packageName: 'com.example.studyme' } });
    try {
      const api = client(server);
      const main = await api.mainAccount('buyer@example.com', 'pro');
      const alex = await api.add(main.cookie, 'Alex');
      const asAlex = (await api.switchTo(main.cookie, alex)).cookie;

      const byAlex = await api.call('/api/billing/play/purchases', { method: 'POST', cookie: asAlex, body: { purchaseToken: 'token-alex' } });
      expect(byAlex.status).toBe(403);
      expect(byAlex.json).toMatchObject({ code: 'added_user' });
      expect(asked).toEqual([]);

      // The main account's purchase is checked with Google.
      const byMain = await api.call('/api/billing/play/purchases', { method: 'POST', cookie: main.cookie, body: { purchaseToken: 'token-main' } });
      expect(byMain.json).toMatchObject({ code: 'purchase_not_active' });
      expect(asked).toEqual(['token-main']);
    } finally {
      await server.close();
    }
  });

  it("gives a rewarded ad's AI credits to the plan: one pool, and one daily limit for everyone on it", async () => {
    const server = await createTestServer();
    try {
      const api = client(server);
      const main = await api.mainAccount('downgraded@example.com', 'pro');
      const alex = await api.add(main.cookie, 'Alex');
      // The plan ends. Everyone on it is on Free, which has ads, and its users stay.
      const [grant] = await server.db.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.userId, main.id));
      expect(await endSubscription(server.db, grant.id)).not.toBeNull();
      const config = server.env.ads;
      expect(config.rewardsPerDay).toBeGreaterThan(1);
      expect((await balanceOf(server.db, alex)).plan.id).toBe('free');

      expect(await grantReward(server.db, config, { transactionId: 'view-1', userId: alex, adUnit: null })).toBe('granted');
      expect((await balanceOf(server.db, main.id)).bonus).toBe(config.rewardCredits);
      expect((await balanceOf(server.db, alex)).bonus).toBe(config.rewardCredits);
      for (let n = 2; n <= config.rewardsPerDay; n++) {
        expect(await grantReward(server.db, config, { transactionId: `view-${n}`, userId: main.id, adUnit: null })).toBe('granted');
      }
      expect(await grantReward(server.db, config, { transactionId: 'one-more', userId: alex, adUnit: null })).toBe('limit');
      expect(await adsOf(server.db, config, alex)).toMatchObject({ ads: true, rewards: { today: config.rewardsPerDay, left: 0 } });
      expect((await balanceOf(server.db, alex)).bonus).toBe(config.rewardsPerDay * config.rewardCredits);
    } finally {
      await server.close();
    }
  });
});

describe('removing users', () => {
  let server: Server;
  let api: ReturnType<typeof client>;
  beforeAll(async () => {
    server = await createTestServer();
    api = client(server);
  });
  afterAll(() => server.close());

  it('removes the user and everything in theirs, and signs out a device where they are the one using the app', async () => {
    const main = await api.mainAccount('remover@example.com', 'pro');
    const alex = await api.add(main.cookie, 'Alex');
    const sam = await api.add(main.cookie, 'Sam');
    const asAlex = (await api.switchTo(main.cookie, alex)).cookie;
    await api.sync(asAlex, [deck('to-go', 'Goes with Alex')]);
    const key = `u/${alex}/att-1`;
    await server.storage.put(key, new Uint8Array([1, 2, 3]), 'image/png');
    await server.db.insert(files).values({ key, userId: alex, size: 3, mimeType: 'image/png', uploadedAt: new Date().toISOString() });

    const removed = await api.call(`/api/members/${alex}`, { method: 'DELETE', cookie: main.cookie });
    expect(removed.status).toBe(200);
    expect(removed.json!.users.map((u: Json) => u.name)).toEqual(['remover', 'Sam']);
    expect(removed.json).toMatchObject({ canAdd: true });

    expect(await server.db.select().from(user).where(eq(user.id, alex))).toHaveLength(0);
    expect(await server.db.select().from(accountMembers).where(eq(accountMembers.memberId, alex))).toHaveLength(0);
    expect(await server.db.select().from(syncedRows).where(eq(syncedRows.userId, alex))).toHaveLength(0);
    expect(await server.db.select().from(files).where(eq(files.userId, alex))).toHaveLength(0);
    expect(await server.storage.read(key)).toBeNull();
    expect(await api.sessionOf(asAlex)).toBeNull();
    // The main account, Sam and the main account's sign-in on that device stay.
    expect(await api.sessionOf(main.cookie)).not.toBeNull();
    expect(await server.db.select().from(user).where(eq(user.id, sam))).toHaveLength(1);
    const events = await server.db.select().from(accountAuditLog).where(eq(accountAuditLog.userId, main.id));
    expect(events.find((e) => e.event === 'members.removed')?.detail).toMatchObject({ userId: alex, files: 1, filesLeft: 0 });
  });

  it('can only happen to an added user: the main account goes when its account is deleted, and its users with it', async () => {
    const main = await api.mainAccount('leaving@example.com', 'pro');
    const alex = await api.add(main.cookie, 'Alex');
    const asAlex = (await api.switchTo(main.cookie, alex)).cookie;
    await api.sync(asAlex, [deck('alex-left', 'Alex')]);
    // The database keeps a main account from going before its users.
    await expect(server.db.delete(user).where(eq(user.id, main.id))).rejects.toThrow();

    const security = await api.call('/api/account/security', { cookie: main.cookie });
    expect(security.json!.deletionSummary).toEqual(expect.arrayContaining(['The users you added to your plan, and everything in theirs']));
    const requested = await api.call('/api/account/delete/request', { method: 'POST', cookie: main.cookie, body: { confirmation: 'DELETE', password: PASSWORD } });
    expect(requested.status).toBe(200);
    await new Promise((r) => setTimeout(r, 10));
    const email = server.emails.find((e) => e.to === 'leaving@example.com' && e.subject.startsWith('Confirm deleting'))!;
    const token = email.text.match(/\/account\/delete-account\?token=([A-Za-z0-9_-]+)/)![1];
    expect((await api.call('/api/account/delete/confirm', { method: 'POST', body: { token } })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 10));

    for (const id of [main.id, alex]) {
      expect(await server.db.select().from(user).where(eq(user.id, id))).toHaveLength(0);
      expect(await server.db.select().from(syncedRows).where(eq(syncedRows.userId, id))).toHaveLength(0);
    }
    expect(await api.sessionOf(asAlex)).toBeNull();
    const events = await server.db.select().from(accountAuditLog).where(eq(accountAuditLog.userId, main.id));
    expect(events.find((e) => e.event === 'account.deleted')?.detail).toMatchObject({ users: 1 });
  });
});
