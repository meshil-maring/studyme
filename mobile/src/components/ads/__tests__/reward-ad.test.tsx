import { fireEvent, render, screen } from '@testing-library/react-native';

import { RewardAdOffer } from '@/components/ads/reward-ad';
import { adBreaks } from '@/lib/ad-breaks';
import { adSdk, type AdSdk } from '@/lib/ad-sdk';
import { useOptionalAccount } from '@/providers/account-context';
import { fetchAds, type AdsView } from '@/services/ads-api';
import { TestQueryProvider } from '@/test-utils/query';

jest.mock('@/lib/ad-sdk', () => ({ adSdk: jest.fn() }));
jest.mock('@/lib/ad-breaks', () => ({ adBreaks: { forget: jest.fn() } }));
jest.mock('@/providers/account-context', () => ({ useOptionalAccount: jest.fn() }));
jest.mock('@/services/ads-api', () => ({ ...jest.requireActual('@/services/ads-api'), fetchAds: jest.fn() }));

// "Watch a short ad for 1 more AI credit" (components/ads/reward-ad.tsx). Google is a fake: its ad is
// watched or closed at once, and the server's count of rewarded ads is what fetchAds answers.

const free = (today: number): AdsView => ({
  ads: true,
  breaks: { everyMinutes: 120, nextAt: '2026-12-16T07:00:00.000Z' },
  rewards: { perDay: 3, today, left: 3 - today, credits: 1 },
});

function fakeSdk(watch: 'to the end' | 'closed early' | 'no ad'): AdSdk {
  return {
    loadBreak: jest.fn(),
    loadRewarded: jest.fn(async () => {
      if (watch === 'no ad') throw new Error('No fill.');
      return { show: async () => ({ earned: watch === 'to the end' }) };
    }),
  };
}

const offer = () =>
  render(
    <TestQueryProvider>
      <RewardAdOffer />
    </TestQueryProvider>,
  );

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useOptionalAccount).mockReturnValue({ user: { id: 'u1' } } as never);
});

describe('rewarded ads', () => {
  it('none where ads can’t show (the web, older phone builds), and nothing is asked', async () => {
    jest.mocked(adSdk).mockReturnValue(null);
    await offer();
    expect(screen.toJSON()).toBeNull();
    expect(fetchAds).not.toHaveBeenCalled();
  });

  it('none for a guest', async () => {
    jest.mocked(adSdk).mockReturnValue(fakeSdk('to the end'));
    jest.mocked(useOptionalAccount).mockReturnValue({ user: null } as never);
    await offer();
    expect(screen.toJSON()).toBeNull();
  });

  it('none on a plan without ads, or once today’s are watched', async () => {
    jest.mocked(adSdk).mockReturnValue(fakeSdk('to the end'));
    jest.mocked(fetchAds).mockResolvedValue({ ads: false });
    await offer();
    expect(screen.queryByRole('button')).toBeNull();

    jest.mocked(fetchAds).mockResolvedValue(free(3));
    await offer();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers one, says how many are left, and gives the credit once the server has it', async () => {
    const sdk = fakeSdk('to the end');
    jest.mocked(adSdk).mockReturnValue(sdk);
    jest.mocked(fetchAds).mockResolvedValueOnce(free(1)).mockResolvedValue(free(2));
    await offer();
    expect(await screen.findByText(/2 of 3 ads left today\. Ads never show while you study\./)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Watch a short ad for 1 more AI credit' }));
    expect(sdk.loadRewarded).toHaveBeenCalledWith('u1');
    expect(await screen.findByText('Thanks! 1 AI credit was added for today.', {}, { timeout: 4000 })).toBeOnTheScreen();
    expect(screen.getByText(/1 of 3 ads left today/)).toBeOnTheScreen();
    expect(adBreaks.forget).toHaveBeenCalled();
  });

  it('gives nothing for an ad closed before the end', async () => {
    jest.mocked(adSdk).mockReturnValue(fakeSdk('closed early'));
    jest.mocked(fetchAds).mockResolvedValue(free(0));
    await offer();
    await fireEvent.press(await screen.findByRole('button', { name: 'Watch a short ad for 1 more AI credit' }));
    expect(await screen.findByText('The ad was closed before the end, so no credit this time.')).toBeOnTheScreen();
    expect(fetchAds).toHaveBeenCalledTimes(1);
  });

  it('says so when no ad is ready', async () => {
    jest.mocked(adSdk).mockReturnValue(fakeSdk('no ad'));
    jest.mocked(fetchAds).mockResolvedValue(free(0));
    await offer();
    await fireEvent.press(await screen.findByRole('button', { name: 'Watch a short ad for 1 more AI credit' }));
    expect(await screen.findByText('No ad is ready right now. Try again in a little while.')).toBeOnTheScreen();
  });
});
