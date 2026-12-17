import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { createThrottle } from '../ai/throttle.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import { planHolderOf } from '../members/household.ts';
import { removeAvatar, uploadAvatar, type Crop } from './avatar.ts';
import { cancelDeletion, confirmDeletionLink, deletionSummary, pendingDeletion, requestDeletion } from './deletion.ts';
import { cancelEmailChange, confirmEmailChange, requestEmailChange } from './email-change.ts';
import { AccountError } from './errors.ts';
import { createModerator, type Moderator } from './moderation.ts';
import { changePassword, sendPasswordLink } from './password.ts';
import { getProfile, signInMethods, updateDisplayName, updatePrivacy, type AccountDeps } from './profile.ts';
import { listSessions, revokeOtherSessions, revokeSession } from './sessions.ts';

// /api/account — the signed-in student's own account. Every route needs their session, except the
// three a link from an email opens (confirm a new email, stop an email change, delete the account),
// where the single-use token in the link is the proof. Business rules live in the services; these
// routes only check the request's shape and turn errors into answers.
//
//   GET    /profile                     the profile (name, email, photo links, sign-in methods, choices)
//   PATCH  /profile                     { name }
//   PATCH  /privacy                     { signInAlerts }
//   POST   /avatar?x=&y=&size=          the photo's bytes (JPG, PNG, WebP), crop as fractions → approved | rejected | review
//   DELETE /avatar
//   POST   /email/change                { newEmail, password? }
//   POST   /email/verify                { token }            (from the email; no session)
//   POST   /email/cancel                { token? }           (token from the email, or the signed-in user)
//   POST   /password/change             { currentPassword, newPassword, confirmPassword, signOutOtherDevices }
//   POST   /password/reset              emails the user a link to set or reset their password
//   GET    /security                    sign-in methods, last password change, devices, a pending deletion
//   GET    /sessions
//   DELETE /sessions/:id
//   POST   /sessions/revoke-others
//   POST   /delete/request              { confirmation: "DELETE", password? }
//   POST   /delete/cancel
//   POST   /delete/confirm              { token }            (from the email; no session)
//
// A user a main account added to its plan (src/members) has its own name and photo, and nothing else here:
// no email, password or devices of its own, and only the main account can remove it. Those routes answer
// it 403 `added_user`.

const HOUR = 60 * 60 * 1000;

const nameRequest = z.object({ name: z.string().max(500) });
const privacyRequest = z.object({ signInAlerts: z.boolean().optional() });
const password = z.string().max(1000);
const emailRequest = z.object({ newEmail: z.string().max(320), password: password.optional() });
const tokenRequest = z.object({ token: z.string().max(200) });
const cancelRequest = z.object({ token: z.string().max(200).optional() }).default({});
const passwordRequest = z.object({
  currentPassword: password,
  newPassword: password,
  confirmPassword: password,
  signOutOtherDevices: z.boolean().default(false),
});
const deleteRequest = z.object({ confirmation: z.string().max(50), password: password.optional() });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new AccountError('Bad request.', 400, 'bad_request');
  return parsed.data;
}

/** The crop from ?x=&y=&size= (fractions 0..1, see avatar.ts Crop); all three or none. */
function cropOf(c: Context): Crop | null {
  const [x, y, size] = ['x', 'y', 'size'].map((name) => c.req.query(name));
  if (x === undefined && y === undefined && size === undefined) return null;
  const numbers = [x, y, size].map((v) => (v !== undefined && /^(0|1)?(\.\d{1,6})?$/.test(v) && v !== '' ? Number(v) : NaN));
  if (numbers.some((v) => Number.isNaN(v) || v < 0 || v > 1) || numbers[2] === 0) {
    throw new AccountError('The crop is outside the photo. Try cropping again.', 400, 'bad_crop');
  }
  return { x: numbers[0], y: numbers[1], size: numbers[2] };
}

export function accountRoutes(base: Omit<AccountDeps, 'limits'> & { moderator?: Moderator }) {
  const deps: AccountDeps & { moderator: Moderator } = {
    ...base,
    limits: {
      sensitive: createThrottle(base.env.account.sensitivePerHour, HOUR),
      avatars: createThrottle(base.env.account.avatarUploadsPerHour, HOUR),
    },
    moderator: base.moderator ?? createModerator(base.env.account.moderation, base.model, base.db),
  };
  const signedIn = requireSession(deps.auth);
  const app = new Hono<SessionVars>();

  app.onError((error, c) => {
    if (error instanceof AccountError) {
      if (error.retryAfter) c.header('Retry-After', String(error.retryAfter));
      return c.json({ error: error.message, code: error.code }, error.status);
    }
    console.error('Account request failed:', error);
    return c.json({ error: 'Something went wrong. Please try again.', code: 'internal' }, 500);
  });

  // --- links from emails (no session) ---------------------------------------------------------
  app.post('/email/verify', async (c) => c.json(await confirmEmailChange(deps, (await parse(c, tokenRequest)).token)));
  app.post('/delete/confirm', async (c) => {
    await confirmDeletionLink(deps, (await parse(c, tokenRequest)).token);
    return c.json({ deleted: true });
  });
  app.post('/email/cancel', async (c, next) => {
    const { token } = await parse(c, cancelRequest);
    if (!token) return next();
    const cancelled = await cancelEmailChange(deps, { token });
    if (!cancelled) throw new AccountError('This link has expired or was already used.', 410, 'expired');
    return c.json({ cancelled: true });
  });

  // --- everything else: the signed-in user's own account ------------------------------------------
  app.use('*', signedIn);
  const me = (c: Context<SessionVars>) => c.get('session');
  const mainOnly: MiddlewareHandler<SessionVars> = async (c, next) => {
    const userId = me(c).user.id;
    if ((await planHolderOf(deps.db, userId)) !== userId) {
      throw new AccountError('Only the main account can do this. Switch to it first.', 403, 'added_user');
    }
    await next();
  };

  app.get('/profile', async (c) => c.json(await getProfile(deps, me(c).user.id)));
  app.patch('/profile', async (c) => {
    const { name } = await parse(c, nameRequest);
    await updateDisplayName(deps, me(c).user.id, name);
    return c.json(await getProfile(deps, me(c).user.id));
  });
  app.patch('/privacy', mainOnly, async (c) => {
    await updatePrivacy(deps, me(c).user.id, await parse(c, privacyRequest));
    return c.json(await getProfile(deps, me(c).user.id));
  });

  app.post(
    '/avatar',
    bodyLimit({
      maxSize: deps.env.account.avatarMaxBytes,
      onError: (c) => c.json({ error: `Photos can be up to ${Math.round(deps.env.account.avatarMaxBytes / 1048576)} MB.`, code: 'too_large' }, 413),
    }),
    async (c) => {
      const crop = cropOf(c);
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      const type = c.req.header('Content-Type') ?? '';
      const result = await uploadAvatar(deps, me(c).user.id, bytes, type.startsWith('image/') ? type : null, crop);
      const status = result.status === 'approved' ? 200 : result.status === 'review' ? 202 : 422;
      return c.json({ ...result, profile: await getProfile(deps, me(c).user.id) }, status);
    },
  );
  app.delete('/avatar', async (c) => {
    await removeAvatar(deps, me(c).user.id);
    return c.json(await getProfile(deps, me(c).user.id));
  });

  app.post('/email/change', mainOnly, async (c) => c.json(await requestEmailChange(deps, me(c), await parse(c, emailRequest))));
  app.post('/email/cancel', mainOnly, async (c) => {
    await cancelEmailChange(deps, { userId: me(c).user.id });
    return c.json({ cancelled: true });
  });

  app.post('/password/change', mainOnly, async (c) => {
    const input = await parse(c, passwordRequest);
    const session = me(c);
    const result = await changePassword(deps, { userId: session.user.id, sessionId: session.session.id, headers: c.req.raw.headers }, input);
    return c.json({ changed: true, ...result });
  });
  app.post('/password/reset', mainOnly, async (c) => c.json(await sendPasswordLink(deps, me(c).user.id)));

  app.get('/security', mainOnly, async (c) => {
    const session = me(c);
    return c.json({
      signIn: await signInMethods(deps.db, session.user.id),
      sessions: await listSessions(deps.db, session.user.id, session.session.id),
      pendingDeletion: await pendingDeletion(deps, session.user.id),
      deletionSummary: await deletionSummary(deps, session.user.id),
    });
  });
  app.get('/sessions', mainOnly, async (c) => c.json({ sessions: await listSessions(deps.db, me(c).user.id, me(c).session.id) }));
  app.post('/sessions/revoke-others', mainOnly, async (c) =>
    c.json({ signedOut: await revokeOtherSessions(deps.db, me(c).user.id, me(c).session.id) }),
  );
  app.delete('/sessions/:id', mainOnly, async (c) => {
    await revokeSession(deps.db, me(c).user.id, me(c).session.id, c.req.param('id'));
    return c.json({ signedOut: 1 });
  });

  app.post('/delete/request', mainOnly, async (c) => c.json(await requestDeletion(deps, me(c), await parse(c, deleteRequest))));
  app.post('/delete/cancel', mainOnly, async (c) => {
    await cancelDeletion(deps, me(c).user.id);
    return c.json({ cancelled: true });
  });

  return app;
}
