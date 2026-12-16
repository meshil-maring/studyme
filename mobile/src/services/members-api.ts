import { useQuery } from '@tanstack/react-query';

import { AccountApiError } from '@/services/account-api';
import { API_URL } from '@/services/api';
import { authClient, authFetchOptions } from '@/services/auth-client';

// Users on one plan (backend src/members): Pro and Pro Max are for several people, the main account
// included. Each has notes, decks and study history of their own; they share the plan's AI credits and
// storage. The main account adds, renames and removes them. On a device where the main account signed in,
// anyone on the plan can switch to anyone else on it (providers/account.tsx, switchUser).

export type PlanUser = {
  id: string;
  name: string;
  /** The main account: the one that signs in, and whose plan it is. */
  main: boolean;
  /** The one using the app now. */
  you: boolean;
  /** Their photo, small; null = the default avatar. */
  avatarUrl: string | null;
};

export type PlanUsers = {
  /** The main account first, then the users it added, oldest first. */
  users: PlanUser[];
  /** `maxUsers`: the people the plan is for, the main account included (1: no added users). */
  plan: { name: string; maxUsers: number };
  /** Whether the one using the app may add, rename and remove users: only the main account may. */
  manage: boolean;
  canAdd: boolean;
  /** Why nobody can be added now, in words for the student. */
  addProblem: string | null;
};

const OFFLINE = "Couldn't reach StudyMeAI. Check your connection and try again.";

async function call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const { credentials, headers } = await authFetchOptions();
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/members${path}`, {
      method: init.method ?? 'GET',
      credentials,
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new AccountApiError(OFFLINE, 'offline', 0);
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: string; code?: string }) | null;
  if (!res.ok || !body) {
    if (res.status === 401) throw new AccountApiError('Please sign in again.', 'signed_out', 401);
    // A server from before users on one plan has no such route.
    if (res.status === 404 && !body?.code) throw new AccountApiError("Users on one plan aren't available yet.", 'not_available', 404);
    throw new AccountApiError(body?.error ?? `The server said ${res.status}.`, body?.code ?? 'error', res.status);
  }
  return body;
}

const isPlanUsers = (v: unknown): v is PlanUsers => {
  const m = v as PlanUsers | null;
  return (
    typeof m === 'object' &&
    m !== null &&
    Array.isArray(m.users) &&
    m.users.every((u) => typeof u?.id === 'string' && typeof u.name === 'string') &&
    typeof m.plan?.maxUsers === 'number' &&
    typeof m.manage === 'boolean'
  );
};

export async function fetchPlanUsers(): Promise<PlanUsers> {
  const body = await call<unknown>('');
  // Something else answered (a server, or a proxy, that doesn't know the route).
  if (!isPlanUsers(body)) throw new AccountApiError("Users on one plan aren't available yet.", 'not_available', 0);
  return body;
}
export const addPlanUser = (name: string) => call<PlanUsers & { added: string }>('', { method: 'POST', body: { name } });
export const renamePlanUser = (id: string, name: string) => call<PlanUsers>(`/${encodeURIComponent(id)}`, { method: 'PATCH', body: { name } });
export const removePlanUser = (id: string) => call<PlanUsers>(`/${encodeURIComponent(id)}`, { method: 'DELETE' });

/**
 * Makes this device's session the user's: the main account's own again, or one for a user it added. The
 * sign-in client keeps the cookie that comes back, as it keeps a sign-in's (on phones, in the secure store).
 * Use AccountProvider's switchUser, which first takes the user leaving off the device.
 */
export async function switchSession(userId: string): Promise<{ id: string; name: string }> {
  let result;
  try {
    result = await authClient.$fetch<{ user: { id: string; name: string } }>('/members/switch', { method: 'POST', body: { userId } });
  } catch {
    throw new AccountApiError(OFFLINE, 'offline', 0);
  }
  const { data, error } = result;
  if (error || !data) {
    const failure = (error ?? {}) as { status?: number; message?: string; code?: string };
    throw new AccountApiError(failure.message || "Couldn't switch user. Try again.", failure.code ?? 'error', failure.status ?? 0);
  }
  // A browser keeps the new cookie by itself; either way the sign-in client reads the session again.
  authClient.$store.notify('$sessionSignal');
  return data.user;
}

export const memberKeys = {
  all: ['members'] as const,
  list: (userId: string | null) => ['members', userId] as const,
};

/** Who is on the signed-in user's plan (nothing for guests). */
export function usePlanUsers(userId: string | null) {
  return useQuery({ queryKey: memberKeys.list(userId), queryFn: fetchPlanUsers, enabled: userId !== null, staleTime: 60 * 1000, retry: false });
}
