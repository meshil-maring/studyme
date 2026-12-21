import type { SyncRequest, SyncResponse } from '@/data/sync';

import { API_URL } from '@/services/api';
import { authFetchOptions } from '@/services/auth-client';

export class SyncHttpError extends Error {
  /** `serverMessage`: the server's own words, when it sent some (a sync limit, for example). */
  constructor(
    readonly status: number,
    serverMessage?: string | null,
  ) {
    super(status === 401 ? 'Your session ended. Please sign in again.' : serverMessage || `The server said ${status}.`);
  }
}

/** Calls the server's /api/sync with the signed-in session. */
export async function postSync(request: SyncRequest): Promise<SyncResponse> {
  const { credentials, headers } = await authFetchOptions();
  const res = await fetch(`${API_URL}/api/sync`, {
    method: 'POST',
    credentials,
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    throw new SyncHttpError(res.status, typeof body?.error === 'string' ? body.error : null);
  }
  return (await res.json()) as SyncResponse;
}

/** Sign-in providers the app knows how to show. */
export const SOCIAL_PROVIDERS = ['google', 'microsoft', 'facebook'] as const;
export type SocialProvider = (typeof SOCIAL_PROVIDERS)[number];

/** Which sign-in providers the server has set up (unknown ones are left out). */
/** The shortest new password when the server doesn't say (older servers). */
export const DEFAULT_PASSWORD_MIN = 12;

export async function fetchServerConfig(): Promise<{ providers: SocialProvider[]; passwordMinLength: number }> {
  const res = await fetch(`${API_URL}/api/config`);
  if (!res.ok) throw new Error(`The server said ${res.status}.`);
  const body = (await res.json()) as { providers?: string[]; passwordMinLength?: number };
  return {
    providers: SOCIAL_PROVIDERS.filter((provider) => body.providers?.includes(provider)),
    passwordMinLength: typeof body.passwordMinLength === 'number' ? body.passwordMinLength : DEFAULT_PASSWORD_MIN,
  };
}
