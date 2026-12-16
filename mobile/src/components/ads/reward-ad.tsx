import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { Button } from '@/components/ui';
import { adBreaks } from '@/lib/ad-breaks';
import { adSdk, type AdSdk } from '@/lib/ad-sdk';
import { useOptionalAccount } from '@/providers/account-context';
import { adsKey, fetchAds, type AdsView } from '@/services/ads-api';
import { aiStatusKey } from '@/services/ai-api';
import { planKeys } from '@/services/plans-api';

// "Watch a short ad for 1 more AI credit": a rewarded ad the student chooses to watch, on a plan with ads
// (Free), up to the server's daily number. Shown only where credits are counted (out of credits under an
// AI screen, and the Account tab's plan), never in the middle of studying. The credit comes from Google's
// signed callback to the server, so the app waits for the server to count it.

/** How often, and how many times, the server is asked whether the credit has arrived. */
const POLL_MS = 1500;
const POLLS = 8;

const creditsText = (n: number) => `${n} more AI ${n === 1 ? 'credit' : 'credits'}`;

export function RewardAdOffer() {
  const userId = useOptionalAccount()?.user?.id ?? null;
  const sdk = adSdk();
  if (!sdk || !userId) return null;
  return <RewardAdButton sdk={sdk} userId={userId} />;
}

type Step = 'idle' | 'loading' | 'watching' | 'adding';

function RewardAdButton({ sdk, userId }: { sdk: AdSdk; userId: string }) {
  const client = useQueryClient();
  const ads = useQuery({ queryKey: adsKey(userId), queryFn: fetchAds, staleTime: 60_000 });
  const [step, setStep] = useState<Step>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const view = ads.data;
  if (!view?.ads) return null;
  const { left, perDay, credits } = view.rewards;
  if (left === 0 && !message) return null;

  const refreshCredits = () => {
    void client.invalidateQueries({ queryKey: aiStatusKey(userId) });
    void client.invalidateQueries({ queryKey: planKeys.mine(userId) });
  };

  async function watch() {
    setMessage(null);
    setStep('loading');
    try {
      const ad = await sdk.loadRewarded(userId);
      setStep('watching');
      const { earned } = await ad.show();
      if (!earned) {
        setMessage('The ad was closed before the end, so no credit this time.');
        return;
      }
      setStep('adding');
      const before = view && view.ads ? view.rewards.today : 0;
      let now: AdsView | null = null;
      for (let i = 0; i < POLLS; i++) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        const asked = await fetchAds();
        if (asked.ads && asked.rewards.today > before) {
          now = asked;
          break;
        }
      }
      // A rewarded ad was just watched: the next break ad is a whole interval away (the server says when).
      adBreaks.forget();
      refreshCredits();
      if (now) {
        client.setQueryData(adsKey(userId), now);
        setMessage(`Thanks! ${credits === 1 ? '1 AI credit was' : `${credits} AI credits were`} added for today.`);
      } else {
        void client.invalidateQueries({ queryKey: adsKey(userId) });
        setMessage('Thanks! Your credit is on its way: it shows up within a few minutes.');
      }
    } catch {
      setMessage('No ad is ready right now. Try again in a little while.');
    } finally {
      setStep('idle');
    }
  }

  const label =
    step === 'loading' ? 'Getting an ad…' : step === 'watching' ? 'Watching…' : step === 'adding' ? 'Adding your credit…' : `Watch a short ad for ${creditsText(credits)}`;
  return (
    <View className="gap-1.5">
      {left > 0 ? (
        <>
          <Button label={label} accessibilityLabel={label} icon="play-circle-outline" variant="secondary" disabled={step !== 'idle'} onPress={() => void watch()} />
          <Text className="text-center text-xs text-muted">
            {left} of {perDay} ads left today. Ads never show while you study.
          </Text>
        </>
      ) : null}
      {message ? (
        <Text accessibilityLiveRegion="polite" className="text-center text-xs text-ink">
          {message}
        </Text>
      ) : null}
    </View>
  );
}
