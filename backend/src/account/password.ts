import { and, eq, ne } from 'drizzle-orm';

import { session as sessionTable, user } from '../db/schema.ts';
import { audit } from './audit.ts';
import { passwordChanged } from './emails.ts';
import { AccountError } from './errors.ts';
import { authContext, takeSensitive, type AccountDeps } from './profile.ts';

// Password Management Service, and the password rules every new password meets (sign-up, reset,
// change): long enough, not too long, and not one of the passwords everybody tries first. Any
// characters are allowed (passphrases and password managers welcome), with no "one capital, one
// symbol" rules. When PASSWORD_BREACH_CHECK is on, passwords found in data breaches are refused too
// (Better Auth's haveIBeenPwned plugin, see auth/auth.ts). Passwords are never stored or logged:
// Better Auth keeps only a hash.

/** Very common passwords of 12 characters or more (shorter ones fail the length rule anyway). */
const COMMON = new Set([
  '123456789012', '1234567890123', '12345678901234', '123456789123', '111111111111', '000000000000', '123123123123',
  'qwertyuiopas', 'qwertyuiop12', 'qwerty123456', '1q2w3e4r5t6y', '1qaz2wsx3edc', 'zaq12wsxcde3', 'asdfghjkl123',
  'password1234', 'password12345', 'password123456', 'passwordpassword', 'iloveyou1234', 'letmein12345', 'welcome12345',
  'abcdefghijkl', 'abc123abc123', 'abcd1234abcd', 'changeme1234', 'administrator', 'football1234', 'baseball1234',
  'sunshine1234', 'princess1234', 'starwars1234', 'monkey123456', 'dragon123456', 'trustno1trustno1', 'superman1234',
  'qwertyqwerty', 'asdfasdfasdf', 'zxcvbnmzxcvbnm', 'aaaaaaaaaaaa', 'iloveyouiloveyou', 'studyme12345', 'studymeai123',
]);

/** Words that, padded only with digits and symbols, make a guessable password ("Password2024!!"). */
const WEAK_BASES = new Set([
  'password', 'passw', 'pass', 'qwerty', 'qwertyuiop', 'asdf', 'asdfgh', 'asdfghjkl', 'zxcvbnm', 'abc', 'abcdef', 'abcdefg',
  'letmein', 'welcome', 'iloveyou', 'admin', 'login', 'monkey', 'dragon', 'football', 'baseball', 'sunshine', 'princess',
  'starwars', 'superman', 'trustno', 'changeme', 'secret', 'studyme', 'studymeai',
]);

/** "123456…" or "abcdef…" going up or down by one each character. */
function isSequence(password: string): boolean {
  if (password.length < 6) return false;
  const codes = [...password.toLowerCase()].map((c) => c.charCodeAt(0));
  const step = codes[1] - codes[0];
  return (step === 1 || step === -1) && codes.every((c, i) => i === 0 || c - codes[i - 1] === step);
}

/**
 * Why the password can't be used, in words for the student; null if it is fine. `email` and `name`
 * are refused as passwords too.
 */
export function passwordProblem(password: string, rules: { min: number; max: number }, about: { email?: string; name?: string } = {}): string | null {
  if (typeof password !== 'string' || password.length === 0) return 'Enter a password.';
  const length = [...password].length;
  if (length < rules.min) return `Use at least ${rules.min} characters. A few words together make a strong, easy-to-remember password.`;
  if (password.length > rules.max) return `Use at most ${rules.max} characters.`;
  const lower = password.toLowerCase();
  if (new Set(lower).size <= 2) return 'Use more than one or two different characters.';
  if (COMMON.has(lower) || isSequence(lower)) return 'This password is too common. Choose something harder to guess.';
  const letters = lower.replace(/[^a-z]/g, '');
  if (WEAK_BASES.has(letters) && /^[ -~]+$/.test(lower)) return 'This password is too easy to guess. Choose something less common.';
  const local = about.email?.split('@')[0]?.toLowerCase();
  if (about.email && (lower === about.email.toLowerCase() || (local && local.length >= 4 && lower.replace(/[^a-z0-9]/g, '') === local.replace(/[^a-z0-9]/g, '')))) {
    return "Don't use your email as your password.";
  }
  if (about.name && about.name.length >= 4 && lower.replace(/\s+/g, '') === about.name.toLowerCase().replace(/\s+/g, '')) {
    return "Don't use your name as your password.";
  }
  return null;
}

type BetterAuthError = { body?: { code?: string; message?: string }; status?: string | number };
const codeOf = (error: unknown) => (error as BetterAuthError)?.body?.code;

/**
 * Changes the signed-in user's password through Better Auth: their current password must be right,
 * the new one must follow the rules. Optionally signs out every other device, keeping this one.
 */
export async function changePassword(
  deps: AccountDeps,
  current: { userId: string; sessionId: string; headers: Headers },
  input: { currentPassword: string; newPassword: string; confirmPassword: string; signOutOtherDevices: boolean },
): Promise<{ signedOutOthers: number }> {
  const { db, env } = deps;
  takeSensitive(deps, current.userId);
  if (input.newPassword !== input.confirmPassword) throw new AccountError("The new passwords don't match.", 400, 'password_mismatch');
  const [me] = await db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, current.userId));
  if (!me) throw new AccountError('This account no longer exists.', 404, 'not_found');
  const problem = passwordProblem(input.newPassword, { min: env.account.passwordMinLength, max: env.account.passwordMaxLength }, me);
  if (problem) throw new AccountError(problem, 400, 'weak_password');
  if (input.newPassword === input.currentPassword) throw new AccountError('Choose a password you are not using now.', 400, 'same_password');

  const ctx = await authContext(deps.auth);
  const credential = await ctx.internalAdapter.findCredentialAccount(current.userId);
  if (!credential?.password) {
    throw new AccountError("Your account doesn't have a password yet. Use “Set a password” to get a link by email.", 409, 'no_password');
  }

  try {
    await deps.auth.api.changePassword({
      body: { currentPassword: input.currentPassword, newPassword: input.newPassword },
      headers: current.headers,
    });
  } catch (error) {
    const code = codeOf(error);
    if (code === 'INVALID_PASSWORD') {
      await audit(db, current.userId, 'password.change_failed', { reason: 'wrong_password' });
      throw new AccountError('Your current password is not right.', 403, 'wrong_password');
    }
    if (code === 'PASSWORD_COMPROMISED') {
      throw new AccountError('This password has appeared in a data breach. Choose a different one.', 400, 'breached_password');
    }
    if (code === 'PASSWORD_TOO_SHORT' || code === 'PASSWORD_TOO_LONG' || code === 'WEAK_PASSWORD') {
      throw new AccountError((error as BetterAuthError).body?.message ?? 'Choose another password.', 400, 'weak_password');
    }
    throw error;
  }

  let signedOutOthers = 0;
  if (input.signOutOtherDevices) {
    const removed = await db
      .delete(sessionTable)
      .where(and(eq(sessionTable.userId, current.userId), ne(sessionTable.id, current.sessionId)))
      .returning({ id: sessionTable.id });
    signedOutOthers = removed.length;
  }
  await audit(db, current.userId, 'password.changed', { signedOutOthers });
  void deps.mailer.send(passwordChanged(me.email, me.name, input.signOutOtherDevices)).catch((error: unknown) => {
    console.error('Could not send the password changed email:', error);
  });
  return { signedOutOthers };
}

/**
 * Emails the signed-in user a link to set or reset their password: how an account that signs in
 * with Google, Microsoft or Facebook adds a password, and the usual reset link otherwise.
 */
export async function sendPasswordLink(deps: AccountDeps, userId: string): Promise<{ sentTo: string }> {
  takeSensitive(deps, userId);
  const [me] = await deps.db.select({ email: user.email }).from(user).where(eq(user.id, userId));
  if (!me) throw new AccountError('This account no longer exists.', 404, 'not_found');
  await deps.auth.api.requestPasswordReset({ body: { email: me.email } });
  await audit(deps.db, userId, 'password.reset_requested');
  return { sentTo: me.email };
}
