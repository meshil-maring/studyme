import { and, eq, isNotNull } from 'drizzle-orm';

import { forgetRequests } from '../ai/log.ts';
import { renewingPurchases, stopRenewals } from '../billing/play.ts';
import { avatarModeration, files, user, userProfiles } from '../db/schema.ts';
import { addedUsersOf } from '../members/household.ts';
import { audit } from './audit.ts';
import { accountDeleted, confirmDeletion, maskEmail } from './emails.ts';
import { AccountError } from './errors.ts';
import { authContext, requireReauth, smallKey, takeSensitive, type AccountDeps } from './profile.ts';
import { consumeToken, issueToken, liveToken, revokeTokens } from './tokens.ts';

// Account Deletion Service. Deleting takes three deliberate steps, so it never happens by one stray tap:
//   1. in the app: type DELETE and re-authenticate (current password, or a recent sign-in);
//   2. a single-use link (1 hour) goes to the account's email;
//   3. the link opens a page on this server that says what will go, with a final button.
// Then everything goes at once: stored files (attachments, imported pages, profile photos) are removed
// from storage, and the user row is deleted, which removes every other row of theirs (notes, cards,
// decks, sync data, AI history and cache, learning paths, shared links, connected AI apps, sessions, the
// plan and free trial, AI credits and AI apps' daily counts) through the tables' ON DELETE CASCADE foreign
// keys. Its AI requests go just before, their cost added to each day's total in deleted_ai_spend, which
// holds nothing about the account, so the AI ceiling still counts what the provider billed. The users the
// account added to its plan (src/members) go first, each the same way. A plan
// bought through Google Play stops renewing, so nobody goes on paying for an account that is gone. Kept
// afterwards, with no email or content: the audit entry that the account was deleted,
// moderation decisions about its photos (ACCOUNT_AUDIT_DAYS), and what was bought through Google Play,
// without whose it was (play_purchases). An admin's email also stays on what they
// did on the admin pages (admin_actions) and on plan versions they published (plan_versions.created_by).

export const DELETE_PAGE = '/account/delete-account';
export const DELETE_LINK_MINUTES = 60;
export const CONFIRM_WORD = 'DELETE';

/** What deleting removes, for the app and the confirmation page. */
export const DELETION_SUMMARY = [
  'Your notes, notebooks and folders, and everything in them',
  'Your flashcards, decks, study history, quizzes and learning paths',
  'Files and pictures you attached or imported, and your profile photo',
  'Your AI assistant history, shared note links and connected AI apps',
  'Your plan or free trial, and your AI credits',
  'Your sign-in on every device',
];

/** The summary's line for an account that added users to its plan (src/members). */
export const ADDED_USERS_LINE = 'The users you added to your plan, and everything in theirs';

/**
 * DELETION_SUMMARY, the users the account added (when it has), and what happens to a Google Play subscription,
 * for a user who has one that renews. With billing switched off again (`play` missing) the server can't stop
 * it, so the student has to.
 */
export async function deletionSummary({ db, play }: Pick<AccountDeps, 'db' | 'play'>, userId: string): Promise<string[]> {
  const users = (await addedUsersOf(db, userId)).length > 0 ? [ADDED_USERS_LINE] : [];
  if ((await renewingPurchases(db, userId)).length === 0) return [...DELETION_SUMMARY, ...users];
  return [
    ...DELETION_SUMMARY,
    ...users,
    play
      ? "Your Google Play subscription: we stop it, so Google doesn't charge you again"
      : "Not your Google Play subscription: cancel it in Google Play first, or Google goes on charging you",
  ];
}

export async function requestDeletion(
  deps: AccountDeps,
  session: { user: { id: string }; session: { createdAt: Date | string } },
  input: { confirmation: string; password?: string },
): Promise<{ sentTo: string; expiresAt: string }> {
  const { db, env, mailer } = deps;
  const userId = session.user.id;
  if (input.confirmation.trim() !== CONFIRM_WORD) throw new AccountError(`Type ${CONFIRM_WORD} to confirm.`, 400, 'confirmation_required');
  takeSensitive(deps, userId);
  await requireReauth(deps, session, input.password);
  const [me] = await db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, userId));
  if (!me) throw new AccountError('This account no longer exists.', 404, 'not_found');
  const { token, expiresAt } = await issueToken(db, userId, 'delete_account', DELETE_LINK_MINUTES);
  void mailer.send(confirmDeletion(me.email, me.name, `${env.baseURL}${DELETE_PAGE}?token=${token}`)).catch((error: unknown) => {
    console.error('Could not send the delete-account email:', error);
  });
  await audit(db, userId, 'account.deletion_requested');
  return { sentTo: maskEmail(me.email), expiresAt };
}

/** A deletion link is waiting (the app shows it, with a way to cancel). */
export async function pendingDeletion(deps: AccountDeps, userId: string): Promise<{ expiresAt: string } | null> {
  const row = await liveToken(deps.db, userId, 'delete_account');
  return row ? { expiresAt: row.expiresAt } : null;
}

export async function cancelDeletion(deps: AccountDeps, userId: string): Promise<void> {
  await revokeTokens(deps.db, userId, ['delete_account']);
}

/** The deletion link's final button. */
export async function confirmDeletionLink(deps: AccountDeps, token: string): Promise<void> {
  const row = await consumeToken(deps.db, token, 'delete_account');
  if (!row) throw new AccountError('This link has expired or was already used. Ask again in StudyMeAI if you still want to delete your account.', 410, 'expired');
  await deleteAccount(deps, row.userId);
}

/** Deletes the account and everything in it, and the users it added to its plan with everything in theirs. */
export async function deleteAccount(
  deps: Pick<AccountDeps, 'db' | 'auth' | 'storage' | 'mailer' | 'env' | 'play'>,
  userId: string,
): Promise<{ files: number; storageFailures: number }> {
  const { db, mailer } = deps;
  const [me] = await db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, userId));
  if (!me) throw new AccountError('This account no longer exists.', 404, 'not_found');

  // Its users first: the account can't go while it has any (account_members' foreign key).
  const added = await addedUsersOf(db, userId);
  let removed = 0;
  const failed: string[] = [];
  for (const { id } of added) {
    const gone = await eraseUser(deps, id);
    removed += gone.files;
    failed.push(...gone.failed);
  }

  const renewing = await renewingPurchases(db, userId);
  const gone = await eraseUser(deps, userId);
  removed += gone.files;
  failed.push(...gone.failed);

  // Only now, so a deletion that failed leaves the student's plan as it was.
  if (deps.play) await stopRenewals(db, deps.play, renewing);

  // Storage that couldn't be removed is listed (keys hold the user id, never content) for clean-up by hand.
  await audit(db, userId, 'account.deleted', {
    files: removed,
    storageFailures: failed.length,
    ...(added.length > 0 ? { users: added.length } : {}),
    ...(failed.length > 0 ? { leftInStorage: failed.slice(0, 200) } : {}),
  });
  void mailer.send(accountDeleted(me.email, me.name)).catch((error: unknown) => {
    console.error('Could not send the account deleted email:', error);
  });
  return { files: removed, storageFailures: failed.length };
}

/**
 * Removes one user and everything in it: its stored files and photos, its AI requests (their cost kept as day
 * totals), its sessions, then its row, which takes every other row of its with it. For deleting an account, and
 * a user an account added (src/members). Throws when the row is still there afterwards. `failed`: storage keys
 * that couldn't be removed.
 */
export async function eraseUser(
  deps: Pick<AccountDeps, 'db' | 'auth' | 'storage' | 'env'>,
  userId: string,
): Promise<{ files: number; failed: string[] }> {
  const { db, storage, env } = deps;
  // Files in storage don't go with the rows, so remove them first.
  const keys = new Set<string>();
  for (const f of await db.select({ key: files.key }).from(files).where(eq(files.userId, userId))) keys.add(f.key);
  const [profile] = await db.select().from(userProfiles).where(eq(userProfiles.userId, userId));
  if (profile?.avatarKey) [profile.avatarKey, smallKey(profile.avatarKey)].forEach((k) => keys.add(k));
  if (profile?.pendingAvatarKey) keys.add(profile.pendingAvatarKey);
  const waiting = await db
    .select({ key: avatarModeration.storageKey })
    .from(avatarModeration)
    .where(and(eq(avatarModeration.userId, userId), isNotNull(avatarModeration.storageKey)));
  for (const w of waiting) if (w.key) keys.add(w.key);

  const failed: string[] = [];
  for (const key of keys) {
    try {
      await storage.remove(key);
    } catch (error) {
      failed.push(key);
      console.error(`Account deletion: could not remove ${key}:`, error);
    }
  }
  await db
    .update(avatarModeration)
    .set({ storageKey: null, status: 'account_deleted' })
    .where(and(eq(avatarModeration.userId, userId), eq(avatarModeration.status, 'review')));

  // Its AI requests, their cost kept as day totals with nothing about the account (src/ai/log.ts). If
  // that can't be written, the account is deleted all the same, and the month's AI spend misses its cost.
  await forgetRequests(db, userId, env.ai.prices).catch((error: unknown) => {
    console.error('Account deletion: could not keep what its AI requests cost:', error);
  });

  // Through Better Auth, so its own hooks and caches see it; the foreign keys remove the rest.
  const ctx = await authContext(deps.auth);
  await ctx.internalAdapter.deleteUserSessions(userId);
  await ctx.internalAdapter.deleteUser(userId);
  const [left] = await db.select({ id: user.id }).from(user).where(eq(user.id, userId));
  if (left) throw new AccountError('The account could not be deleted. Please try again.', 502, 'delete_failed');
  return { files: keys.size, failed };
}
