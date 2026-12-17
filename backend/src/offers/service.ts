import { randomUUID } from 'node:crypto';

import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';

import { playOffer, planOfProduct } from '../billing/products.ts';
import type { Db } from '../db/client.ts';
import { offerClaims, offers, planVersions, playPurchases, subscriptions } from '../db/schema.ts';
import { planHolderOf } from '../members/household.ts';
import { isPlanId, type PlanId } from '../plans/catalog.ts';
import { currentPlan, currentPlans } from '../plans/service.ts';
import { lockUser } from '../sync/sync.ts';
import { daysEnd, notShown, placesLeft, type AccountFacts, type NotShown, type Offer, type OfferGives } from './rules.ts';

// Offers (README "Offers"): admins make them on the admin pages; main accounts see the ones that are for them on
// Plans, open a link or type a code to see one that has a code, and take one. An offer of free days gives the
// account its plan for those days (a subscription with source 'offer'); a Google Play offer is taken by buying
// the plan with it, which Google tells the server about (src/billing/play.ts). A user a main account added to
// its plan (src/members) has that account's plan, and no offers of its own.

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Db | Tx;

/** An offer as the app gets it. */
export type OfferView = {
  id: string;
  title: string;
  details: string | null;
  plan: { id: PlanId; name: string };
  gives: OfferGives;
  /** Free days: how many. */
  days?: number;
  /** A Google Play offer: what the app buys the plan with. */
  play?: { productId: string; basePlanId: string; offerId: string };
  /** When the offer ends (ISO); null: when an admin ends it. */
  endsAt: string | null;
  /** Null: no limit. */
  placesLeft: number | null;
};

/** Why an account can't take or open an offer: why it doesn't see it, or what else. */
export type Refusal = NotShown | 'added_user' | 'no_such_code' | 'no_such_offer' | 'buy_it';

export type Opened = { ok: true; offer: OfferView } | { ok: false; why: Refusal; offer?: Offer };
export type Taken = { ok: true; subscriptionId: string; endsAt: string } | { ok: false; why: Refusal; offer?: Offer };

/** Offers live at `at`: started, not ended, not ended early. Their places may all be taken. */
const live = (at: string) =>
  and(isNull(offers.endedAt), lte(offers.startsAt, at), or(isNull(offers.endsAt), gt(offers.endsAt, at)));

/** What decides offers for a main account at `now` (rules.ts AccountFacts), but each offer's claim. */
async function accountFacts(db: Reader, userId: string, now: Date): Promise<Omit<AccountFacts, 'claim'>> {
  const at = now.toISOString();
  const [bought] = await db.select({ token: playPurchases.purchaseToken }).from(playPurchases).where(eq(playPurchases.userId, userId)).limit(1);
  const running = await db
    .select({ plan: planVersions.plan, source: subscriptions.source, endsAt: subscriptions.endsAt })
    .from(subscriptions)
    .innerJoin(planVersions, eq(planVersions.id, subscriptions.planVersionId))
    .where(
      and(
        eq(subscriptions.userId, userId),
        isNull(subscriptions.revokedAt),
        lte(subscriptions.startsAt, at),
        or(isNull(subscriptions.endsAt), gt(subscriptions.endsAt, at)),
      ),
    );
  return {
    boughtBefore: bought !== undefined,
    running: running.filter((s): s is typeof s & { plan: PlanId } => isPlanId(s.plan)),
  };
}

async function claimsOf(db: Reader, userId: string, offerIds: string[]) {
  if (offerIds.length === 0) return new Map<string, AccountFacts['claim']>();
  const rows = await db
    .select({ offerId: offerClaims.offerId, unlockedAt: offerClaims.unlockedAt, takenAt: offerClaims.takenAt })
    .from(offerClaims)
    .where(and(eq(offerClaims.userId, userId), inArray(offerClaims.offerId, offerIds)));
  return new Map(rows.map((r) => [r.offerId, { unlockedAt: r.unlockedAt, takenAt: r.takenAt }]));
}

async function planNames(db: Reader): Promise<Map<PlanId, string>> {
  return new Map((await currentPlans(db as Db)).map((p) => [p.id, p.name]));
}

/** An offer as the app gets it, with its plan's name now. */
export function offerView(offer: Offer, names: Map<PlanId, string>): OfferView {
  const plan = offer.plan as PlanId;
  const play = offer.gives === 'play' ? playOffer(plan) : null;
  return {
    id: offer.id,
    title: offer.title,
    details: offer.details,
    plan: { id: plan, name: names.get(plan) ?? plan },
    gives: offer.gives as OfferGives,
    ...(offer.gives === 'days' ? { days: offer.days ?? 0 } : {}),
    ...(play && offer.playBasePlan && offer.playOfferId ? { play: { productId: play.productId, basePlanId: offer.playBasePlan, offerId: offer.playOfferId } } : {}),
    endsAt: offer.endsAt ? new Date(offer.endsAt).toISOString() : null,
    placesLeft: placesLeft(offer),
  };
}

/**
 * The offers a user sees at `now`, the soonest to end first: none for a user a main account added. `selling`:
 * plans can be bought, so Google Play offers are shown too.
 */
export async function offersFor(db: Db, userId: string, { now = new Date(), selling }: { now?: Date; selling: boolean }): Promise<OfferView[]> {
  if ((await planHolderOf(db, userId)) !== userId) return [];
  const found = await db.select().from(offers).where(live(now.toISOString())).orderBy(desc(offers.createdAt));
  if (found.length === 0) return [];
  const [facts, claims, names] = await Promise.all([accountFacts(db, userId, now), claimsOf(db, userId, found.map((o) => o.id)), planNames(db)]);
  return found
    .filter((offer) => notShown(offer, userId, { ...facts, claim: claims.get(offer.id) ?? null }, { now, selling }) === null)
    .sort((a, b) => (a.endsAt ? Date.parse(a.endsAt) : Infinity) - (b.endsAt ? Date.parse(b.endsAt) : Infinity))
    .map((offer) => offerView(offer, names));
}

/** The offer with this code (already upper case, rules.ts offerCode), whatever its state. */
export async function offerByCode(db: Reader, code: string): Promise<Offer | null> {
  const [found] = await db.select().from(offers).where(eq(offers.code, code));
  return found ?? null;
}

/**
 * Opens an offer by its code, for a user who opened its link or typed it: from then on they see it on Plans, as
 * long as it is for them. Refused, with why, when they couldn't take it now.
 */
export async function unlockOffer(db: Db, userId: string, code: string, { now = new Date(), selling }: { now?: Date; selling: boolean }): Promise<Opened> {
  if ((await planHolderOf(db, userId)) !== userId) return { ok: false, why: 'added_user' };
  const offer = await offerByCode(db, code);
  if (!offer) return { ok: false, why: 'no_such_code' };
  const [facts, claims] = await Promise.all([accountFacts(db, userId, now), claimsOf(db, userId, [offer.id])]);
  const why = notShown(offer, userId, { ...facts, claim: claims.get(offer.id) ?? null }, { now, selling, unlocking: true });
  if (why) return { ok: false, why, offer };
  const at = now.toISOString();
  await db
    .insert(offerClaims)
    .values({ offerId: offer.id, userId, unlockedAt: at })
    .onConflictDoUpdate({ target: [offerClaims.offerId, offerClaims.userId], set: { unlockedAt: sql`coalesce(${offerClaims.unlockedAt}, excluded.unlocked_at)` } });
  return { ok: true, offer: offerView(offer, await planNames(db)) };
}

/**
 * Takes an offer of free days for a main account: its plan from `now` for the offer's days, on the plan's newest
 * version, and a place. Refused, with why, when the account doesn't see it now; a Google Play offer is taken by
 * buying the plan with it. Two at once can't take the same last place: the offer's row is locked while counting.
 */
export async function takeOffer(db: Db, userId: string, offerId: string, { now = new Date(), selling }: { now?: Date; selling: boolean }): Promise<Taken> {
  if ((await planHolderOf(db, userId)) !== userId) return { ok: false, why: 'added_user' };
  return db.transaction(async (tx): Promise<Taken> => {
    const [offer] = await tx.select().from(offers).where(eq(offers.id, offerId)).for('update');
    if (!offer) return { ok: false, why: 'no_such_offer' };
    await lockUser(tx, userId); // the lock deleting extra files takes (src/files/retention.ts)
    const [facts, claims] = await Promise.all([accountFacts(tx, userId, now), claimsOf(tx, userId, [offer.id])]);
    const why = notShown(offer, userId, { ...facts, claim: claims.get(offer.id) ?? null }, { now, selling });
    // Nothing is said about an offer this account can't see.
    if (why === 'locked' || why === 'not_in_share') return { ok: false, why: 'no_such_offer' };
    if (why) return { ok: false, why, offer };
    if (offer.gives !== 'days' || !offer.days) return { ok: false, why: 'buy_it', offer };
    const plan = await currentPlan(tx as unknown as Db, offer.plan as PlanId);
    const at = now.toISOString();
    const endsAt = daysEnd(offer, now).toISOString();
    const subscriptionId = randomUUID();
    await tx.insert(subscriptions).values({ id: subscriptionId, userId, planVersionId: plan.versionId, source: 'offer', startsAt: at, endsAt });
    await tx.update(offers).set({ taken: sql`${offers.taken} + 1` }).where(eq(offers.id, offer.id));
    await tx
      .insert(offerClaims)
      .values({ offerId: offer.id, userId, takenAt: at, subscriptionId })
      .onConflictDoUpdate({ target: [offerClaims.offerId, offerClaims.userId], set: { takenAt: at, subscriptionId } });
    return { ok: true, subscriptionId, endsAt };
  });
}

/**
 * Notes that a Google Play purchase was bought with one of our offers: Google says which (its offer id on the
 * product's base plan), and the purchase's buyer takes a place. Called as the purchase is saved (src/billing/play.ts),
 * any number of times: a place is taken once. Of several offers on the same Google Play offer, the one the buyer
 * opened by its code counts, else the newest live one, else the newest. A place is taken even when none were left
 * or the offer wasn't for the buyer: Google has charged the offer's price all the same.
 */
export async function notePlayOffer(
  tx: Tx,
  { owner, productId, basePlanId, offerId, purchaseToken, now }: { owner: string; productId: string; basePlanId: string | null; offerId: string | null; purchaseToken: string; now: Date },
): Promise<void> {
  const plan = planOfProduct(productId);
  if (!offerId || !basePlanId || !plan) return;
  const found = await tx
    .select()
    .from(offers)
    .where(and(eq(offers.gives, 'play'), eq(offers.plan, plan), eq(offers.playBasePlan, basePlanId), eq(offers.playOfferId, offerId)))
    .orderBy(desc(offers.createdAt));
  if (found.length === 0) return;
  const claims = await claimsOf(tx, owner, found.map((o) => o.id));
  const at = now.getTime();
  const isLive = (o: Offer) => o.endedAt === null && Date.parse(o.startsAt) <= at && (o.endsAt === null || Date.parse(o.endsAt) > at);
  if (found.some((o) => claims.get(o.id)?.takenAt)) return;
  const offer = found.find((o) => claims.get(o.id)?.unlockedAt) ?? found.find(isLive) ?? found[0];
  const taken = now.toISOString();
  const [claimed] = await tx
    .insert(offerClaims)
    .values({ offerId: offer.id, userId: owner, takenAt: taken, purchaseToken })
    .onConflictDoUpdate({
      target: [offerClaims.offerId, offerClaims.userId],
      set: { takenAt: taken, purchaseToken },
      setWhere: isNull(offerClaims.takenAt),
    })
    .returning({ offerId: offerClaims.offerId });
  if (claimed) await tx.update(offers).set({ taken: sql`${offers.taken} + 1` }).where(eq(offers.id, offer.id));
}

// --- the admin pages ---------------------------------------------------------------------------------------

/** What an admin fills in for a new offer (src/admin/forms.ts offerFrom checks it). */
export type NewOffer = {
  title: string;
  details: string | null;
  plan: Exclude<PlanId, 'free'>;
  gives: OfferGives;
  days: number | null;
  playBasePlan: string | null;
  playOfferId: string | null;
  newBuyersOnly: boolean;
  code: string | null;
  places: number | null;
  sharePercent: number;
  startsAt: Date;
  endsAt: Date | null;
  note: string;
};

/** Another offer has the code: codes are never used twice. */
export class OfferCodeTaken extends Error {}

const isUniqueViolation = (error: unknown): boolean => {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '23505' || e?.cause?.code === '23505';
};

export async function createOffer(db: Db, offer: NewOffer, { by }: { by: string }): Promise<Offer> {
  try {
    const [made] = await db
      .insert(offers)
      .values({
        id: randomUUID(),
        title: offer.title,
        details: offer.details,
        plan: offer.plan,
        gives: offer.gives,
        days: offer.gives === 'days' ? offer.days : null,
        playBasePlan: offer.gives === 'play' ? offer.playBasePlan : null,
        playOfferId: offer.gives === 'play' ? offer.playOfferId : null,
        newBuyersOnly: offer.newBuyersOnly,
        code: offer.code,
        places: offer.places,
        sharePercent: offer.sharePercent,
        startsAt: offer.startsAt.toISOString(),
        endsAt: offer.endsAt?.toISOString() ?? null,
        createdBy: by,
        note: offer.note,
      })
      .returning();
    return made;
  } catch (error) {
    if (offer.code && isUniqueViolation(error)) throw new OfferCodeTaken(`Another offer has the code ${offer.code}.`);
    throw error;
  }
}

/** Ends an offer now: nobody sees it from this moment. What it gave stays. Null when it had already ended. */
export async function endOffer(db: Db, id: string, now = new Date()): Promise<Offer | null> {
  const at = now.toISOString();
  const [ended] = await db
    .update(offers)
    .set({ endedAt: at })
    .where(and(eq(offers.id, id), isNull(offers.endedAt), or(isNull(offers.endsAt), gt(offers.endsAt, at))))
    .returning();
  return ended ?? null;
}

/** Every offer, newest first, with how many accounts opened it by its code. */
export async function allOffers(db: Db): Promise<(Offer & { unlocked: number })[]> {
  const rows = await db
    .select({ offer: offers, unlocked: sql<number | string>`(select count(*) from ${offerClaims} c where c.offer_id = ${offers.id} and c.unlocked_at is not null)` })
    .from(offers)
    .orderBy(desc(offers.createdAt));
  return rows.map((r) => ({ ...r.offer, unlocked: Number(r.unlocked) }));
}

/** The offer a subscription came from (source 'offer'), by subscription id, for the admin's list of an account's subscriptions. */
export async function offersOfSubscriptions(db: Db, subscriptionIds: string[]): Promise<Map<string, { id: string; title: string }>> {
  if (subscriptionIds.length === 0) return new Map();
  const rows = await db
    .select({ subscriptionId: offerClaims.subscriptionId, id: offers.id, title: offers.title })
    .from(offerClaims)
    .innerJoin(offers, eq(offers.id, offerClaims.offerId))
    .where(inArray(offerClaims.subscriptionId, subscriptionIds));
  return new Map(rows.filter((r) => r.subscriptionId !== null).map((r) => [r.subscriptionId!, { id: r.id, title: r.title }]));
}
