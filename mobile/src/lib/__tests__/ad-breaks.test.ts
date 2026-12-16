import { createAdBreaks, SETTLE_MS, type AdBreakDeps } from '@/lib/ad-breaks';
import type { AdSdk, LoadedAd } from '@/lib/ad-sdk';
import type { AdsView } from '@/services/ads-api';

jest.mock('@/lib/ad-sdk', () => ({ adSdk: () => null }));
jest.mock('@/services/ads-api', () => ({ fetchAds: jest.fn(), claimBreak: jest.fn() }));

// Break ads (lib/ad-breaks.ts): only at a break, only when due by the server's clock, only with an ad
// already loaded, never in the first minutes after the app opens. Google is a fake here.

const MINUTE = 60_000;
const OPENED = Date.parse('2026-12-16T05:00:00.000Z');

function setUp({ nextIn = 0, ads = true, sdk = true }: { nextIn?: number; ads?: boolean; sdk?: boolean } = {}) {
  let now = OPENED;
  let active = true;
  const shown: string[] = [];
  let loads = 0;
  const fake: AdSdk = {
    loadRewarded: jest.fn(),
    loadBreak: jest.fn(async (): Promise<LoadedAd> => {
      const name = `ad-${++loads}`;
      return { show: async () => (shown.push(name), { earned: false }) };
    }),
  };
  let nextAt = new Date(OPENED + nextIn).toISOString();
  const view = (): AdsView =>
    ads ? { ads: true, breaks: { everyMinutes: 120, nextAt }, rewards: { perDay: 3, today: 0, left: 3, credits: 1 } } : { ads: false };
  const server = { says: true };
  const deps: AdBreakDeps = {
    sdk: () => (sdk ? fake : null),
    fetchAds: jest.fn(async () => view()),
    claimBreak: jest.fn(async () => {
      if (!server.says) return { show: false, nextAt };
      nextAt = new Date(now + 120 * MINUTE).toISOString();
      return { show: true, nextAt };
    }),
    now: () => now,
    isActive: () => active,
  };
  const breaks = createAdBreaks(deps);
  /** Lets the ad finish loading. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    breaks,
    deps,
    fake,
    shown,
    server,
    wait: (ms: number) => void (now += ms),
    setActive: (value: boolean) => void (active = value),
    settle,
  };
}

describe('break ads', () => {
  it('none where ads can’t show (the web, older phone builds), and nothing is asked', async () => {
    const t = setUp({ sdk: false });
    t.wait(SETTLE_MS + MINUTE);
    expect(await t.breaks.atBreak()).toBe(false);
    expect(t.deps.fetchAds).not.toHaveBeenCalled();
  });

  it('none in the first 5 minutes after the app opens', async () => {
    const t = setUp();
    t.wait(SETTLE_MS - 1);
    expect(await t.breaks.atBreak()).toBe(false);
    expect(t.deps.fetchAds).not.toHaveBeenCalled();
  });

  it('none on a plan without ads, and no ad is loaded', async () => {
    const t = setUp({ ads: false });
    t.wait(SETTLE_MS);
    expect(await t.breaks.atBreak()).toBe(false);
    expect(t.fake.loadBreak).not.toHaveBeenCalled();
  });

  it('loads nothing while the next is far off', async () => {
    const t = setUp({ nextIn: 90 * MINUTE });
    t.wait(SETTLE_MS);
    expect(await t.breaks.atBreak()).toBe(false);
    expect(t.fake.loadBreak).not.toHaveBeenCalled();
    expect(t.deps.claimBreak).not.toHaveBeenCalled();
  });

  it('loads one at a break shortly before it is due, and shows it at the first break after', async () => {
    const t = setUp({ nextIn: 20 * MINUTE });
    t.wait(10 * MINUTE);
    expect(await t.breaks.atBreak()).toBe(false);
    await t.settle();
    expect(t.fake.loadBreak).toHaveBeenCalledTimes(1);
    expect(t.deps.claimBreak).not.toHaveBeenCalled();

    t.wait(15 * MINUTE);
    expect(await t.breaks.atBreak()).toBe(true);
    expect(t.shown).toEqual(['ad-1']);
    expect(t.deps.claimBreak).toHaveBeenCalledTimes(1);
  });

  it('due but no ad loaded: loads one and waits for the next break, never keeping the student waiting', async () => {
    const t = setUp();
    t.wait(SETTLE_MS);
    expect(await t.breaks.atBreak()).toBe(false);
    expect(t.shown).toEqual([]);
    await t.settle();
    expect(await t.breaks.atBreak()).toBe(true);
    expect(t.shown).toEqual(['ad-1']);
  });

  it('one per interval: after showing, the next break has none', async () => {
    const t = setUp();
    t.wait(SETTLE_MS);
    await t.breaks.atBreak();
    await t.settle();
    expect(await t.breaks.atBreak()).toBe(true);
    t.wait(MINUTE);
    expect(await t.breaks.atBreak()).toBe(false);
    expect(t.deps.claimBreak).toHaveBeenCalledTimes(1);
  });

  it('shows nothing when the server says no (another phone had one), and keeps the ad', async () => {
    const t = setUp();
    t.server.says = false;
    t.wait(SETTLE_MS);
    await t.breaks.atBreak();
    await t.settle();
    expect(await t.breaks.atBreak()).toBe(false);
    expect(t.shown).toEqual([]);
    t.server.says = true;
    expect(await t.breaks.atBreak()).toBe(true);
    expect(t.fake.loadBreak).toHaveBeenCalledTimes(1);
  });

  it('never while the app is in the background', async () => {
    const t = setUp();
    t.wait(SETTLE_MS);
    await t.breaks.atBreak();
    await t.settle();
    t.setActive(false);
    expect(await t.breaks.atBreak()).toBe(false);
    expect(t.deps.claimBreak).not.toHaveBeenCalled();
  });

  it('loads a new ad when the one loaded is close to expiring', async () => {
    const t = setUp({ nextIn: 10 * MINUTE });
    t.wait(SETTLE_MS);
    await t.breaks.atBreak();
    await t.settle();
    t.wait(55 * MINUTE);
    expect(await t.breaks.atBreak()).toBe(false);
    await t.settle();
    expect(t.fake.loadBreak).toHaveBeenCalledTimes(2);
    expect(await t.breaks.atBreak()).toBe(true);
    expect(t.shown).toEqual(['ad-2']);
  });

  it('asks the server again only every 5 minutes, or when told to forget', async () => {
    const t = setUp({ nextIn: 90 * MINUTE });
    t.wait(SETTLE_MS);
    await t.breaks.atBreak();
    await t.breaks.atBreak();
    expect(t.deps.fetchAds).toHaveBeenCalledTimes(1);
    t.wait(5 * MINUTE + 1);
    await t.breaks.atBreak();
    expect(t.deps.fetchAds).toHaveBeenCalledTimes(2);
    t.breaks.forget();
    await t.breaks.atBreak();
    expect(t.deps.fetchAds).toHaveBeenCalledTimes(3);
  });
});
