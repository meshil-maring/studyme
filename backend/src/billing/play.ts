import { randomUUID } from 'node:crypto';

import { and, asc, eq, inArray, isNotNull, isNull, lt, notInArray, or, sql } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { planVersions, playPurchases, subscriptions, user } from '../db/schema.ts';
import { notePlayOffer } from '../offers/service.ts';
import { currentPlan, planOf, type UserPlan } from '../plans/service.ts';
import { lockUser } from '../sync/sync.ts';
import { PlayError, type PlayClient, type PlayPurchase } from './google.ts';
import { planOfProduct, playAccountId } from './products.ts';

// Plans bought through Google Play (docs/billing-design.md). Nothing here trusts the app or a
// notification: both only say which purchase to look at, and every change comes from asking Google about it.
// So the same purchase can be handled any number of times, in any order, with the same result.
//
// A purchase (play_purchases) gives its buyer a subscription (source 'play') that ends when the paid
// period does. Each renewal moves that end on. When Google takes access away (payment on hold, paused,
// refunded), the subscription ends at once, and a later recovery starts another. One bought with a Google
// Play offer that is one of ours takes a place on it (src/offers).

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const HOUR = 3_600_000;
/** Purchases nothing more happens to. */
const FINISHED = ['expired', 'replaced'];
/** States with access to the plan. */
const WITH_ACCESS = ['active', 'grace', 'canceled'];
/**
 * How long a plan is kept past its end while Google still calls the purchase active: it goes on trying a
 * failed payment for a day before it says so. The hourly check moves it on, or ends it.
 */
const STILL_ACTIVE_MS = 2 * HOUR;

export type Refusal = 'purchase_other_account' | 'purchase_not_active' | 'unknown_product';
type Outcome = { ok: true; userId: string | null } | { ok: false; code: Refusal };

/** Enough of a purchase token to find it by, for the log. */
const short = (purchaseToken: string) => `…${purchaseToken.slice(-8)}`;

/**
 * Records a purchase the app sent for the signed-in user: asks Google about it, gives the plan, and tells
 * Google it was received. Sending the same one again changes nothing.
 */
export async function recordPlayPurchase(
  db: Db,
  play: PlayClient,
  userId: string,
  purchaseToken: string,
  now = new Date(),
): Promise<{ ok: true; plan: UserPlan } | { ok: false; code: Refusal }> {
  const purchase = await play.getPurchase(purchaseToken);
  if (!purchase) {
    console.warn(`Google Play doesn't know purchase ${short(purchaseToken)}, which the app sent.`);
    return { ok: false, code: 'purchase_not_active' };
  }
  const outcome = await apply(db, purchaseToken, purchase, { userId, now });
  if (!outcome.ok) return outcome;
  await acknowledge(db, play, purchaseToken, purchase, now);
  return { ok: true, plan: await planOf(db, userId, now) };
}

/**
 * Brings one purchase in line with what Google says now: after a notification about it, or on the hourly
 * check. One the app never sent (closed too early) is recorded here too, for the account it was bought for.
 */
export async function refreshPlayPurchase(db: Db, play: PlayClient, purchaseToken: string, now = new Date()): Promise<void> {
  const purchase = await play.getPurchase(purchaseToken);
  if (!purchase) {
    // Google forgets a purchase 60 days after it expires. Its subscription ended by itself.
    await db
      .update(playPurchases)
      .set({ checkedAt: now.toISOString(), state: sql`CASE WHEN ${playPurchases.expiresAt} <= ${now.toISOString()}::timestamptz THEN 'expired' ELSE ${playPurchases.state} END` })
      .where(and(eq(playPurchases.purchaseToken, purchaseToken), notInArray(playPurchases.state, FINISHED)));
    return;
  }
  const outcome = await apply(db, purchaseToken, purchase, { userId: null, now });
  if (outcome.ok) await acknowledge(db, play, purchaseToken, purchase, now);
  else if (outcome.code !== 'purchase_not_active') console.error(`Google Play purchase ${short(purchaseToken)} could not be recorded: ${outcome.code}, product ${purchase.productId}.`);
}

/** Tells Google the purchase was received, once the plan is given. A failure waits for the hourly check. */
async function acknowledge(db: Db, play: PlayClient, purchaseToken: string, purchase: PlayPurchase, now: Date): Promise<void> {
  const [row] = await db.select().from(playPurchases).where(eq(playPurchases.purchaseToken, purchaseToken));
  if (!row || row.acknowledgedAt || !WITH_ACCESS.includes(row.state)) return;
  if (!purchase.acknowledged) {
    try {
      await play.acknowledge(purchase.productId, purchaseToken);
    } catch (error) {
      console.error(`Could not acknowledge Google Play purchase ${short(purchaseToken)}; trying again within the hour:`, error);
      return;
    }
  }
  await db.update(playPurchases).set({ acknowledgedAt: now.toISOString() }).where(eq(playPurchases.purchaseToken, purchaseToken));
}

/**
 * Saves what Google said about a purchase (asked at `now`) and brings its subscription in line. `userId`:
 * who the app says bought it, or null when nobody did, and Google's account id decides.
 */
async function apply(db: Db, purchaseToken: string, purchase: PlayPurchase, { userId, now }: { userId: string | null; now: Date }): Promise<Outcome> {
  const plan = planOfProduct(purchase.productId);
  if (!plan) return { ok: false, code: 'unknown_product' };
  const at = now.toISOString();
  return db.transaction(async (tx): Promise<Outcome> => {
    // One purchase is handled at a time (the app and a notification often bring it at the same moment).
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('play_purchases'), hashtext(${purchaseToken}))`);
    const [stored] = await tx.select().from(playPurchases).where(eq(playPurchases.purchaseToken, purchaseToken));
    const [linked] = purchase.linkedPurchaseToken
      ? await tx.select().from(playPurchases).where(eq(playPurchases.purchaseToken, purchase.linkedPurchaseToken))
      : [];

    if (userId && purchase.accountId && purchase.accountId !== playAccountId(userId)) return { ok: false, code: 'purchase_other_account' };
    if (userId && stored && stored.userId !== userId) return { ok: false, code: 'purchase_other_account' };
    // Without an account id from Google, a change of plan belongs to whoever had the plan before.
    if (userId && !stored && !purchase.accountId && linked && linked.userId !== userId) return { ok: false, code: 'purchase_other_account' };
    // Another purchase took its place, or a newer answer from Google is already saved.
    if (stored && (stored.state === 'replaced' || Date.parse(stored.checkedAt) > now.getTime())) return { ok: true, userId: stored.userId };

    const hasAccess = purchase.state === 'active' || purchase.state === 'grace' || (purchase.state === 'canceled' && (purchase.expiresAt?.getTime() ?? 0) > now.getTime());
    if (!stored && !hasAccess) return { ok: false, code: 'purchase_not_active' };
    const owner = stored ? stored.userId : (userId ?? (await ownerOf(tx, purchase.accountId)) ?? linked?.userId ?? null);
    if (!stored && !owner) return { ok: false, code: 'purchase_other_account' };

    let subscriptionId = stored?.subscriptionId ?? null;
    if (owner) {
      await lockUser(tx, owner); // the lock deleting extra files takes (src/files/retention.ts)
      subscriptionId = await syncSubscription(tx, { owner, plan, purchase, stored, linked, hasAccess, now });
      if (linked && hasAccess && linked.state !== 'replaced') {
        await endNow(tx, linked.subscriptionId, at);
        await tx.update(playPurchases).set({ state: 'replaced', autoRenewing: false }).where(eq(playPurchases.purchaseToken, linked.purchaseToken));
      }
    }
    const saved = {
      productId: purchase.productId,
      basePlanId: purchase.basePlanId,
      state: purchase.state,
      expiresAt: purchase.expiresAt?.toISOString() ?? null,
      autoRenewing: purchase.autoRenewing,
      orderId: purchase.orderId ?? stored?.orderId ?? null,
      linkedPurchaseToken: purchase.linkedPurchaseToken,
      subscriptionId,
      testPurchase: purchase.testPurchase,
      regionCode: purchase.regionCode,
      currency: purchase.currency,
      checkedAt: at,
    };
    await tx
      .insert(playPurchases)
      .values({ purchaseToken, userId: owner, ...saved })
      .onConflictDoUpdate({ target: playPurchases.purchaseToken, set: saved });
    if (owner && hasAccess) {
      await notePlayOffer(tx, { owner, productId: purchase.productId, basePlanId: purchase.basePlanId, offerId: purchase.offerId, purchaseToken, now });
    }
    return { ok: true, userId: owner };
  });
}

type PurchaseRow = typeof playPurchases.$inferSelect;

/** Gives, moves on or ends the purchase's subscription. Returns the one it has now. */
async function syncSubscription(
  tx: Tx,
  { owner, plan, purchase, stored, linked, hasAccess, now }: {
    owner: string;
    plan: NonNullable<ReturnType<typeof planOfProduct>>;
    purchase: PlayPurchase;
    stored: PurchaseRow | undefined;
    linked: PurchaseRow | undefined;
    hasAccess: boolean;
    now: Date;
  },
): Promise<string | null> {
  const at = now.toISOString();
  const current = await subscriptionWithPlan(tx, stored?.subscriptionId ?? null);
  if (!hasAccess) {
    await endNow(tx, current?.id ?? null, at);
    return current?.id ?? null;
  }
  const paidUntil = purchase.expiresAt?.getTime() ?? 0;
  const endsAt = new Date(paidUntil > now.getTime() ? paidUntil : now.getTime() + STILL_ACTIVE_MS).toISOString();
  // Google never took access away since, so it is the same stretch, even if a renewal is only seen now.
  const unbroken = stored !== undefined && WITH_ACCESS.includes(stored.state);
  if (current && !current.revokedAt && current.plan === plan && unbroken) {
    await tx.update(subscriptions).set({ endsAt }).where(eq(subscriptions.id, current.id));
    return current.id;
  }
  await endNow(tx, current?.id ?? null, at);
  // Back after a pause or a failed payment, or waiting out this period before a smaller plan: the terms it
  // was bought on. Anything else is a new sale, on the plan's newest terms.
  const before = current ?? (purchase.changesLater ? await subscriptionWithPlan(tx, linked?.subscriptionId ?? null) : null);
  const planVersionId = before?.plan === plan ? before.planVersionId : (await currentPlan(tx as unknown as Db, plan)).versionId;
  const id = randomUUID();
  await tx.insert(subscriptions).values({ id, userId: owner, planVersionId, source: 'play', startsAt: at, endsAt });
  return id;
}

async function subscriptionWithPlan(tx: Tx, id: string | null) {
  if (!id) return null;
  const [row] = await tx
    .select({ id: subscriptions.id, revokedAt: subscriptions.revokedAt, planVersionId: subscriptions.planVersionId, plan: planVersions.plan })
    .from(subscriptions)
    .innerJoin(planVersions, eq(planVersions.id, subscriptions.planVersionId))
    .where(eq(subscriptions.id, id));
  return row ?? null;
}

/** Ends a subscription at `at` if it is still running. What it gave until then stays in its history. */
async function endNow(tx: Tx, id: string | null, at: string): Promise<void> {
  if (!id) return;
  await tx
    .update(subscriptions)
    .set({ endsAt: at })
    .where(and(eq(subscriptions.id, id), or(isNull(subscriptions.endsAt), sql`${subscriptions.endsAt} > ${at}::timestamptz`)));
}

/** The user whose playAccountId this is, or null. */
async function ownerOf(tx: Tx, accountId: string | null): Promise<string | null> {
  if (!accountId) return null;
  const [row] = await tx
    .select({ id: user.id })
    .from(user)
    .where(sql`encode(sha256(convert_to(${user.id}, 'UTF8')), 'hex') = ${accountId}`);
  return row?.id ?? null;
}

/** What an hourly check did. `error`: why it stopped early (the next one goes on). */
export type PlaySweep = { checked: number; stopped: number; failed: number; error?: unknown };

/** Google can't be reached, is down or over its limit, or doesn't take our sign-in: the next request would fail too. */
const googleIsOut = (error: unknown) => error instanceof PlayError && (error.status === 0 || error.status >= 500 || [401, 403, 429].includes(error.status));

/**
 * The hourly check, in case a notification was lost: asks Google again about purchases about to end or
 * just ended, ones not acknowledged yet, and every other live one once a day. It also stops the renewal of
 * purchases whose account was deleted. It stops when Google is out; a purchase with a problem of its own is
 * logged and passed over, so it can't hold up the rest.
 */
export async function sweepPlayPurchases(db: Db, play: PlayClient, { now = new Date(), limit = 500 }: { now?: Date; limit?: number } = {}): Promise<PlaySweep> {
  const run: PlaySweep = { checked: 0, stopped: 0, failed: 0 };
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const due = await db
    .select({ purchaseToken: playPurchases.purchaseToken })
    .from(playPurchases)
    .where(
      and(
        isNotNull(playPurchases.userId),
        notInArray(playPurchases.state, FINISHED),
        or(
          lt(playPurchases.checkedAt, ago(24 * HOUR)),
          and(lt(playPurchases.expiresAt, ago(-1.5 * HOUR)), inArray(playPurchases.state, WITH_ACCESS), lt(playPurchases.checkedAt, ago(HOUR / 2))),
          and(isNull(playPurchases.acknowledgedAt), inArray(playPurchases.state, WITH_ACCESS)),
        ),
      ),
    )
    .orderBy(asc(playPurchases.checkedAt))
    .limit(limit);
  /** Does one purchase; false when the run has to stop. */
  const attempt = async (purchaseToken: string, work: () => Promise<void>): Promise<boolean> => {
    try {
      await work();
      return true;
    } catch (error) {
      run.failed++;
      if (googleIsOut(error)) {
        run.error = error;
        return false;
      }
      console.error(`Could not check Google Play purchase ${short(purchaseToken)}:`, error);
      return true;
    }
  };
  for (const { purchaseToken } of due) {
    const go = await attempt(purchaseToken, async () => {
      await refreshPlayPurchase(db, play, purchaseToken, now);
      run.checked++;
    });
    if (!go) return run;
  }
  const orphans = await db
    .select({ purchaseToken: playPurchases.purchaseToken })
    .from(playPurchases)
    .where(and(isNull(playPurchases.userId), eq(playPurchases.autoRenewing, true), notInArray(playPurchases.state, FINISHED)));
  for (const { purchaseToken } of orphans) {
    const go = await attempt(purchaseToken, async () => {
      if (await stopRenewal(db, play, purchaseToken, now)) run.stopped++;
    });
    if (!go) return run;
  }
  return run;
}

/**
 * Stops Google charging for a purchase whose account is deleted; what is paid for runs out by itself.
 * Returns whether it was still renewing.
 */
async function stopRenewal(db: Db, play: PlayClient, purchaseToken: string, now: Date): Promise<boolean> {
  const purchase = await play.getPurchase(purchaseToken);
  const renews = purchase !== null && purchase.autoRenewing && purchase.state !== 'expired';
  if (renews) await play.stopRenewal(purchaseToken);
  await db
    .update(playPurchases)
    .set({ autoRenewing: false, state: purchase?.state ?? 'expired', checkedAt: now.toISOString() })
    .where(eq(playPurchases.purchaseToken, purchaseToken));
  return renews;
}

/** The user's purchases that Google will go on charging for. */
export async function renewingPurchases(db: Db, userId: string): Promise<string[]> {
  const rows = await db
    .select({ purchaseToken: playPurchases.purchaseToken })
    .from(playPurchases)
    .where(and(eq(playPurchases.userId, userId), eq(playPurchases.autoRenewing, true), notInArray(playPurchases.state, FINISHED)));
  return rows.map((row) => row.purchaseToken);
}

/**
 * Stops the renewals of an account that was just deleted. One that can't be stopped now is tried again by
 * the hourly check, which finds it by its missing user.
 */
export async function stopRenewals(db: Db, play: PlayClient, purchaseTokens: string[], now = new Date()): Promise<void> {
  for (const purchaseToken of purchaseTokens) {
    await stopRenewal(db, play, purchaseToken, now).catch((error: unknown) => {
      console.error(`Could not stop the renewal of Google Play purchase ${short(purchaseToken)} of a deleted account; trying again within the hour:`, error);
    });
  }
}
