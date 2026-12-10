import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { account, user } from '../src/db/schema.ts';
import { createTestServer } from './helpers.ts';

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

  /** Signs in with the fake Microsoft: where the browser is sent at the end, and the session it got. */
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
    return { location: done.headers.get('location') ?? '', signedInAs };
  }

  const microsoftLinks = (userId: string) =>
    social.db.select().from(account).where(and(eq(account.userId, userId), eq(account.providerId, 'microsoft')));

  it("is refused when Microsoft doesn't say the email is verified: no one gets into that account", async () => {
    const victim = await verifiedAccount('ms-victim@example.com');
    claims = { oid: 'attacker-oid', email: 'ms-victim@example.com', name: 'Someone else' };
    const tried = await signInWithMicrosoft();
    expect(tried.signedInAs).not.toBe(victim);
    expect(tried.location).toContain('error=account_not_linked');
    expect(await microsoftLinks(victim)).toEqual([]);
  });

  it('joins the existing account when Microsoft says the email is verified', async () => {
    const owner = await verifiedAccount('ms-owner@example.com');
    claims = { oid: 'owner-oid', email: 'ms-owner@example.com', name: 'Owner', email_verified: true };
    const signedIn = await signInWithMicrosoft();
    expect(signedIn.location).not.toContain('error=');
    expect(signedIn.signedInAs).toBe(owner);
    expect(await microsoftLinks(owner)).toHaveLength(1);
  });
});
