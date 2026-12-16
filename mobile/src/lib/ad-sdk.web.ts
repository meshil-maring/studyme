import type { AdSdk } from './ad-sdk';

// No ads on the web app: AdMob is for phone apps only. Kept apart so the web build never bundles it.

export type { AdSdk, LoadedAd } from './ad-sdk';

export function adSdk(): AdSdk | null {
  return null;
}
