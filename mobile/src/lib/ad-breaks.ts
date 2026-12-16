import { AppState } from 'react-native';

import { adSdk, type AdSdk, type LoadedAd } from '@/lib/ad-sdk';
import { claimBreak, fetchAds, type AdsView } from '@/services/ads-api';

// Break ads (Free only): one full-screen ad at most every 2 hours (the server's ADS_BREAK_MINUTES), and only
// at a break: when the student leaves a study session, a quiz or a review (hooks/use-ad-break.ts). Never
// while they study, never in the first minutes after the app opens, and never unless an ad is already
// loaded: a student is never left waiting for one. The server has the last word (POST /api/ads/break), so
// reinstalling or a second phone doesn't bring ads sooner.

/** No break ad this soon after the app opens. */
export const SETTLE_MS = 5 * 60_000;
/** What the server said is asked again after this long (the plan may have changed). */
const VIEW_MS = 5 * 60_000;
/** The ad is loaded at a break this long before the next is due, ready for that one. */
const PRELOAD_MS = 15 * 60_000;
/** Google's ads expire an hour after loading. */
const AD_KEEP_MS = 50 * 60_000;

export type AdBreakDeps = {
  sdk: () => AdSdk | null;
  fetchAds: () => Promise<AdsView>;
  claimBreak: () => Promise<{ show: boolean; nextAt: string | null }>;
  now: () => number;
  /** The app is in front: an ad never opens over another app. */
  isActive: () => boolean;
};

export function createAdBreaks(deps: AdBreakDeps) {
  const openedAt = deps.now();
  let known: { at: number; view: AdsView } | null = null;
  let ready: { at: number; ad: LoadedAd } | null = null;
  let loading = false;
  let busy = false;

  async function view(): Promise<AdsView> {
    if (!known || deps.now() - known.at > VIEW_MS) known = { at: deps.now(), view: await deps.fetchAds() };
    return known.view;
  }

  const fresh = () => (ready && deps.now() - ready.at < AD_KEEP_MS ? ready.ad : null);

  function preload(sdk: AdSdk) {
    if (loading || fresh()) return;
    loading = true;
    sdk
      .loadBreak()
      .then((ad) => void (ready = { at: deps.now(), ad }))
      .catch(() => undefined)
      .finally(() => void (loading = false));
  }

  /** At a break: shows a break ad if one is due and loaded. True when it showed. */
  async function atBreak(): Promise<boolean> {
    const sdk = deps.sdk();
    if (!sdk || busy || deps.now() - openedAt < SETTLE_MS) return false;
    busy = true;
    try {
      const current = await view();
      if (!current.ads) {
        ready = null;
        return false;
      }
      const due = Date.parse(current.breaks.nextAt);
      if (deps.now() < due - PRELOAD_MS) return false;
      const ad = fresh();
      if (deps.now() < due || !ad) {
        preload(sdk);
        return false;
      }
      if (!deps.isActive()) return false;
      const claim = await deps.claimBreak();
      if (claim.nextAt && known?.view.ads) known = { ...known, view: { ...known.view, breaks: { ...known.view.breaks, nextAt: claim.nextAt } } };
      if (!claim.show) return false;
      ready = null;
      await ad.show();
      return true;
    } finally {
      busy = false;
    }
  }

  /** Forgets what the server said, e.g. after a rewarded ad or a change of plan. */
  function forget() {
    known = null;
  }

  return { atBreak, forget };
}

/** The app's break ads. */
export const adBreaks = createAdBreaks({
  sdk: adSdk,
  fetchAds,
  claimBreak,
  now: () => Date.now(),
  isActive: () => AppState.currentState === 'active',
});
