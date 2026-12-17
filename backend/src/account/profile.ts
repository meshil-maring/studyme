import { and, eq, ne } from 'drizzle-orm';

import type { AiModel } from '../ai/model.ts';
import type { Throttle } from '../ai/throttle.ts';
import type { Auth } from '../auth/auth.ts';
import type { PlayClient } from '../billing/google.ts';
import type { Db } from '../db/client.ts';
import { account, user, userProfiles } from '../db/schema.ts';
import type { Mailer } from '../email.ts';
import type { Env } from '../env.ts';
import type { FileStorage } from '../files/storage.ts';
import { planHolderOf } from '../members/household.ts';
import { audit } from './audit.ts';
import { AccountError } from './errors.ts';
import { liveToken } from './tokens.ts';

// Profile Service: the student's own profile (display name, photo, email, sign-in methods) and their
// privacy and notification choices. The name and email live on Better Auth's `user` row and are
// changed through Better Auth's adapter, so sessions and AI apps see the same values; the photo and
// choices live in `user_profiles`.

/** What every account service needs. */
export type AccountDeps = {
  db: Db;
  auth: Auth;
  env: Env;
  storage: FileStorage;
  mailer: Mailer;
  model: AiModel;
  /** Google Play, to stop a deleted account's subscription from renewing; null while billing is off. */
  play?: PlayClient | null;
  /** Per-user hourly limits on sensitive requests (email, password, deletion) and photo uploads. */
  limits: { sensitive: Throttle; avatars: Throttle };
};

/** Better Auth's internals: its adapter (users, sessions, accounts) and password hashing. */
export const authContext = (auth: Auth) => auth.$context;

// --- display name ------------------------------------------------------------------------

export const NAME_MIN = 2;
export const NAME_MAX = 50;

/**
 * Letters and marks of any script, digits, spaces, and the punctuation names use: apostrophes,
 * hyphens, full stops, middle dots, and the zero-width (non-)joiners Persian and Indic names need.
 */
const NAME_CHARS = /^[\p{L}\p{M}\p{N} '’ʼ‘\-‐‑.·・‌‍]+$/u;

/** Look-alike letters from other scripts, folded to Latin before looking for reserved words. */
const CONFUSABLES: Record<string, string> = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', һ: 'h', ӏ: 'l', т: 't', м: 'm', к: 'k', в: 'b', н: 'h',
  α: 'a', ο: 'o', ι: 'i', ν: 'v', ρ: 'p', τ: 't', κ: 'k', μ: 'm', ε: 'e', ɑ: 'a', ı: 'i',
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't',
};

/** Words that make a name look like the platform or its staff. */
const RESERVED_WORDS = new Set([
  'admin', 'administrator', 'sysadmin', 'moderator', 'mod', 'mods', 'staff', 'support', 'helpdesk', 'official', 'system', 'superuser',
]);
/** Joined-up spellings that are reserved anywhere in a name ("StudyMe Team", "Study-Me AI"). */
const RESERVED_ANYWHERE = ['studyme', 'studymeai'];

/** The name folded for comparison: compatibility forms, look-alikes and accents removed, lower case. */
function folded(name: string): string {
  return [...name.normalize('NFKC').toLowerCase()]
    .map((ch) => CONFUSABLES[ch] ?? ch)
    .join('')
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
}

/** True if the name pretends to be StudyMeAI or its staff. */
export function isReservedName(name: string): boolean {
  const words = folded(name).split(/[^a-z]+/).filter(Boolean);
  if (words.some((w) => RESERVED_WORDS.has(w))) return true;
  const joined = words.join('');
  return RESERVED_ANYWHERE.some((w) => joined.includes(w));
}

/**
 * Checks and tidies a display name: spaces trimmed and collapsed, 2–50 characters, letters from any
 * language, and nothing that pretends to be StudyMeAI or its staff. Returns the name to keep.
 */
export function checkDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') throw new AccountError('Enter a name.', 400, 'invalid_name');
  const name = raw.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (!name) throw new AccountError('Enter a name.', 400, 'invalid_name');
  const length = [...name].length;
  if (length < NAME_MIN) throw new AccountError(`Use at least ${NAME_MIN} characters.`, 400, 'invalid_name');
  if (length > NAME_MAX) throw new AccountError(`Use at most ${NAME_MAX} characters.`, 400, 'invalid_name');
  if (!NAME_CHARS.test(name)) {
    throw new AccountError("Use letters, numbers, spaces, apostrophes, hyphens and full stops only.", 400, 'invalid_name');
  }
  if (!/\p{L}/u.test(name)) throw new AccountError('Your name needs at least one letter.', 400, 'invalid_name');
  if (isReservedName(name)) {
    throw new AccountError("This name looks like it's from StudyMeAI or its team. Please choose another.", 400, 'reserved_name');
  }
  return name;
}

// --- reading the profile ------------------------------------------------------------------

export type ProfileRow = typeof userProfiles.$inferSelect;

export async function profileRow(db: Db, userId: string): Promise<ProfileRow | null> {
  const [row] = await db.select().from(userProfiles).where(eq(userProfiles.userId, userId));
  return row ?? null;
}

/** Changes the profile row, making it first if the user doesn't have one yet. */
export async function upsertProfile(db: Db, userId: string, values: Partial<Omit<ProfileRow, 'userId'>>): Promise<void> {
  await db
    .insert(userProfiles)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: userProfiles.userId, set: values });
}

/** How the user signs in: a password, and which providers (google, microsoft, …). */
export async function signInMethods(db: Db, userId: string) {
  const rows = await db
    .select({ providerId: account.providerId, password: account.password, updatedAt: account.updatedAt, createdAt: account.createdAt })
    .from(account)
    .where(eq(account.userId, userId));
  const credential = rows.find((r) => r.providerId === 'credential' && r.password);
  return {
    password: Boolean(credential),
    providers: rows.filter((r) => r.providerId !== 'credential').map((r) => r.providerId),
    /** When the password was last set (the credential account changes only when it is). */
    lastPasswordChange: credential ? new Date(credential.updatedAt ?? credential.createdAt).toISOString() : null,
  };
}

export type ProfileView = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  createdAt: string;
  profileUpdatedAt: string | null;
  /** Short-lived links to the approved photo; null = show the default avatar. */
  avatar: { url: string; thumbUrl: string; updatedAt: string | null } | null;
  /** A photo waiting for review (never shown to anyone until approved). */
  avatarReview: { submittedAt: string } | null;
  /** An email change waiting for its link to be opened. */
  pendingEmail: { email: string; expiresAt: string } | null;
  signIn: { password: boolean; providers: string[]; lastPasswordChange: string | null };
  privacy: { signInAlerts: boolean };
  limits: { avatarMaxBytes: number; avatarMinSide: number; passwordMinLength: number; passwordMaxLength: number; nameMax: number };
  /**
   * Set when a main account added this user to its plan (src/members): that account. Such a user has only a
   * name and photo here; `email` is a stand-in that can't receive mail, and it has no password or devices.
   */
  addedBy: { id: string; name: string } | null;
};

export const smallKey = (key: string) => `${key}-sm`;

/** Everything the Account screens show about the signed-in user. Only ever for the user themselves. */
export async function getProfile(deps: AccountDeps, userId: string): Promise<ProfileView> {
  const { db, storage, env } = deps;
  const [row] = await db.select().from(user).where(eq(user.id, userId));
  if (!row) throw new AccountError('This account no longer exists.', 404, 'not_found');
  const profile = await profileRow(db, userId);
  const pending = await liveToken(db, userId, 'email_change');
  const methods = await signInMethods(db, userId);
  const avatarKey = profile?.avatarKey ?? null;
  const holder = await planHolderOf(db, userId);
  const [main] = holder === userId ? [] : await db.select({ id: user.id, name: user.name }).from(user).where(eq(user.id, holder));
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: row.emailVerified,
    createdAt: new Date(row.createdAt).toISOString(),
    profileUpdatedAt: profile?.profileUpdatedAt ?? null,
    avatar: avatarKey
      ? {
          url: await storage.downloadUrl(avatarKey, 'image/webp'),
          thumbUrl: await storage.downloadUrl(smallKey(avatarKey), 'image/webp'),
          updatedAt: profile?.avatarUpdatedAt ?? null,
        }
      : null,
    avatarReview: profile?.pendingAvatarKey && profile.pendingAvatarAt ? { submittedAt: profile.pendingAvatarAt } : null,
    pendingEmail: pending?.data.newEmail ? { email: pending.data.newEmail, expiresAt: pending.expiresAt } : null,
    signIn: methods,
    privacy: { signInAlerts: profile?.signInAlerts ?? false },
    limits: {
      avatarMaxBytes: env.account.avatarMaxBytes,
      avatarMinSide: env.account.avatarMinSide,
      passwordMinLength: env.account.passwordMinLength,
      passwordMaxLength: env.account.passwordMaxLength,
      nameMax: NAME_MAX,
    },
    addedBy: main ?? null,
  };
}

// --- changing it ----------------------------------------------------------------------------

/** Changes the display name everywhere: sessions, the app, AI apps (through Better Auth's adapter). */
export async function updateDisplayName(deps: Pick<AccountDeps, 'db' | 'auth'>, userId: string, raw: unknown): Promise<string> {
  const name = checkDisplayName(raw);
  const ctx = await authContext(deps.auth);
  const [current] = await deps.db.select({ name: user.name }).from(user).where(eq(user.id, userId));
  if (!current) throw new AccountError('This account no longer exists.', 404, 'not_found');
  if (current.name === name) return name;
  await ctx.internalAdapter.updateUser(userId, { name });
  await upsertProfile(deps.db, userId, { profileUpdatedAt: new Date().toISOString() });
  await audit(deps.db, userId, 'profile.name_changed', { length: [...name].length });
  return name;
}

export async function updatePrivacy(deps: AccountDeps, userId: string, choices: { signInAlerts?: boolean }): Promise<void> {
  if (choices.signInAlerts === undefined) return;
  await upsertProfile(deps.db, userId, { signInAlerts: choices.signInAlerts });
  await audit(deps.db, userId, 'profile.privacy_changed', { signInAlerts: choices.signInAlerts });
}

/** True if another account already uses this email (compared in lower case, as Better Auth stores it). */
export async function emailInUse(db: Db, email: string, exceptUserId?: string): Promise<boolean> {
  const where = exceptUserId ? and(eq(user.email, email), ne(user.id, exceptUserId)) : eq(user.email, email);
  const [row] = await db.select({ id: user.id }).from(user).where(where);
  return Boolean(row);
}

/**
 * Re-authentication for a sensitive change: the current password for accounts that have one; for
 * accounts that sign in only with Google, Microsoft or Facebook, a sign-in in the last day.
 */
export async function requireReauth(
  deps: AccountDeps,
  session: { user: { id: string }; session: { createdAt: Date | string } },
  password: string | undefined,
): Promise<void> {
  const ctx = await authContext(deps.auth);
  const credential = await ctx.internalAdapter.findCredentialAccount(session.user.id);
  if (credential?.password) {
    if (!password) throw new AccountError('Enter your current password.', 401, 'password_required');
    if (password.length > deps.env.account.passwordMaxLength) throw new AccountError('Your password is not right.', 403, 'wrong_password');
    const ok = await ctx.password.verify({ hash: credential.password, password });
    if (!ok) throw new AccountError('Your password is not right.', 403, 'wrong_password');
    return;
  }
  const signedInAt = new Date(session.session.createdAt).getTime();
  if (Date.now() - signedInAt > 24 * 60 * 60 * 1000) {
    throw new AccountError('For your security, sign out and sign in again, then try once more.', 403, 'reauth_required');
  }
}

/** Throws a 429 if the user made too many sensitive requests this hour. */
export function takeSensitive(deps: AccountDeps, userId: string): void {
  if (deps.limits.sensitive.take(userId)) return;
  const wait = deps.limits.sensitive.waitSeconds(userId);
  throw new AccountError(`Too many requests. Try again in ${Math.ceil(wait / 60)} minute(s).`, 429, 'rate_limited', wait);
}
