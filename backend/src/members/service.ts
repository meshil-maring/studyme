import { randomUUID } from 'node:crypto';

import { inArray } from 'drizzle-orm';

import { audit } from '../account/audit.ts';
import { eraseUser } from '../account/deletion.ts';
import { AccountError } from '../account/errors.ts';
import { checkDisplayName, profileRow, smallKey, updateDisplayName, type AccountDeps } from '../account/profile.ts';
import type { Db } from '../db/client.ts';
import { accountMembers, user } from '../db/schema.ts';
import { currentPlans, planOf, type Plan, type UserPlan } from '../plans/service.ts';
import { lockUser } from '../sync/sync.ts';
import { addedUserEmail, addedUsersOf, planHolderOf } from './household.ts';

// Users on one plan (household.ts): who is on the signed-in user's plan and, for the main account only,
// adding, renaming and removing the users it added. Switching between them changes the session, so it is
// Better Auth's (switch.ts).
//
// Room: a plan is for up to its maxUsers people, the main account included (Pro 3, Pro Max 5; 1 on the
// others, so nobody can be added there). Only adding needs room: users added before a plan with less room
// stay, as the files and study history people have stay when a plan gets smaller.

export type MembersDeps = Pick<AccountDeps, 'db' | 'auth' | 'env' | 'storage'>;

export type PlanUser = {
  id: string;
  name: string;
  /** The main account: the one that signs in, and whose plan it is. */
  main: boolean;
  /** The signed-in user. */
  you: boolean;
  /** A short-lived link to their approved photo, small; null = the default avatar. */
  avatarUrl: string | null;
};

export type MembersView = {
  /** The main account first, then the users it added, oldest first. */
  users: PlanUser[];
  plan: { name: string; maxUsers: number };
  /** Whether the signed-in user may add, rename and remove users: only the main account may. */
  manage: boolean;
  /** Whether a user can be added now; if not, `addProblem` says why. */
  canAdd: boolean;
  addProblem: string | null;
};

const MAIN_ONLY = 'Only the main account can add, rename or remove users. Switch to it first.';
const NOT_ON_PLAN = 'This user is not on your plan.';

/** "A", "A and B", "A, B and C". */
const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Why one more user can't be added to `mine` with `added` users on it already; null when they can. */
function roomProblem(mine: UserPlan, added: number, offered: Plan[]): AccountError | null {
  const { name, maxUsers } = mine.plan;
  if (maxUsers <= 1) {
    const withRoom = offered.filter((p) => p.maxUsers > 1).map((p) => p.name);
    const message = withRoom.length
      ? `Adding users is part of ${listed(withRoom)}. This account is on ${name}.`
      : 'No plan has room for more users now.';
    return new AccountError(message, 403, 'plan_locked');
  }
  if (1 + added >= maxUsers) {
    return new AccountError(`${name} is for up to ${maxUsers} people, the main account included. Remove a user to add someone else.`, 409, 'plan_full');
  }
  return null;
}

/** Who is on the plan of `meId` (any of its users), and what they may do with it. */
export async function membersView(deps: MembersDeps, meId: string, now = new Date()): Promise<MembersView> {
  const { db, storage } = deps;
  const holder = await planHolderOf(db, meId);
  const [mine, added, offered] = await Promise.all([planOf(db, holder, now), addedUsersOf(db, holder), currentPlans(db)]);
  const ids = [holder, ...added.map((a) => a.id)];
  const rows = await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids));
  const users: PlanUser[] = [];
  for (const id of ids) {
    const row = rows.find((r) => r.id === id);
    if (!row) continue;
    const avatarKey = (await profileRow(db, id))?.avatarKey ?? null;
    users.push({
      id,
      name: row.name,
      main: id === holder,
      you: id === meId,
      avatarUrl: avatarKey ? await storage.downloadUrl(smallKey(avatarKey), 'image/webp') : null,
    });
  }
  const manage = holder === meId;
  const problem = manage ? roomProblem(mine, added.length, offered) : new AccountError(MAIN_ONLY, 403, 'main_only');
  return {
    users,
    plan: { name: mine.plan.name, maxUsers: mine.plan.maxUsers },
    manage,
    canAdd: problem === null,
    addProblem: problem?.message ?? null,
  };
}

/** Throws unless `meId` is a main account; returns the users it added. */
async function mainAccountOf(db: Db, meId: string) {
  if ((await planHolderOf(db, meId)) !== meId) throw new AccountError(MAIN_ONLY, 403, 'main_only');
  return addedUsersOf(db, meId);
}

/** Throws when someone on the plan of `holder`, other than `exceptId`, is already called `name` (any case). */
async function nameFree(db: Db, holder: string, name: string, exceptId?: string): Promise<void> {
  const ids = [holder, ...(await addedUsersOf(db, holder)).map((a) => a.id)].filter((id) => id !== exceptId);
  const rows = await db.select({ name: user.name }).from(user).where(inArray(user.id, ids));
  if (rows.some((r) => r.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    throw new AccountError(`Someone on this plan is already called ${name}. Choose another name.`, 409, 'name_taken');
  }
}

/**
 * The main account `meId` adds a user called `rawName` to its plan, if the plan has room. The user is an
 * account of its own with no email (a stand-in that can't receive mail) and no password or other way to
 * sign in: it is reached only by switching to it (switch.ts). Not made through Better Auth, so no free
 * trial starts for it (src/plans/trial.ts leaves added users out too). Returns its id.
 */
export async function addUser(deps: MembersDeps, meId: string, rawName: unknown, now = new Date()): Promise<string> {
  const { db } = deps;
  const name = checkDisplayName(rawName);
  await mainAccountOf(db, meId);
  await nameFree(db, meId, name);
  const [mine, offered] = await Promise.all([planOf(db, meId, now), currentPlans(db)]);
  const id = randomUUID();
  await db.transaction(async (tx) => {
    await lockUser(tx, meId); // two adds at once can't both take the last place
    const problem = roomProblem(mine, (await addedUsersOf(tx, meId)).length, offered);
    if (problem) throw problem;
    await tx.insert(user).values({ id, name, email: addedUserEmail(id), emailVerified: false });
    await tx.insert(accountMembers).values({ memberId: id, ownerId: meId });
  });
  await audit(db, meId, 'members.added', { userId: id });
  return id;
}

/** The main account `meId` renames a user it added. */
export async function renameUser(deps: MembersDeps, meId: string, memberId: string, rawName: unknown): Promise<void> {
  const added = await mainAccountOf(deps.db, meId);
  if (!added.some((a) => a.id === memberId)) throw new AccountError(NOT_ON_PLAN, 404, 'not_found');
  const name = checkDisplayName(rawName);
  await nameFree(deps.db, meId, name, memberId);
  await updateDisplayName(deps, memberId, name);
}

/**
 * The main account `meId` removes a user it added, and everything in theirs: notes, decks, files, study
 * history (eraseUser, as when an account is deleted). A device where they are the one using the app is
 * signed out.
 */
export async function removeUser(deps: MembersDeps, meId: string, memberId: string): Promise<void> {
  const added = await mainAccountOf(deps.db, meId);
  if (!added.some((a) => a.id === memberId)) throw new AccountError(NOT_ON_PLAN, 404, 'not_found');
  const { files, failed } = await eraseUser(deps, memberId);
  await audit(deps.db, meId, 'members.removed', { userId: memberId, files, filesLeft: failed.length });
}
