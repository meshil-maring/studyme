import { createPublicKey, verify, type KeyObject } from 'node:crypto';

// AdMob's reward callbacks (server-side verification, developers.google.com/admob/android/ssv). When a
// student watches a rewarded ad to the end, Google calls GET /api/ads/reward with what was watched, signed
// with one of its keys. Only a callback whose signature checks out gives AI credits: the app can't.
//
// The signed content is the query string exactly as sent, up to the `&` before `signature=`; signature and
// key_id are always the last two parameters. The signature is ECDSA with SHA-256, DER, in web-safe base64.

/** Google's public keys for reward callbacks. Google says not to keep them more than a day. */
export const VERIFIER_KEYS_URL = 'https://gstatic.com/admob/reward/verifier-keys.json';
const KEEP_KEYS_MS = 24 * 3_600_000;
/** A callback signed with a key not seen yet loads the keys again, but not more often than this. */
const RELOAD_FOR_NEW_KEY_MS = 5 * 60_000;

/** The public key with this id, or null when Google has none. */
export type RewardKeys = (keyId: string) => Promise<KeyObject | null>;

/** Reads Google's keys JSON: { keys: [{ keyId, base64 (DER, SubjectPublicKeyInfo) }] }. */
export function parseVerifierKeys(body: unknown): Map<string, KeyObject> {
  const keys = new Map<string, KeyObject>();
  const list = (body as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(list)) throw new Error("AdMob's verifier keys came without a list of keys.");
  for (const entry of list as { keyId?: unknown; base64?: unknown }[]) {
    if ((typeof entry?.keyId !== 'number' && typeof entry?.keyId !== 'string') || typeof entry.base64 !== 'string') continue;
    keys.set(String(entry.keyId), createPublicKey({ key: Buffer.from(entry.base64, 'base64'), format: 'der', type: 'spki' }));
  }
  return keys;
}

/** Google's keys, loaded when first needed and again after a day, or when a callback names a new one. */
export function googleRewardKeys(fetcher: typeof fetch = fetch, clock: () => number = Date.now): RewardKeys {
  let loaded: { at: number; keys: Map<string, KeyObject> } | null = null;
  let loading: Promise<void> | null = null;
  const load = () =>
    (loading ??= (async () => {
      try {
        const res = await fetcher(VERIFIER_KEYS_URL, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`AdMob's verifier keys answered ${res.status}.`);
        loaded = { at: clock(), keys: parseVerifierKeys(await res.json()) };
      } finally {
        loading = null;
      }
    })());
  return async (keyId) => {
    const age = loaded ? clock() - loaded.at : Infinity;
    if (age > KEEP_KEYS_MS || (!loaded!.keys.has(keyId) && age > RELOAD_FOR_NEW_KEY_MS)) await load();
    return loaded!.keys.get(keyId) ?? null;
  };
}

/** A rewarded ad Google says was watched to the end. */
export type RewardCallback = {
  /** Google's id for this view: the same one in a callback sent again. */
  transactionId: string;
  /** The account the app named when it loaded the ad (its serverSideVerificationOptions.userId). */
  userId: string;
  adUnit: string | null;
};

export type ReadCallback = { ok: true; callback: RewardCallback } | { ok: false; reason: 'unsigned' | 'unknown_key' | 'bad_signature' | 'incomplete' };

/** Checks a reward callback's signature against Google's keys, and reads it. `query` is the raw query string, without `?`. */
export async function readRewardCallback(query: string, keys: RewardKeys): Promise<ReadCallback> {
  const at = query.indexOf('&signature=');
  const params = new URLSearchParams(query);
  const signature = params.get('signature');
  const keyId = params.get('key_id');
  if (at < 0 || !signature || !keyId) return { ok: false, reason: 'unsigned' };
  const key = await keys(keyId);
  if (!key) return { ok: false, reason: 'unknown_key' };
  let valid = false;
  try {
    valid = verify('sha256', Buffer.from(query.slice(0, at), 'utf8'), key, Buffer.from(signature, 'base64url'));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'bad_signature' };
  const transactionId = params.get('transaction_id');
  const userId = params.get('user_id');
  if (!transactionId || !userId) return { ok: false, reason: 'incomplete' };
  return { ok: true, callback: { transactionId, userId, adUnit: params.get('ad_unit') } };
}
