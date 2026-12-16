import { asc, eq, sql, type SQL, type SQLWrapper } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { accountMembers } from '../db/schema.ts';

// Users on one plan (README "Users on one plan"). A main account whose plan is for more than one person
// (its maxUsers: Pro, Pro Max) adds users (account_members). Each is an account of its own, a `user` row
// with its own notes, flashcards and study history, that has no email or password: it is reached only by
// switching to it on a device where the main account is signed in (switch.ts).
//
// Everything about the plan goes by the main account, the "plan holder": which plan it is (src/plans), and
// one pool, for everyone on it, of AI credits (src/ai/credits.ts), file storage (src/files/quota.ts) and AI
// apps' changes a day (src/mcp/quota.ts). Subscriptions and free trials are only ever the main account's.

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Db | Tx;

/** The domain of an added user's stand-in email (`user.email` can't be empty). `.invalid` can never receive mail (RFC 2606). */
export const ADDED_USER_DOMAIN = 'users.studymeai.invalid';
export const addedUserEmail = (id: string) => `${id}@${ADDED_USER_DOMAIN}`;
export const isAddedUserEmail = (email: string) => email.toLowerCase().endsWith(`@${ADDED_USER_DOMAIN}`);

/** SQL for the plan holder of the user id `userId`: the main account that added them, else themselves. */
export const holderOf = (userId: SQLWrapper | string): SQL =>
  sql`coalesce((select ${accountMembers.ownerId} from ${accountMembers} where ${accountMembers.memberId} = ${userId}), ${userId})`;

/** SQL that is true when the user id `userId` is a main account: no other account added it. */
export const isMainAccount = (userId: SQLWrapper): SQL =>
  sql`not exists (select 1 from ${accountMembers} where ${accountMembers.memberId} = ${userId})`;

/** SQL that is true when `column` is the id of someone on `userId`'s plan: its holder or a user the holder added. */
export const onPlanOf = (column: SQLWrapper, userId: SQLWrapper | string): SQL =>
  sql`${column} in (select ${holderOf(userId)} union all select ${accountMembers.memberId} from ${accountMembers} where ${accountMembers.ownerId} = ${holderOf(userId)})`;

/** The plan holder of `userId`: the main account that added them, else `userId` itself. */
export async function planHolderOf(db: Reader, userId: string): Promise<string> {
  const [row] = await db.select({ ownerId: accountMembers.ownerId }).from(accountMembers).where(eq(accountMembers.memberId, userId));
  return row?.ownerId ?? userId;
}

/** The users a main account added, oldest first. */
export async function addedUsersOf(db: Reader, holderId: string): Promise<{ id: string; addedAt: string }[]> {
  const rows = await db
    .select({ id: accountMembers.memberId, addedAt: accountMembers.createdAt })
    .from(accountMembers)
    .where(eq(accountMembers.ownerId, holderId))
    .orderBy(asc(accountMembers.createdAt), asc(accountMembers.memberId));
  return rows.map((r) => ({ id: r.id, addedAt: new Date(r.addedAt).toISOString() }));
}
