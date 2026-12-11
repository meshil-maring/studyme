import { readFile } from 'node:fs/promises';

import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { account, user } from '../src/db/schema.ts';
import { createTestServer } from './helpers.ts';
import { connectWithRefresh, mcp, refresh, registerClient, useServer } from './mcp-client.ts';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer();
});
afterAll(() => server.close());

describe('auth', () => {
  it('signs up, reads the session and signs in again', async () => {
    const { cookie } = await server.signUp('asha@example.com');
    const session = await server.request('/api/auth/get-session', { headers: { Cookie: cookie } });
    expect(((await session.json()) as { user: { email: string } }).user.email).toBe('asha@example.com');

    const signIn = await server.request('/api/auth/sign-in/email', {
      method: 'POST',
      body: JSON.stringify({ email: 'asha@example.com', password: 'correct-horse-battery' }),
    });
    expect(signIn.status).toBe(200);
  });

  it('rejects a wrong password and a short password', async () => {
    await server.signUp('ben@example.com');
    const wrong = await server.request('/api/auth/sign-in/email', {
      method: 'POST',
      body: JSON.stringify({ email: 'ben@example.com', password: 'nope-nope-nope' }),
    });
    expect(wrong.status).toBe(401);

    const short = await server.request('/api/auth/sign-up/email', {
      method: 'POST',
      body: JSON.stringify({ email: 'cy@example.com', password: 'short', name: 'Cy' }),
    });
    expect(short.status).toBe(400);
  });

  it('lists no sign-in providers when none are set up', async () => {
    const res = await server.request('/api/config');
    expect(await res.json()).toEqual({ providers: [], passwordMinLength: 12 });
  });

  it('lists the providers that have a client id and secret', async () => {
    const withSocial = await createTestServer({
      GOOGLE_CLIENT_ID: 'g-id',
      GOOGLE_CLIENT_SECRET: 'g-secret',
      FACEBOOK_CLIENT_ID: 'f-id',
      FACEBOOK_CLIENT_SECRET: 'f-secret',
      MICROSOFT_CLIENT_ID: 'm-id', // no secret: stays off
    });
    try {
      const res = await withSocial.request('/api/config');
      expect(await res.json()).toEqual({ providers: ['google', 'facebook'], passwordMinLength: 12 });

      // Starting a sign-in sends the browser to the provider.
      const start = await withSocial.request('/api/auth/sign-in/social', {
        method: 'POST',
        body: JSON.stringify({ provider: 'facebook', callbackURL: 'http://localhost:8081/account' }),
      });
      expect(start.status).toBe(200);
      expect(((await start.json()) as { url: string }).url).toContain('facebook.com');
    } finally {
      await withSocial.close();
    }
  });
});

// A Microsoft sign-in carrying the email of an account that already exists. Microsoft doesn't check the
// email field of a work or school account (its organisation's admins can type any address), so the
// sign-in may only join the existing account when Microsoft's token says the email is verified;
// otherwise anyone could sign in as any student, or as an admin. Microsoft is faked: its token endpoint
// answers with an ID token made here, and nothing leaves the test.
describe('Microsoft sign-in for an email that already has an account', () => {
  let social: Awaited<ReturnType<typeof createTestServer>>;
  /** The ID token's claims the fake Microsoft gives next. */
  let claims: Record<string, unknown> = {};
  const realFetch = globalThis.fetch;

  const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const idToken = (payload: Record<string, unknown>) => `${base64url({ alg: 'RS256', typ: 'JWT', kid: 'k' })}.${base64url(payload)}.c2ln`;

  beforeAll(async () => {
    social = await createTestServer({ MICROSOFT_CLIENT_ID: 'm-id', MICROSOFT_CLIENT_SECRET: 'm-secret' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('https://login.microsoftonline.com/') && url.includes('/oauth2/v2.0/token')) {
        const now = Math.floor(Date.now() / 1000);
        const token = idToken({ aud: 'm-id', iat: now, exp: now + 3600, tid: 'another-organisation', ...claims });
        return Response.json({ access_token: 'access', id_token: token, token_type: 'Bearer', expires_in: 3600 });
      }
      if (url.startsWith('https://graph.microsoft.com/')) return new Response(null, { status: 404 });
      return realFetch(input, init);
    });
  });
  afterEach(() => {
    claims = {};
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await social.close();
  });

  /** An account made with email and password, its email verified (as every admin's is). */
  async function verifiedAccount(email: string) {
    const made = await social.signUp(email);
    await social.db.update(user).set({ emailVerified: true }).where(eq(user.id, made.user.id));
    return made.user.id;
  }

  /** Signs in with the fake Microsoft: where the browser is sent at the end, and the session (cookie) it got. */
  async function signInWithMicrosoft() {
    const start = await social.request('/api/auth/sign-in/social', {
      method: 'POST',
      body: JSON.stringify({ provider: 'microsoft', callbackURL: 'http://localhost:8081/account' }),
    });
    expect(start.status).toBe(200);
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get('state');
    const cookies = start.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const done = await social.request(`/api/auth/callback/microsoft?code=a-code&state=${encodeURIComponent(state ?? '')}`, { headers: { Cookie: cookies } });
    const cookie = done.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const session = await social.request('/api/auth/get-session', { headers: { Cookie: cookie } });
    const signedInAs = ((await session.json()) as { user?: { id: string } } | null)?.user?.id ?? null;
    return { location: done.headers.get('location') ?? '', signedInAs, cookie };
  }

  const signedInAs = async (cookie: string) => {
    const res = await social.request('/api/auth/get-session', { headers: { Cookie: cookie } });
    return ((await res.json()) as { user?: { id: string } } | null)?.user?.id ?? null;
  };

  const microsoftLinks = (userId: string) =>
    social.db.select().from(account).where(and(eq(account.userId, userId), eq(account.providerId, 'microsoft')));

  it("is refused when Microsoft doesn't say the email is verified: no one gets into that account", async () => {
    const victim = await verifiedAccount('ms-victim@example.com');
    claims = { oid: 'attacker-oid', email: 'ms-victim@example.com', name: 'Someone else' };
    const tried = await signInWithMicrosoft();
    expect(tried.signedInAs).not.toBe(victim);
    expect(tried.location).toBe('http://localhost:4000/account/sign-in-problem?error=account_not_linked');
    expect(await microsoftLinks(victim)).toEqual([]);
    // Where the browser lands says what to do, in words a student can use.
    const landing = await social.request(new URL(tried.location).pathname + new URL(tried.location).search);
    expect(landing.status).toBe(200);
    const html = await landing.text();
    expect(html).toContain('This email already has an account');
    expect(html).toContain('Sign in the way you first did');
    expect(html).toContain('href="http://localhost:8081/account"');
  });

  it('lands on the sign-in problem page when the student cancels at Microsoft', async () => {
    const start = await social.request('/api/auth/sign-in/social', {
      method: 'POST',
      body: JSON.stringify({ provider: 'microsoft', callbackURL: 'http://localhost:8081/account' }),
    });
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get('state') ?? '';
    const cookies = start.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const done = await social.request(`/api/auth/callback/microsoft?error=access_denied&state=${encodeURIComponent(state)}`, { headers: { Cookie: cookies } });
    const location = done.headers.get('location') ?? '';
    expect(location).toMatch(/^http:\/\/localhost:4000\/account\/sign-in-problem\?error=access_denied/);
    const landing = await social.request(new URL(location).pathname + new URL(location).search);
    expect(await landing.text()).toContain('Sign-in cancelled');
  });

  it("is refused, even with Microsoft's word, when the account's own email was never confirmed (an email-and-password sign-up)", async () => {
    const made = await social.signUp('ms-unconfirmed@example.com');
    claims = { oid: 'unconfirmed-oid', email: 'ms-unconfirmed@example.com', name: 'Owner', email_verified: true };
    const tried = await signInWithMicrosoft();
    expect(tried.location).toContain('error=account_not_linked');
    expect(tried.signedInAs).not.toBe(made.user.id);
    expect(await microsoftLinks(made.user.id)).toEqual([]);
  });

  it('joins the existing account when Microsoft says the email is verified', async () => {
    const owner = await verifiedAccount('ms-owner@example.com');
    claims = { oid: 'owner-oid', email: 'ms-owner@example.com', name: 'Owner', email_verified: true };
    const signedIn = await signInWithMicrosoft();
    expect(signedIn.location).not.toContain('error=');
    expect(signedIn.signedInAs).toBe(owner);
    expect(await microsoftLinks(owner)).toHaveLength(1);
  });

  it("sends Better Auth's own error page to ours, which shows only its own words and a short code", async () => {
    const own = await social.request('/api/auth/error?error=state_mismatch');
    expect(own.status).toBe(302);
    expect(own.headers.get('location')).toBe('http://localhost:4000/account/sign-in-problem?error=state_mismatch');
    const page = async (query: string) => {
      const res = await social.request(`/account/sign-in-problem${query}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      return res.text();
    };
    expect(await page('?error=state_mismatch')).toContain('Start signing in again');
    expect(await page('?error=email_not_found')).toContain('No email address shared');
    // Unknown, odd or hostile codes: the general message; nothing from the link but a short code.
    for (const query of ['', '?error=unable_to_create_user', '?error=constructor', '?error=__proto__', '?error=%3Cscript%3Ealert(1)%3C%2Fscript%3E']) {
      const html = await page(query);
      expect(html, query).toContain('Something went wrong while signing in');
      expect(html, query).not.toContain('<script>alert');
    }
    expect(await page('?error=%3Cscript%3E')).toContain('Error code: unknown');
    expect(await page('?error=other&error_description=Your+account+is+locked.+Call+us')).not.toContain('Call us');
  });

  /** The SQL blocks of checklist B7, as written there. */
  async function checklistB7(): Promise<string[]> {
    // Line endings as Git checked it out (CRLF on Windows with core.autocrlf).
    const checklist = (await readFile(new URL('../docs/pilot-checklist.md', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
    const b7 = checklist.slice(checklist.indexOf('**B7.'), checklist.indexOf('\n## 2.'));
    return [...b7.matchAll(/^ *```sql\n([\s\S]*?)^ *```$/gm)].map((m) => m[1]!);
  }
  /** A block's statements, one by one, with an account's id where it says USER_ID. */
  const statementsOf = (block: string, userId: string) =>
    block
      .split(/;\s*$/m)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => s.replaceAll('USER_ID', userId));
  const run = async (statement: string) => (await social.db.execute(sql.raw(statement))).rows;

  it("checklist B7's SQL finds a Microsoft sign-in joined the old way and shuts that person out", async () => {
    // A student who signs in with Google (no password), and a Microsoft sign-in joined to the
    // account an hour after it was made, as the server did before this release.
    const made = await social.signUp('ms-joined@example.com');
    const student = made.user.id;
    await social.db.update(user).set({ emailVerified: true, createdAt: new Date(Date.now() - 3_600_000) }).where(eq(user.id, student));
    await social.db
      .update(account)
      .set({ providerId: 'google', accountId: 'student-google-id', password: null })
      .where(and(eq(account.userId, student), eq(account.providerId, 'credential')));
    await social.db.insert(account).values({ id: 'joined-microsoft', accountId: 'intruder-oid', providerId: 'microsoft', userId: student, updatedAt: new Date() });

    // Whoever has that Microsoft account signs in as the student, connects an AI app, and asks to
    // move the account to their own email (no password to give: a sign-in under a day old is enough).
    claims = { oid: 'intruder-oid', email: 'ms-joined@example.com', name: 'Someone else' };
    const intruder = await signInWithMicrosoft();
    expect(intruder.signedInAs).toBe(student);
    useServer(social);
    const clientId = await registerClient('Their AI app');
    const app = await connectWithRefresh(intruder.cookie, clientId);
    expect((await mcp(app.accessToken, 'tools/list')).status).toBe(200);
    const change = await social.request('/api/account/email/change', {
      method: 'POST',
      headers: { Cookie: intruder.cookie },
      body: JSON.stringify({ newEmail: 'intruder@example.com' }),
    });
    expect(change.status, await change.clone().text()).toBe(200);
    const link = social.emails.find((e) => e.to === 'intruder@example.com')?.text.match(/token=([\w-]+)/)?.[1];
    expect(link).toBeTruthy();

    const [microsoftOnly, find, look, shutOut, ...more] = await checklistB7();
    expect(more).toEqual([]);
    // The count of accounts that sign in only with Microsoft (the student has Google too, so isn't one).
    const microsoftOnlyCount = async () => Number((await run(microsoftOnly!))[0]!.microsoft_only);
    const before = await microsoftOnlyCount();
    const onlyMicrosoft = await social.signUp('ms-only@example.com');
    await social.db.update(account).set({ providerId: 'microsoft', accountId: 'ms-only-oid', password: null }).where(eq(account.userId, onlyMicrosoft.user.id));
    expect(await microsoftOnlyCount()).toBe(before + 1);
    await social.db.insert(account).values({ id: 'ms-only-google', accountId: 'ms-only-google-id', providerId: 'google', userId: onlyMicrosoft.user.id, updatedAt: new Date() });
    expect(await microsoftOnlyCount()).toBe(before);
    // The query lists the account; the look shows the email change asked for, both sign-ins and the AI app.
    expect(await run(find!)).toContainEqual(expect.objectContaining({ id: student, email: 'ms-joined@example.com' }));
    const [events, signIns, apps, ...rest] = await Promise.all(statementsOf(look!, student).map(run));
    expect(rest).toEqual([]);
    expect(events!.map((r) => r.event)).toContain('email.change_requested');
    expect(signIns!.map((r) => r.provider_id)).toEqual(['google', 'microsoft']);
    expect(apps!.map((r) => r.ai_app)).toEqual(['Their AI app']);

    for (const statement of statementsOf(shutOut!, student)) await run(statement);

    // Signed out on every device (the student too), the AI app cut off for good, the email link void.
    expect(await signedInAs(intruder.cookie)).toBeNull();
    expect(await signedInAs(made.cookie)).toBeNull();
    expect((await mcp(app.accessToken, 'tools/list')).status).toBe(401);
    const refreshed = await refresh(app.refreshToken, clientId);
    expect(refreshed.status, await refreshed.clone().text()).toBe(400);
    const verify = await social.request('/api/account/email/verify', { method: 'POST', body: JSON.stringify({ token: link }) });
    expect(verify.status).toBe(410);
    const [after] = await social.db.select({ email: user.email }).from(user).where(eq(user.id, student));
    expect(after?.email).toBe('ms-joined@example.com');
    // The student's own sign-in stays; the Microsoft one is gone and doesn't join again.
    const left = await social.db.select({ provider: account.providerId }).from(account).where(eq(account.userId, student));
    expect(left.map((r) => r.provider)).toEqual(['google']);
    const again = await signInWithMicrosoft();
    expect(again.location).toContain('error=account_not_linked');
    expect(again.signedInAs).not.toBe(student);
  });
});
