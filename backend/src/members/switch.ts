import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint, createAuthMiddleware, sessionMiddleware } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import type { Db } from '../db/client.ts';
import { session as sessions } from '../db/schema.ts';
import { addedUsersOf, isAddedUserEmail, planHolderOf } from './household.ts';

// Switching user on a device (README "Users on one plan"), as a Better Auth route, so the new session cookie
// is set the way every sign-in sets it (the phone app keeps it in its secure store, a browser as a cookie).
//
// A device signs in as the main account, as ever, and that session stays the device's sign-in. Switching to a
// user the main account added makes a session for that user whose parent_session_id is the main account's
// session, and makes it the device's cookie; the main account's session is left as it was. Switching back puts
// the main account's own session back, so its sign-in time, which re-authentication goes by, doesn't change.
// Switching from one added user to another swaps one child session for another.
//
// A child session ends with its parent (ON DELETE CASCADE): signing out on the device (the hook below), signing
// the device out from another one, a password reset, deleting the account. While a child session is in use, its
// parent is kept alive with it (keepParentAlive), as using the main account would.
//
// An added user gets no way to sign in of its own: linking a Google, Microsoft or Facebook sign-in to it is
// refused (MAIN_ONLY_PATHS), and nobody can sign up with an address like the stand-in email it has.

export const SWITCH_PATH = '/members/switch';

const switchBody = z.object({ userId: z.string().min(1).max(200) });

/** Better Auth's routes an added user may not use: they would give it a sign-in of its own. */
const MAIN_ONLY_PATHS = ['/link-social', '/unlink-account'];

/** Better Auth's error answer: `{ message, code }` with this status. */
const refuse = (status: 'BAD_REQUEST' | 'NOT_FOUND' | 'FORBIDDEN' | 'UNAUTHORIZED', message: string, code: string) =>
  new APIError(status, { message, code });

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/** The session row of the request's session cookie, read before Better Auth reads the session; null without one. */
async function cookieSession(db: Db, ctx: HookContext) {
  const token = await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret);
  if (!token) return null;
  const [row] = await db.select({ userId: sessions.userId, parent: sessions.parentSessionId }).from(sessions).where(eq(sessions.token, token));
  return row ?? null;
}

export function membersPlugin(db: Db) {
  return {
    id: 'members',
    endpoints: {
      /** POST /api/auth/members/switch { userId } → { user: { id, name } }, with the session cookie for that user. */
      switchUser: createAuthEndpoint(SWITCH_PATH, { method: 'POST', body: switchBody, use: [sessionMiddleware] }, async (ctx) => {
        const current = ctx.context.session;
        const me = current.user.id;
        const target = ctx.body.userId;
        if (target === me) return ctx.json({ user: { id: me, name: current.user.name } });

        const holder = await planHolderOf(db, me);
        const onPlan = target === holder || (await addedUsersOf(db, holder)).some((u) => u.id === target);
        if (!onPlan) throw refuse('NOT_FOUND', "That user isn't on this plan.", 'NOT_ON_PLAN');

        // The device's sign-in: this session when it is the main account's, else the one it was switched from.
        const [row] = await db.select({ parent: sessions.parentSessionId }).from(sessions).where(eq(sessions.id, current.session.id));
        const rootId = me === holder ? current.session.id : row?.parent;
        if (!rootId) throw refuse('FORBIDDEN', 'Sign in with the main account to switch users.', 'SIGN_IN_MAIN');

        const adapter = ctx.context.internalAdapter;
        if (target === holder) {
          const [root] = await db.select({ token: sessions.token }).from(sessions).where(eq(sessions.id, rootId));
          const found = root ? await adapter.findSession(root.token) : null;
          if (!found || found.user.id !== holder || found.session.expiresAt.getTime() <= Date.now()) {
            throw refuse('UNAUTHORIZED', "The main account's sign-in on this device has ended. Sign in again.", 'MAIN_SIGNED_OUT');
          }
          await setSessionCookie(ctx, found);
          await adapter.deleteSession(current.session.token);
          return ctx.json({ user: { id: found.user.id, name: found.user.name } });
        }

        const dontRemember = Boolean(await ctx.getSignedCookie(ctx.context.authCookies.dontRememberToken.name, ctx.context.secret));
        const created = await adapter.createSession(target, dontRemember, { parentSessionId: rootId });
        const targetUser = await adapter.findUserById(target);
        if (!created || !targetUser) throw refuse('NOT_FOUND', "That user isn't on this plan.", 'NOT_ON_PLAN');
        await setSessionCookie(ctx, { session: created, user: targetUser });
        // Leaving another added user: their session on this device ends; the main account's stays.
        if (me !== holder) await adapter.deleteSession(current.session.token);
        return ctx.json({ user: { id: targetUser.id, name: targetUser.name } });
      }),
    },
    hooks: {
      before: [
        {
          // Signing out while switched to an added user signs the device out: the main account's session goes,
          // and this one with it (the foreign key). Better Auth then clears the cookie as ever.
          matcher: (context) => context.path === '/sign-out',
          handler: createAuthMiddleware(async (ctx) => {
            const row = await cookieSession(db, ctx);
            if (row?.parent) await db.delete(sessions).where(eq(sessions.id, row.parent));
          }),
        },
        {
          matcher: (context) => MAIN_ONLY_PATHS.includes(context.path ?? ''),
          handler: createAuthMiddleware(async (ctx) => {
            const row = await cookieSession(db, ctx);
            if (row && (await planHolderOf(db, row.userId)) !== row.userId) {
              throw refuse('FORBIDDEN', 'Only the main account can do this. Switch to it first.', 'ADDED_USER');
            }
          }),
        },
        {
          matcher: (context) => context.path === '/sign-up/email',
          handler: createAuthMiddleware(async (ctx) => {
            const email = (ctx.body as { email?: unknown } | undefined)?.email;
            if (typeof email === 'string' && isAddedUserEmail(email.trim())) {
              throw refuse('BAD_REQUEST', 'Enter an email address you can open.', 'INVALID_EMAIL');
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

/**
 * Keeps a switched-to user's parent session (the main account's sign-in on the device) alive as long as the child:
 * Better Auth moves a session's expiry on when it is used, and this runs after it does (auth.ts databaseHooks).
 */
export async function keepParentAlive(db: Db, sessionId: string): Promise<void> {
  const [child] = await db.select({ parent: sessions.parentSessionId, expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.id, sessionId));
  if (!child?.parent) return;
  const [parent] = await db.select({ expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.id, child.parent));
  if (!parent) return;
  // Through the query builder, so the times are written the way Better Auth writes them.
  const expiresAt = child.expiresAt > parent.expiresAt ? child.expiresAt : parent.expiresAt;
  await db.update(sessions).set({ expiresAt, updatedAt: new Date() }).where(eq(sessions.id, child.parent));
}
