import { and, desc, eq, gt, ne } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { session } from '../db/schema.ts';
import { audit } from './audit.ts';
import { AccountError } from './errors.ts';

// Session Management Service: the devices signed in to the account, from Better Auth's session table
// (the only place sessions live: there is no cookie cache or secondary storage), so removing a row
// signs that device out on its next request. Session tokens are never sent to the app, only ids.

export type SessionView = {
  id: string;
  device: string;
  ipAddress: string | null;
  signedInAt: string;
  lastActiveAt: string;
  expiresAt: string;
  current: boolean;
};

/** "Chrome on Windows", "StudyMeAI app on Android", from a User-Agent header. */
export function describeDevice(userAgent: string | null | undefined): string {
  const ua = userAgent ?? '';
  if (!ua) return 'Unknown device';
  if (/okhttp/i.test(ua)) return 'StudyMeAI app on Android';
  if (/CFNetwork|Darwin/i.test(ua) && !/Mozilla/i.test(ua)) return 'StudyMeAI app on iPhone or iPad';
  if (/^Expo|expo/i.test(ua) && !/Mozilla/i.test(ua)) return 'StudyMeAI app';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\/|CriOS\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : null;
  const os = /iPhone|iPad|iPod/.test(ua)
    ? 'iPhone or iPad'
    : /Android/.test(ua)
      ? 'Android'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'Mac'
          : /CrOS/.test(ua)
            ? 'Chromebook'
            : /Linux/.test(ua)
              ? 'Linux'
              : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? 'Unknown device';
}

/** The account's signed-in devices that haven't expired, this one first, then the most recently active. */
export async function listSessions(db: Db, userId: string, currentId: string, now = new Date()): Promise<SessionView[]> {
  const rows = await db
    .select()
    .from(session)
    .where(and(eq(session.userId, userId), gt(session.expiresAt, now)))
    .orderBy(desc(session.updatedAt));
  return rows
    .map((r) => ({
      id: r.id,
      device: describeDevice(r.userAgent),
      ipAddress: r.ipAddress || null,
      signedInAt: new Date(r.createdAt).toISOString(),
      lastActiveAt: new Date(r.updatedAt ?? r.createdAt).toISOString(),
      expiresAt: new Date(r.expiresAt).toISOString(),
      current: r.id === currentId,
    }))
    .sort((a, b) => Number(b.current) - Number(a.current));
}

/** Signs one other device out. This device signs out with Sign out instead. */
export async function revokeSession(db: Db, userId: string, currentId: string, sessionId: string): Promise<void> {
  if (sessionId === currentId) throw new AccountError('To sign out of this device, use Sign out.', 400, 'current_session');
  const removed = await db
    .delete(session)
    .where(and(eq(session.id, sessionId), eq(session.userId, userId)))
    .returning({ id: session.id });
  // Someone else's session id answers the same as a missing one.
  if (removed.length === 0) throw new AccountError('That device is already signed out.', 404, 'not_found');
  await audit(db, userId, 'sessions.revoked', { count: 1 });
}

/** Signs out every device except this one. */
export async function revokeOtherSessions(db: Db, userId: string, currentId: string): Promise<number> {
  const removed = await db
    .delete(session)
    .where(and(eq(session.userId, userId), ne(session.id, currentId)))
    .returning({ id: session.id });
  await audit(db, userId, 'sessions.revoked_others', { count: removed.length });
  return removed.length;
}
