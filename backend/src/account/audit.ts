import { lt } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { accountAuditLog } from '../db/schema.ts';

// The account audit log: who changed what about their account, and when. Ids, kinds and counts only,
// never passwords, tokens, email addresses or photos.

export type AccountEvent =
  | 'profile.name_changed'
  | 'profile.privacy_changed'
  | 'avatar.approved'
  | 'avatar.rejected'
  | 'avatar.review'
  | 'avatar.review_approved'
  | 'avatar.review_rejected'
  | 'avatar.removed'
  | 'email.change_requested'
  | 'email.change_cancelled'
  | 'email.changed'
  | 'password.changed'
  | 'password.change_failed'
  | 'password.reset_requested'
  | 'sessions.revoked'
  | 'sessions.revoked_others'
  | 'storage.extra_files_deleted'
  | 'members.added'
  | 'members.removed'
  | 'account.deletion_requested'
  | 'account.deleted';

/** Writes one event. Never fails the request it describes. */
export async function audit(db: Db, userId: string, event: AccountEvent, detail?: Record<string, unknown>): Promise<void> {
  try {
    await db.insert(accountAuditLog).values({ userId, event, detail: detail ?? null });
  } catch (error) {
    console.error('Could not write the account audit log:', error);
  }
}

/** Removes events older than `days`. */
export async function pruneAudit(db: Db, days: number, now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - days * 86_400_000).toISOString();
  await db.delete(accountAuditLog).where(lt(accountAuditLog.createdAt, before));
}
