import { createHash, randomUUID } from 'node:crypto';

import { and, eq, isNotNull, lt } from 'drizzle-orm';
import sharp from 'sharp';

import type { Db } from '../db/client.ts';
import { avatarModeration, userProfiles } from '../db/schema.ts';
import type { AccountConfig } from '../env.ts';
import { checkImage, ImageError, mb } from '../files/images.ts';
import type { FileStorage } from '../files/storage.ts';
import { audit } from './audit.ts';
import { AccountError } from './errors.ts';
import { rejectionMessage, REVIEW_MESSAGE, type Category, type Moderator } from './moderation.ts';
import { profileRow, smallKey, upsertProfile, type AccountDeps } from './profile.ts';

// Profile Photo Upload Service. A photo is taken only as PNG, JPEG or WebP, judged by its bytes (not its
// name or the type the app says). It is decoded in full (a damaged file is refused), turned upright,
// cut to the square the student chose in the app's circle crop, and drawn again as a 512 px WebP with a
// 128 px copy: re-encoding drops EXIF (location, camera) and anything hidden in the file. The new
// picture is checked by moderation before it is stored; only approved photos are ever shown.
//
// Storage keys: a/<user id>/<photo id> and a/<user id>/<photo id>-sm; a photo waiting for review is at
// a/<user id>/r-<photo id>. The app gets short-lived links to its own photo only (GET /api/account/profile).

/**
 * The square of the (upright) photo to keep, as fractions, so it doesn't matter how big the app thought
 * the photo was: `x` and `y` are its top-left corner (of the width and height), `size` its side (of the
 * shorter side; 1 = as big as it can be). Missing = the biggest centred square.
 */
export type Crop = { x: number; y: number; size: number };

/** The crop in pixels, kept inside the photo. */
export function cropSquare(crop: Crop | null, width: number, height: number): { x: number; y: number; size: number } {
  const shorter = Math.min(width, height);
  if (!crop) return { x: Math.floor((width - shorter) / 2), y: Math.floor((height - shorter) / 2), size: shorter };
  const size = Math.max(1, Math.min(shorter, Math.round(crop.size * shorter)));
  const x = Math.min(Math.max(0, Math.round(crop.x * width)), width - size);
  const y = Math.min(Math.max(0, Math.round(crop.y * height)), height - size);
  return { x, y, size };
}

export type ProcessedAvatar = { large: Buffer; small: Buffer; hash: string };

const avatarKey = (userId: string, id: string) => `a/${userId}/${id}`;
const reviewKey = (userId: string, id: string) => `a/${userId}/r-${id}`;

function decoder(bytes: Uint8Array, config: AccountConfig) {
  return sharp(bytes, { autoOrient: true, failOn: 'error', limitInputPixels: config.avatarMaxSide * config.avatarMaxSide });
}

/** Checks, crops and re-encodes an uploaded photo. Throws AccountError with what to fix. */
export async function processAvatar(bytes: Uint8Array, declaredType: string | null, crop: Crop | null, config: AccountConfig): Promise<ProcessedAvatar> {
  let checked;
  try {
    checked = checkImage(bytes, config.avatarMaxBytes, declaredType);
  } catch (error) {
    if (error instanceof ImageError) {
      const status = error.status === 413 ? 413 : 415;
      throw new AccountError(
        status === 413 ? `Photos can be up to ${mb(config.avatarMaxBytes)}.` : 'Choose a JPG, PNG or WebP photo.',
        status,
        status === 413 ? 'too_large' : 'unsupported_image',
      );
    }
    throw error;
  }
  if (checked.width > config.avatarMaxSide || checked.height > config.avatarMaxSide) {
    throw new AccountError(`Photos can be at most ${config.avatarMaxSide} pixels wide or tall.`, 413, 'too_large');
  }

  let width: number;
  let height: number;
  try {
    const meta = await decoder(bytes, config).metadata();
    width = meta.autoOrient?.width ?? meta.width ?? 0;
    height = meta.autoOrient?.height ?? meta.height ?? 0;
  } catch {
    throw new AccountError('This image is damaged and could not be opened. Choose another one.', 415, 'damaged_image');
  }
  if (Math.min(width, height) < config.avatarMinSide) {
    throw new AccountError(`Photos need to be at least ${config.avatarMinSide} × ${config.avatarMinSide} pixels.`, 400, 'too_small');
  }

  const square = cropSquare(crop, width, height);
  if (square.size < config.avatarMinSide) {
    throw new AccountError(`Zoom out a little: the circle needs at least ${config.avatarMinSide} pixels of the photo.`, 400, 'too_small');
  }

  try {
    // Decoding everything (failOn: 'error') is what catches a damaged file; WebP output has no metadata.
    const large = await decoder(bytes, config)
      .extract({ left: square.x, top: square.y, width: square.size, height: square.size })
      .resize(config.avatarSize, config.avatarSize, { fit: 'cover' })
      .webp({ quality: 85 })
      .toBuffer();
    const small = await sharp(large).resize(config.avatarThumbSize, config.avatarThumbSize).webp({ quality: 80 }).toBuffer();
    return { large, small, hash: createHash('sha256').update(large).digest('hex') };
  } catch {
    throw new AccountError('This image is damaged and could not be opened. Choose another one.', 415, 'damaged_image');
  }
}

export type AvatarResult =
  | { status: 'approved' }
  | { status: 'rejected'; reason: Category | null; message: string }
  | { status: 'review'; message: string };

async function removeQuietly(storage: FileStorage, keys: (string | null | undefined)[]): Promise<void> {
  for (const key of keys) {
    if (!key) continue;
    await storage.remove(key).catch((error: unknown) => console.error(`Could not remove ${key}:`, error));
  }
}

/** Withdraws a photo waiting for review (a newer one replaced it, or the student removed it). */
async function dropPending(db: Db, storage: FileStorage, userId: string): Promise<void> {
  const profile = await profileRow(db, userId);
  if (!profile?.pendingAvatarKey) return;
  await removeQuietly(storage, [profile.pendingAvatarKey]);
  if (profile.pendingModerationId) {
    await db
      .update(avatarModeration)
      .set({ status: 'review_withdrawn', storageKey: null })
      .where(and(eq(avatarModeration.id, profile.pendingModerationId), eq(avatarModeration.status, 'review')));
  }
  await upsertProfile(db, userId, { pendingAvatarKey: null, pendingAvatarAt: null, pendingModerationId: null });
}

/** Makes `large` the user's photo and removes the one it replaces. */
async function publish(db: Db, storage: FileStorage, config: AccountConfig, userId: string, large: Buffer, small?: Buffer): Promise<void> {
  const key = avatarKey(userId, randomUUID());
  await storage.put(key, large, 'image/webp');
  await storage.put(smallKey(key), small ?? (await sharp(large).resize(config.avatarThumbSize, config.avatarThumbSize).webp({ quality: 80 }).toBuffer()), 'image/webp');
  const before = await profileRow(db, userId);
  const now = new Date().toISOString();
  await upsertProfile(db, userId, { avatarKey: key, avatarUpdatedAt: now, profileUpdatedAt: now });
  if (before?.avatarKey) await removeQuietly(storage, [before.avatarKey, smallKey(before.avatarKey)]);
}

/**
 * Takes a new profile photo: processes it, has it checked, and keeps it only if it passes. A rejected
 * photo is thrown away at once; one moderation is unsure about waits, hidden, for review.
 */
export async function uploadAvatar(
  deps: AccountDeps & { moderator: Moderator },
  userId: string,
  bytes: Uint8Array,
  declaredType: string | null,
  crop: Crop | null,
): Promise<AvatarResult> {
  const { db, storage, env, moderator, limits } = deps;
  if (!limits.avatars.take(userId)) {
    const wait = limits.avatars.waitSeconds(userId);
    throw new AccountError(`You've changed your photo a lot this hour. Try again in ${Math.ceil(wait / 60)} minute(s).`, 429, 'rate_limited', wait);
  }
  const photo = await processAvatar(bytes, declaredType, crop, env.account);
  const decision = await moderator.check(photo.large, userId);
  const record = { userId, reason: decision.reason, scores: decision.scores as Record<string, number>, checkedBy: decision.checkedBy.join(' '), imageHash: photo.hash };

  if (decision.outcome === 'rejected') {
    await db.insert(avatarModeration).values({ ...record, status: 'rejected' });
    await audit(db, userId, 'avatar.rejected', { reason: decision.reason });
    return { status: 'rejected', reason: decision.reason, message: rejectionMessage(decision.reason) };
  }

  if (decision.outcome === 'review') {
    await dropPending(db, storage, userId);
    const key = reviewKey(userId, randomUUID());
    await storage.put(key, photo.large, 'image/webp');
    const [row] = await db.insert(avatarModeration).values({ ...record, status: 'review', storageKey: key }).returning({ id: avatarModeration.id });
    await upsertProfile(db, userId, { pendingAvatarKey: key, pendingAvatarAt: new Date().toISOString(), pendingModerationId: row.id });
    await audit(db, userId, 'avatar.review', { moderationId: row.id });
    return { status: 'review', message: REVIEW_MESSAGE };
  }

  await dropPending(db, storage, userId);
  await publish(db, storage, env.account, userId, photo.large, photo.small);
  await db.insert(avatarModeration).values({ ...record, status: 'approved' });
  await audit(db, userId, 'avatar.approved');
  return { status: 'approved' };
}

/** Removes the profile photo (and one waiting for review): the default avatar shows again. */
export async function removeAvatar(deps: Pick<AccountDeps, 'db' | 'storage'>, userId: string): Promise<void> {
  const { db, storage } = deps;
  await dropPending(db, storage, userId);
  const profile = await profileRow(db, userId);
  if (!profile?.avatarKey) return;
  await upsertProfile(db, userId, { avatarKey: null, avatarUpdatedAt: new Date().toISOString(), profileUpdatedAt: new Date().toISOString() });
  await removeQuietly(storage, [profile.avatarKey, smallKey(profile.avatarKey)]);
  await audit(db, userId, 'avatar.removed');
}

// --- review by a person (scripts/avatar-review.ts) ---------------------------------------------

export type ReviewItem = { id: number; userId: string; reason: string | null; checkedBy: string; createdAt: string; storageKey: string };

/** Photos waiting for a person, oldest first. */
export async function pendingReviews(db: Db): Promise<ReviewItem[]> {
  const rows = await db
    .select()
    .from(avatarModeration)
    .where(and(eq(avatarModeration.status, 'review'), isNotNull(avatarModeration.storageKey)))
    .orderBy(avatarModeration.createdAt);
  return rows.map((r) => ({ id: r.id, userId: r.userId, reason: r.reason, checkedBy: r.checkedBy, createdAt: r.createdAt, storageKey: r.storageKey! }));
}

/** A person's decision on a photo waiting for review. Approving publishes it, unless a newer one replaced it. */
export async function decideReview(
  deps: { db: Db; storage: FileStorage; config: AccountConfig },
  moderationId: number,
  decision: 'approve' | 'reject',
  reviewer: string,
): Promise<'approved' | 'rejected'> {
  const { db, storage, config } = deps;
  const [row] = await db.select().from(avatarModeration).where(and(eq(avatarModeration.id, moderationId), eq(avatarModeration.status, 'review')));
  if (!row?.storageKey) throw new Error(`No photo waiting for review with id ${moderationId}.`);
  const profile = await db.select().from(userProfiles).where(eq(userProfiles.userId, row.userId)).then((r) => r[0]);
  const stillPending = profile?.pendingModerationId === row.id;
  const reviewedAt = new Date().toISOString();

  if (decision === 'approve' && stillPending) {
    const large = await storage.read(row.storageKey);
    if (!large) throw new Error('The photo waiting for review is missing from storage.');
    await publish(db, storage, config, row.userId, Buffer.from(large));
  }
  await removeQuietly(storage, [row.storageKey]);
  if (stillPending) await upsertProfile(db, row.userId, { pendingAvatarKey: null, pendingAvatarAt: null, pendingModerationId: null });
  const status = decision === 'approve' ? 'review_approved' : 'review_rejected';
  await db.update(avatarModeration).set({ status, storageKey: null, reviewedAt, reviewedBy: reviewer.slice(0, 100) }).where(eq(avatarModeration.id, row.id));
  await audit(db, row.userId, decision === 'approve' ? 'avatar.review_approved' : 'avatar.review_rejected', { moderationId: row.id });
  return decision === 'approve' ? 'approved' : 'rejected';
}

/** Photos left unreviewed for MODERATION_REVIEW_DAYS are dropped: they were never shown. */
export async function expireReviews(deps: { db: Db; storage: FileStorage }, days: number, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = await deps.db
    .select()
    .from(avatarModeration)
    .where(and(eq(avatarModeration.status, 'review'), lt(avatarModeration.createdAt, before)));
  for (const row of rows) {
    await removeQuietly(deps.storage, [row.storageKey]);
    await deps.db.update(avatarModeration).set({ status: 'review_expired', storageKey: null }).where(eq(avatarModeration.id, row.id));
    await deps.db
      .update(userProfiles)
      .set({ pendingAvatarKey: null, pendingAvatarAt: null, pendingModerationId: null })
      .where(eq(userProfiles.pendingModerationId, row.id));
  }
  return rows.length;
}
