import { useQuery, useQueryClient } from '@tanstack/react-query';

import { API_URL } from '@/services/api';
import { authClient, authFetchOptions } from '@/services/auth-client';

// The signed-in account's own settings (backend src/account): profile, profile photo, email,
// password, signed-in devices, privacy, and deleting the account. Every rule (name checks, photo
// moderation, password rules, re-authentication) is on the server; the app checks only what makes
// a quick answer friendlier, and shows the server's message otherwise.

export type Profile = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  createdAt: string;
  profileUpdatedAt: string | null;
  avatar: { url: string; thumbUrl: string; updatedAt: string | null } | null;
  avatarReview: { submittedAt: string } | null;
  pendingEmail: { email: string; expiresAt: string } | null;
  signIn: { password: boolean; providers: string[]; lastPasswordChange: string | null };
  privacy: { signInAlerts: boolean };
  limits: { avatarMaxBytes: number; avatarMinSide: number; passwordMinLength: number; passwordMaxLength: number; nameMax: number };
  /**
   * Set for a user a main account added to its plan (services/members-api.ts): that account. Such a user has a
   * name and photo of its own, and no email (`email` is a stand-in), password or devices. Missing from a server
   * from before users on one plan.
   */
  addedBy?: { id: string; name: string } | null;
};

export type DeviceSession = {
  id: string;
  device: string;
  ipAddress: string | null;
  signedInAt: string;
  lastActiveAt: string;
  expiresAt: string;
  current: boolean;
};

export type Security = {
  signIn: Profile['signIn'];
  sessions: DeviceSession[];
  pendingDeletion: { expiresAt: string } | null;
  deletionSummary: string[];
};

export type AvatarResult =
  | { status: 'approved'; profile: Profile }
  | { status: 'rejected'; reason: string | null; message: string; profile: Profile }
  | { status: 'review'; message: string; profile: Profile };

/** The server's answer to a request it refused: its message (for the student) and code (for the app). */
export class AccountApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'AccountApiError';
  }
}

const OFFLINE = "Couldn't reach StudyMeAI. Check your connection and try again.";

async function call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const { credentials, headers } = await authFetchOptions();
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/account${path}`, {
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
    throw new AccountApiError(body?.error ?? `The server said ${res.status}.`, body?.code ?? 'error', res.status);
  }
  return body;
}

export const fetchProfile = () => call<Profile>('/profile');
export const updateName = (name: string) => call<Profile>('/profile', { method: 'PATCH', body: { name } });
export const updatePrivacy = (privacy: { signInAlerts: boolean }) => call<Profile>('/privacy', { method: 'PATCH', body: privacy });
export const removeAvatar = () => call<Profile>('/avatar', { method: 'DELETE' });

export const requestEmailChange = (newEmail: string, password?: string) =>
  call<{ newEmail: string; expiresAt: string }>('/email/change', { method: 'POST', body: { newEmail, password } });
export const cancelEmailChange = () => call<{ cancelled: true }>('/email/cancel', { method: 'POST', body: {} });

export const changePassword = (input: { currentPassword: string; newPassword: string; confirmPassword: string; signOutOtherDevices: boolean }) =>
  call<{ changed: true; signedOutOthers: number }>('/password/change', { method: 'POST', body: input });
export const sendPasswordLink = () => call<{ sentTo: string }>('/password/reset', { method: 'POST' });

export const fetchSecurity = () => call<Security>('/security');
export const signOutDevice = (id: string) => call<{ signedOut: number }>(`/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const signOutOtherDevices = () => call<{ signedOut: number }>('/sessions/revoke-others', { method: 'POST' });

export const requestDeletion = (confirmation: string, password?: string) =>
  call<{ sentTo: string; expiresAt: string }>('/delete/request', { method: 'POST', body: { confirmation, password } });
export const cancelDeletion = () => call<{ cancelled: true }>('/delete/cancel', { method: 'POST' });

/** The photo's crop as fractions (see lib/avatar-crop.ts). */
export type CropFractions = { x: number; y: number; size: number };

/**
 * Uploads a profile photo (its file as picked; the server crops, re-encodes and checks it), reporting
 * progress from 0 to 1. Uses XMLHttpRequest because fetch can't report upload progress.
 */
export async function uploadAvatar(
  photo: { uri: string; mimeType: string },
  crop: CropFractions,
  onProgress?: (fraction: number) => void,
): Promise<AvatarResult> {
  const { credentials, headers } = await authFetchOptions();
  let blob: Blob;
  try {
    blob = await (await fetch(photo.uri)).blob();
  } catch {
    throw new AccountApiError("Couldn't open that photo. Choose another one.", 'unreadable', 0);
  }
  const query = `x=${crop.x.toFixed(6)}&y=${crop.y.toFixed(6)}&size=${crop.size.toFixed(6)}`;
  return new Promise<AvatarResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_URL}/api/account/avatar?${query}`);
    xhr.withCredentials = credentials === 'include';
    for (const [name, value] of Object.entries(headers as Record<string, string>)) xhr.setRequestHeader(name, value);
    xhr.setRequestHeader('Content-Type', photo.mimeType);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total);
    };
    xhr.onerror = () => reject(new AccountApiError(OFFLINE, 'offline', 0));
    xhr.onload = () => {
      let body: (AvatarResult & { error?: string; code?: string }) | null = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = null;
      }
      // Rejected (422) and held for review (202) are answers to show, not failures.
      if (body && (xhr.status === 200 || xhr.status === 202 || (xhr.status === 422 && body.status === 'rejected'))) {
        onProgress?.(1);
        resolve(body);
        return;
      }
      if (xhr.status === 401) reject(new AccountApiError('Please sign in again.', 'signed_out', 401));
      else reject(new AccountApiError(body?.error ?? `The server said ${xhr.status}.`, body?.code ?? 'error', xhr.status));
    };
    xhr.send(blob);
  });
}

export const accountKeys = {
  profile: (userId: string | null) => ['account', 'profile', userId] as const,
  security: (userId: string | null) => ['account', 'security', userId] as const,
};

/** The signed-in student's profile (nothing for guests). Photo links last 15 minutes, so it refreshes before then. */
export function useProfile(userId: string | null) {
  return useQuery({
    queryKey: accountKeys.profile(userId),
    queryFn: fetchProfile,
    enabled: userId !== null,
    staleTime: 5 * 60 * 1000,
    refetchInterval: 10 * 60 * 1000,
  });
}

export function useSecurity(userId: string | null) {
  return useQuery({ queryKey: accountKeys.security(userId), queryFn: fetchSecurity, enabled: userId !== null });
}

/**
 * After a change: keeps the new profile, and asks the sign-in client to read the session again, so the
 * name and email are the same everywhere in the app.
 */
export function useAccountRefresh(userId: string | null) {
  const client = useQueryClient();
  return async (profile?: Profile) => {
    if (profile) client.setQueryData(accountKeys.profile(userId), profile);
    else await client.invalidateQueries({ queryKey: accountKeys.profile(userId) });
    await client.invalidateQueries({ queryKey: accountKeys.security(userId) });
    authClient.$store.notify('$sessionSignal');
  };
}
