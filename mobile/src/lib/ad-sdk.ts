import { Platform, TurboModuleRegistry } from 'react-native';
import type { InterstitialAd, RewardedAd } from 'react-native-google-mobile-ads';

// Google's ads (AdMob, react-native-google-mobile-ads), behind a small interface the rest of the app uses
// (lib/ad-breaks.ts, components/ads/reward-ad.tsx), so tests can stand in for it.
//
// adSdk() is null where ads can't show: on the web (ad-sdk.web.ts), in tests, and in phone builds made
// before the ads library was added. Those get the same JavaScript through an EAS update, so the library is
// loaded only once its native part is known to be there: loading it without one would crash the app.
//
// Every ad asks for non-personalised ads only, rated PG: students can be young, and nothing about them
// is used to pick ads. Google's consent form (UMP) is shown first where the law needs one (the EEA, the
// UK); without consent there, no ads are asked for.

/** An ad loaded and ready to show. `earned`: a rewarded ad was watched to the end. */
export type LoadedAd = { show(): Promise<{ earned: boolean }> };

export type AdSdk = {
  /** A rewarded ad; Google tells the server, signed, when it was watched (userId: the account). */
  loadRewarded(userId: string): Promise<LoadedAd>;
  /** A full-screen ad for a break. */
  loadBreak(): Promise<LoadedAd>;
};

/** Ads that take longer than this to load are given up on. */
const LOAD_TIMEOUT_MS = 20_000;

// Each ad unit id is set at build time (EXPO_PUBLIC_ADMOB_*, mobile/README "Ads"). Until they are, Google's
// test ads show: safe to tap, and they earn nothing.
const UNITS = {
  rewarded: Platform.OS === 'ios' ? process.env.EXPO_PUBLIC_ADMOB_REWARDED_IOS : process.env.EXPO_PUBLIC_ADMOB_REWARDED_ANDROID,
  break: Platform.OS === 'ios' ? process.env.EXPO_PUBLIC_ADMOB_BREAK_IOS : process.env.EXPO_PUBLIC_ADMOB_BREAK_ANDROID,
};

type Lib = typeof import('react-native-google-mobile-ads');
type Ad = RewardedAd | InterstitialAd;
/** Both kinds take the shared events (CLOSED, ERROR) the same way; TypeScript can't call the union's method. */
const shared = (ad: Ad) => ad as InterstitialAd;

let sdk: AdSdk | null | undefined;

export function adSdk(): AdSdk | null {
  if (sdk !== undefined) return sdk;
  if (Platform.OS === 'web' || !TurboModuleRegistry.get('RNGoogleMobileAdsModule')) return (sdk = null);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const lib = require('react-native-google-mobile-ads') as Lib;
  return (sdk = createSdk(lib));
}

function createSdk(lib: Lib): AdSdk {
  const { default: mobileAds, AdsConsent, AdEventType, InterstitialAd, MaxAdContentRating, RewardedAd, RewardedAdEventType, TestIds } = lib;
  let ready: Promise<void> | null = null;
  /** Consent where it is needed, then the SDK, once. Fails (and is tried again next time) when ads may not be asked for. */
  const start = () =>
    (ready ??= (async () => {
      let canRequestAds = false;
      try {
        canRequestAds = (await AdsConsent.gatherConsent()).canRequestAds;
      } catch {
        // The consent form couldn't load (offline, or none set up in AdMob): go by what was given before.
        canRequestAds = (await AdsConsent.getConsentInfo().catch(() => null))?.canRequestAds ?? false;
      }
      if (!canRequestAds) throw new Error('Ads need consent first.');
      await mobileAds().setRequestConfiguration({ maxAdContentRating: MaxAdContentRating.PG });
      await mobileAds().initialize();
    })().catch((error: unknown) => {
      ready = null;
      throw error;
    }));

  const request = { requestNonPersonalizedAdsOnly: true, keywords: ['education', 'study'] };

  function load(ad: Ad, kind: 'rewarded' | 'break'): Promise<LoadedAd> {
    return new Promise((resolve, reject) => {
      const stops: (() => void)[] = [];
      const done = () => {
        clearTimeout(timer);
        stops.splice(0).forEach((stop) => stop());
      };
      const timer = setTimeout(() => {
        done();
        reject(new Error('The ad took too long to load.'));
      }, LOAD_TIMEOUT_MS);
      const loaded = () => {
        done();
        resolve({ show: () => show(ad, kind) });
      };
      if (kind === 'rewarded') stops.push((ad as RewardedAd).addAdEventListener(RewardedAdEventType.LOADED, loaded));
      else stops.push((ad as InterstitialAd).addAdEventListener(AdEventType.LOADED, loaded));
      stops.push(
        shared(ad).addAdEventListener(AdEventType.ERROR, (error: unknown) => {
          done();
          reject(error instanceof Error ? error : new Error('The ad could not load.'));
        }),
      );
      ad.load();
    });
  }

  function show(ad: Ad, kind: 'rewarded' | 'break'): Promise<{ earned: boolean }> {
    return new Promise((resolve) => {
      let earned = false;
      const stops: (() => void)[] = [];
      const finish = () => {
        stops.splice(0).forEach((stop) => stop());
        ad.removeAllListeners();
        resolve({ earned });
      };
      if (kind === 'rewarded') {
        stops.push((ad as RewardedAd).addAdEventListener(RewardedAdEventType.EARNED_REWARD, () => void (earned = true)));
      }
      stops.push(shared(ad).addAdEventListener(AdEventType.CLOSED, finish));
      stops.push(shared(ad).addAdEventListener(AdEventType.ERROR, finish));
      ad.show().catch(finish);
    });
  }

  return {
    async loadRewarded(userId) {
      await start();
      const ad = RewardedAd.createForAdRequest(UNITS.rewarded || TestIds.REWARDED, { ...request, serverSideVerificationOptions: { userId } });
      return load(ad, 'rewarded');
    },
    async loadBreak() {
      await start();
      return load(InterstitialAd.createForAdRequest(UNITS.break || TestIds.INTERSTITIAL, request), 'break');
    },
  };
}
