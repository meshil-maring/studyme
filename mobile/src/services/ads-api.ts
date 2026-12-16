import { API_URL } from '@/services/api';
import { signedInFetchOptions } from '@/services/auth-fetch';

// Ads on plans that show them (Free; backend src/ads): GET /api/ads says whether this account sees ads,
// when its next break ad may show and its rewarded ads left today; POST /api/ads/break asks, at a break
// with an ad ready, whether to show it. Credits for a rewarded ad come from Google's signed callback to
// the server, never from the app.

export type AdsView =
  | { ads: false }
  | {
      ads: true;
      breaks: { everyMinutes: number; nextAt: string };
      rewards: { perDay: number; today: number; left: number; credits: number };
    };

export const adsKey = (userId: string | null) => ['ads', userId] as const;

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function isAdsView(v: unknown): v is AdsView {
  const a = v as Partial<Extract<AdsView, { ads: true }>> & { ads?: unknown };
  if (typeof a !== 'object' || a === null || typeof a.ads !== 'boolean') return false;
  if (!a.ads) return true;
  return typeof a.breaks?.nextAt === 'string' && isNumber(a.rewards?.left) && isNumber(a.rewards?.today) && isNumber(a.rewards?.credits);
}

/** What the server says, or `{ ads: false }` when it can't be asked (offline, signed out, an older server): no ads then. */
async function call(path: string, method: 'GET' | 'POST'): Promise<unknown> {
  try {
    const { credentials, headers } = await signedInFetchOptions();
    const res = await fetch(`${API_URL}/api/ads${path}`, { method, credentials, headers });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchAds(): Promise<AdsView> {
  const body = await call('', 'GET');
  return isAdsView(body) ? body : { ads: false };
}

/** At a break with an ad ready: may it show? No when the server can't be asked. */
export async function claimBreak(): Promise<{ show: boolean; nextAt: string | null }> {
  const body = (await call('/break', 'POST')) as { show?: unknown; nextAt?: unknown } | null;
  return { show: body?.show === true, nextAt: typeof body?.nextAt === 'string' ? body.nextAt : null };
}
