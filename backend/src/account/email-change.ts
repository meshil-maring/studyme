import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { user } from '../db/schema.ts';
import { audit } from './audit.ts';
import { confirmNewEmail, emailAlreadyUsed, emailChanged, emailChangeStarted } from './emails.ts';
import { AccountError } from './errors.ts';
import { authContext, emailInUse, requireReauth, takeSensitive, type AccountDeps } from './profile.ts';
import { consumeToken, issueToken, revokeTokens } from './tokens.ts';

// Email Change Service. Changing the account's email:
//   1. the student asks in the app, re-authenticating (current password, or a recent sign-in for
//      accounts without one);
//   2. the new address gets a single-use link (1 hour); the current address gets a notice with a link
//      that stops the change;
//   3. opening the link (a page on this server, then a button, so email scanners that open links can't
//      use it up) makes the new address the account's email, through Better Auth's adapter, marked
//      verified because its owner just proved it; the old address is told.
// An address that already has an account is never revealed to the asker: the answer and the old
// address's notice are the same, only the new address is told it is taken (and nothing can change).
// Sessions read the user from the database on every request, so every device sees the new email next time it asks.

export const LINK_MINUTES = 60;
export const VERIFY_PAGE = '/account/verify-email';
export const CANCEL_PAGE = '/account/cancel-email-change';

const emailSchema = z.email().max(254);

export async function requestEmailChange(
  deps: AccountDeps,
  session: { user: { id: string }; session: { createdAt: Date | string } },
  input: { newEmail: string; password?: string },
): Promise<{ newEmail: string; expiresAt: string }> {
  const { db, env, mailer } = deps;
  const userId = session.user.id;
  takeSensitive(deps, userId);
  const newEmail = input.newEmail.trim().toLowerCase();
  if (!emailSchema.safeParse(newEmail).success) throw new AccountError('Enter a valid email address.', 400, 'invalid_email');
  const [me] = await db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, userId));
  if (!me) throw new AccountError('This account no longer exists.', 404, 'not_found');
  if (newEmail === me.email.toLowerCase()) throw new AccountError('That is already your email.', 400, 'same_email');
  await requireReauth(deps, session, input.password);

  // Both links belong to one request: cancelling it stops the confirmation link too.
  const requestId = randomUUID();
  const confirm = await issueToken(db, userId, 'email_change', LINK_MINUTES, { newEmail, requestId });
  const cancel = await issueToken(db, userId, 'email_change_cancel', LINK_MINUTES, { requestId });
  const taken = await emailInUse(db, newEmail, userId);

  const send = (email: Parameters<typeof mailer.send>[0]) =>
    void mailer.send(email).catch((error: unknown) => console.error('Could not send an email-change email:', error));
  send(taken ? emailAlreadyUsed(newEmail) : confirmNewEmail(newEmail, me.name, `${env.baseURL}${VERIFY_PAGE}?token=${confirm.token}`));
  send(emailChangeStarted(me.email, me.name, newEmail, `${env.baseURL}${CANCEL_PAGE}?token=${cancel.token}`));
  await audit(db, userId, 'email.change_requested');
  return { newEmail, expiresAt: confirm.expiresAt };
}

/** Opens a confirmation link: the new address becomes the account's email. */
export async function confirmEmailChange(deps: AccountDeps, token: string): Promise<{ email: string }> {
  const { db, mailer } = deps;
  const row = await consumeToken(db, token, 'email_change');
  if (!row?.data.newEmail) throw new AccountError('This link has expired or was already used. Ask for a new one in StudyMeAI.', 410, 'expired');
  const newEmail = row.data.newEmail;
  const [me] = await db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, row.userId));
  if (!me) throw new AccountError('This account no longer exists.', 404, 'not_found');
  // Someone made an account with it since (or it was taken all along: only that address's owner sees this).
  if (await emailInUse(db, newEmail, row.userId)) {
    throw new AccountError('This email already has a StudyMeAI account, so it can’t be used for another one.', 409, 'email_taken');
  }
  const ctx = await authContext(deps.auth);
  try {
    await ctx.internalAdapter.updateUser(row.userId, { email: newEmail, emailVerified: true });
  } catch (error) {
    // The unique index caught an account made at the same moment.
    if (await emailInUse(db, newEmail, row.userId)) {
      throw new AccountError('This email already has a StudyMeAI account, so it can’t be used for another one.', 409, 'email_taken');
    }
    throw error;
  }
  await revokeTokens(db, row.userId, ['email_change', 'email_change_cancel']);
  await audit(db, row.userId, 'email.changed');
  void mailer.send(emailChanged(me.email, me.name, newEmail)).catch((error: unknown) => {
    console.error('Could not send the email-changed notice:', error);
  });
  return { email: newEmail };
}

/** Stops a waiting change: from the old address's link (token), or from the app (userId). */
export async function cancelEmailChange(deps: AccountDeps, by: { token: string } | { userId: string }): Promise<boolean> {
  const { db } = deps;
  let userId: string;
  if ('token' in by) {
    const row = await consumeToken(db, by.token, 'email_change_cancel');
    if (!row) return false;
    userId = row.userId;
  } else {
    userId = by.userId;
  }
  await revokeTokens(db, userId, ['email_change', 'email_change_cancel']);
  await audit(db, userId, 'email.change_cancelled', { from: 'token' in by ? 'email' : 'app' });
  return true;
}
