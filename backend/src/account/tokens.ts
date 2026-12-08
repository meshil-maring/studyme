import { createHash, randomBytes } from 'node:crypto';

import { and, eq, gt, isNull, lt, or, isNotNull } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { accountTokens } from '../db/schema.ts';

// Single-use links the account emails out. The token is 32 random bytes; only its sha256 is stored,
// so the database alone can't be used to follow a link. A token works once, until it expires, and
// asking again replaces the earlier one.

export type TokenPurpose = 'email_change' | 'email_change_cancel' | 'delete_account';

export type TokenRow = typeof accountTokens.$inferSelect;

/** What tokens look like in links (base64url of 32 bytes). */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Makes a token for `purpose`; earlier unused ones of the same purpose stop working. */
export async function issueToken(
  db: Db,
  userId: string,
  purpose: TokenPurpose,
  minutes: number,
  data: Record<string, string> = {},
  now = new Date(),
): Promise<{ token: string; expiresAt: string }> {
  await revokeTokens(db, userId, [purpose], now);
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + minutes * 60_000).toISOString();
  await db.insert(accountTokens).values({ tokenHash: hashToken(token), userId, purpose, data, expiresAt, createdAt: now.toISOString() });
  return { token, expiresAt };
}

/** The token's row if it is for `purpose`, unused and not expired; null otherwise. Doesn't use it up. */
export async function findToken(db: Db, token: string, purpose: TokenPurpose, now = new Date()): Promise<TokenRow | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const [row] = await db
    .select()
    .from(accountTokens)
    .where(
      and(
        eq(accountTokens.tokenHash, hashToken(token)),
        eq(accountTokens.purpose, purpose),
        isNull(accountTokens.usedAt),
        gt(accountTokens.expiresAt, now.toISOString()),
      ),
    );
  return row ?? null;
}

/**
 * Uses the token up and returns its row, or null if it is not valid any more. Only one of two
 * requests racing with the same token gets the row.
 */
export async function consumeToken(db: Db, token: string, purpose: TokenPurpose, now = new Date()): Promise<TokenRow | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const [row] = await db
    .update(accountTokens)
    .set({ usedAt: now.toISOString() })
    .where(
      and(
        eq(accountTokens.tokenHash, hashToken(token)),
        eq(accountTokens.purpose, purpose),
        isNull(accountTokens.usedAt),
        gt(accountTokens.expiresAt, now.toISOString()),
      ),
    )
    .returning();
  return row ?? null;
}

/** Stops the user's unused tokens of these purposes from working. */
export async function revokeTokens(db: Db, userId: string, purposes: TokenPurpose[], now = new Date()): Promise<void> {
  for (const purpose of purposes) {
    await db
      .update(accountTokens)
      .set({ usedAt: now.toISOString() })
      .where(and(eq(accountTokens.userId, userId), eq(accountTokens.purpose, purpose), isNull(accountTokens.usedAt)));
  }
}

/** The user's live token of a purpose (for showing a pending email change). */
export async function liveToken(db: Db, userId: string, purpose: TokenPurpose, now = new Date()): Promise<TokenRow | null> {
  const [row] = await db
    .select()
    .from(accountTokens)
    .where(
      and(
        eq(accountTokens.userId, userId),
        eq(accountTokens.purpose, purpose),
        isNull(accountTokens.usedAt),
        gt(accountTokens.expiresAt, now.toISOString()),
      ),
    );
  return row ?? null;
}

/** Removes tokens that are used or expired for more than a day. */
export async function pruneTokens(db: Db, now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - 86_400_000).toISOString();
  await db.delete(accountTokens).where(or(lt(accountTokens.expiresAt, before), and(isNotNull(accountTokens.usedAt), lt(accountTokens.usedAt, before))));
}
