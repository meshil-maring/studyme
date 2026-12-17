import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type { ReactElement } from 'react';

import OfferLinkScreen from '@/app/offer/[code]';
import PlansScreen from '@/app/plans';
import { useAccount } from '@/providers/account';
import { TestQueryProvider } from '@/test-utils/query';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('@/providers/account', () => ({ useAccount: jest.fn() }));
jest.mock('@/services/auth-fetch', () => ({ signedInFetchOptions: async () => ({ credentials: 'omit', headers: {} }) }));

// Offers on Plans (components/account/offers.tsx) and an offer's link (app/offer/[code].tsx), against a
// stand-in for the server's /api/offers (backend src/offers/routes.ts).

const terms = { version: 1, ads: false, features: [] };
const PLANS = [
  { id: 'free', name: 'Free', monthlyPaise: 0, annualPaise: null, dailyCredits: 3, mcpWritesPerDay: 10, storageMb: 100, rolloverCap: 0, ...terms },
  { id: 'starter', name: 'Starter', monthlyPaise: 7_900, annualPaise: 49_000, dailyCredits: 10, mcpWritesPerDay: 50, storageMb: 200, rolloverCap: 0, ...terms },
  { id: 'pro', name: 'Pro', monthlyPaise: 49_900, annualPaise: 499_000, dailyCredits: 100, mcpWritesPerDay: null, storageMb: 1_024, rolloverCap: 0, ...terms },
];
const today = new Date();
const inDays = (n: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + n, 12, 0).toISOString();
const usage = {
  ai: { used: 4, limit: 10, left: 6, rollover: null, resetsAt: today.toISOString() },
  storage: { usedBytes: 0, limitBytes: 200 * 1024 * 1024 },
  mcp: { writesToday: 0, limit: 50, resetsAt: today.toISOString() },
};
const ON_TRIAL = { plan: PLANS[1], source: 'trial', endsAt: inDays(6), sharedBy: null, usage };
const FROM_OFFER = { plan: PLANS[2], source: 'offer', endsAt: inDays(30), sharedBy: null, usage };

/** An offer as GET /api/offers gives it: 30 days of Pro, 12 places left, to take by 31 December 2098. */
const offer = (over: object = {}) => ({
  id: 'o1',
  title: 'Exam season',
  details: 'For the board exams.',
  plan: { id: 'pro', name: 'Pro' },
  gives: 'days',
  days: 30,
  // Midnight at the start of 1 January 2099, as the server ends an offer after its last day.
  endsAt: new Date(2099, 0, 1).toISOString(),
  placesLeft: 12,
  ...over,
});

type Reply = { status: number; body: unknown } | Error;
type Route = (body: unknown) => Reply;
const ok = (body: unknown): Reply => ({ status: 200, body });
const refused = (status: number, error: string, code: string): Reply => ({ status, body: { error, code } });

let calls: { method: string; path: string; body: unknown }[] = [];
const realFetch = global.fetch;
/** Answers "METHOD /api/path" from `routes`, and 404 (no code: no such route) for the rest. */
function serve(routes: Record<string, Route>) {
  calls = [];
  global.fetch = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? 'GET';
    const path = url.slice(url.indexOf('/api/'));
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    const reply = routes[`${method} ${path}`]?.(body) ?? { status: 404, body: { error: 'Not Found' } };
    if (reply instanceof Error) throw reply;
    return { ok: reply.status < 400, status: reply.status, json: async () => reply.body };
  }) as unknown as typeof fetch;
}
const called = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);

const plansRoutes = (mine: object = ON_TRIAL): Record<string, Route> => ({
  'GET /api/plans': () => ok({ currency: 'INR', plans: PLANS }),
  'GET /api/plans/mine': () => ok(mine),
});

const renderScreen = (screenEl: ReactElement) => render(<TestQueryProvider>{screenEl}</TestQueryProvider>);

beforeEach(() => {
  jest.mocked(useAccount).mockReturnValue({ user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false } as never);
  jest.mocked(useLocalSearchParams).mockReturnValue({});
  jest.mocked(router.push).mockClear();
  jest.mocked(router.replace).mockClear();
});
afterEach(() => {
  global.fetch = realFetch;
});

describe('Offers on Plans', () => {
  it('lists the offers of free days for a main account, and takes one', async () => {
    let offers = [offer(), offer({ id: 'o2', title: 'Half price', gives: 'play', days: undefined, play: { productId: 'pro', basePlanId: 'yearly', offerId: 'half' } })];
    serve({
      ...plansRoutes(),
      'GET /api/offers': () => ok({ offers }),
      'POST /api/offers/o1/take': () => {
        offers = [];
        return ok(FROM_OFFER);
      },
    });
    await renderScreen(<PlansScreen />);

    expect(await screen.findByText('Offers for you')).toBeOnTheScreen();
    expect(screen.getByText('Exam season')).toBeOnTheScreen();
    expect(screen.getByText('30 days of Pro, free.')).toBeOnTheScreen();
    expect(screen.getByText('For the board exams.')).toBeOnTheScreen();
    expect(screen.getByText('Take it by 31 December 2098.')).toBeOnTheScreen();
    expect(screen.getByText('12 places left.')).toBeOnTheScreen();
    // Nothing can be bought in the app yet, so an offer to buy for less isn't listed.
    expect(screen.queryByText('Half price')).toBeNull();
    expect(await screen.findByText("You're on Starter")).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Get 30 days of Pro' }));
    expect(await screen.findByText('Done! 30 days of Pro are yours.')).toBeOnTheScreen();
    expect(called('POST', '/api/offers/o1/take')).toHaveLength(1);
    // The plan the server gave back shows at once, and the offers are asked for again: it's gone.
    expect(screen.getByText("You're on Pro")).toBeOnTheScreen();
    expect(screen.getByText(/^From an offer\. It ends .+, then you're on Free\.$/)).toBeOnTheScreen();
    expect(screen.getByText('Your plan')).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText('Exam season')).toBeNull());
    expect(screen.queryByText('Offers for you')).toBeNull();
    expect(called('GET', '/api/offers').length).toBeGreaterThanOrEqual(2);
  });

  it("says why an offer couldn't be taken, and asks for the offers again", async () => {
    serve({
      ...plansRoutes(),
      'GET /api/offers': () => ok({ offers: [offer({ placesLeft: 1, endsAt: null, details: null })] }),
      'POST /api/offers/o1/take': () => refused(410, 'All the places on this offer have been taken.', 'full'),
    });
    await renderScreen(<PlansScreen />);

    expect(await screen.findByText('1 place left.')).toBeOnTheScreen();
    expect(screen.queryByText(/^Take it by/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Get 30 days of Pro' }));
    expect(await screen.findByText('All the places on this offer have been taken.')).toBeOnTheScreen();
    await waitFor(() => expect(called('GET', '/api/offers')).toHaveLength(2));
    expect(screen.getByText("You're on Starter")).toBeOnTheScreen();
  });

  it('opens an offer by its code, and says when there is no such code', async () => {
    let offers: object[] = [];
    serve({
      ...plansRoutes(),
      'GET /api/offers': () => ok({ offers }),
      'POST /api/offers/unlock': (body) => {
        if ((body as { code: string }).code !== 'diwali') return refused(404, 'No offer has this code. Check it and try again.', 'no_such_code');
        offers = [offer({ id: 'o3', title: 'Diwali', days: 1, placesLeft: null })];
        return ok({ offer: offers[0] });
      },
    });
    await renderScreen(<PlansScreen />);

    await fireEvent.press(await screen.findByRole('button', { name: 'I have an offer code' }));
    expect(screen.queryByText('Offers for you')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Offer code'), 'di');
    expect(screen.getByRole('button', { name: 'Use code' })).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Offer code'), 'diwali ');
    await fireEvent.press(screen.getByRole('button', { name: 'Use code' }));

    expect(await screen.findByText('The code opened “Diwali”, above.')).toBeOnTheScreen();
    expect(called('POST', '/api/offers/unlock')[0]?.body).toEqual({ code: 'diwali' });
    expect(screen.getByText('Offers for you')).toBeOnTheScreen();
    expect(screen.getByText('1 day of Pro, free.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Get 1 day of Pro' })).toBeOnTheScreen();
    // The box closes once the code worked.
    expect(screen.queryByLabelText('Offer code')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'I have an offer code' }));
    await fireEvent.changeText(screen.getByLabelText('Offer code'), 'NOPE');
    await fireEvent.press(screen.getByRole('button', { name: 'Use code' }));
    expect(await screen.findByText('No offer has this code. Check it and try again.')).toBeOnTheScreen();
    expect(screen.getByLabelText('Offer code')).toBeOnTheScreen();
  });

  it('shows no offers to a user added to a plan, nor to a guest', async () => {
    serve({ ...plansRoutes({ ...ON_TRIAL, sharedBy: { id: 'u0', name: 'Ravi' } }), 'GET /api/offers': () => ok({ offers: [offer()] }) });
    const shared = await renderScreen(<PlansScreen />);
    expect(await screen.findByText(/^Ravi's plan, shared with you\./)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'I have an offer code' })).toBeNull();
    expect(screen.queryByText('Exam season')).toBeNull();
    expect(called('GET', '/api/offers')).toHaveLength(0);
    await shared.unmount();

    jest.mocked(useAccount).mockReturnValue({ user: null, isPending: false } as never);
    serve({ ...plansRoutes(), 'GET /api/offers': () => ok({ offers: [offer()] }) });
    await renderScreen(<PlansScreen />);
    expect(await screen.findByText('₹79 a month or ₹490 a year')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'I have an offer code' })).toBeNull();
    expect(called('GET', '/api/offers')).toHaveLength(0);
  });

  it('shows nothing about offers from a server from before them, but still the plan', async () => {
    serve(plansRoutes());
    await renderScreen(<PlansScreen />);
    expect(await screen.findByText("You're on Starter")).toBeOnTheScreen();
    await waitFor(() => expect(called('GET', '/api/offers')).toHaveLength(1));
    expect(screen.queryByText('Offers for you')).toBeNull();
    expect(screen.queryByText(/available/)).toBeNull();
  });
});

describe("An offer's link", () => {
  beforeEach(() => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ code: 'diwali' });
  });

  it('asks a guest to sign in first, without asking the server', async () => {
    jest.mocked(useAccount).mockReturnValue({ user: null, isPending: false } as never);
    serve({});
    await renderScreen(<OfferLinkScreen />);
    expect(screen.getByText('Sign in to get this offer')).toBeOnTheScreen();
    expect(screen.getByText('Offer code: DIWALI')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
    expect(router.push).toHaveBeenCalledWith('/account');
    expect(calls).toHaveLength(0);
  });

  it('opens the offer for the signed-in account, and takes it', async () => {
    serve({ 'POST /api/offers/unlock': () => ok({ offer: offer() }), 'POST /api/offers/o1/take': () => ok(FROM_OFFER) });
    await renderScreen(<OfferLinkScreen />);

    expect(await screen.findByText('Exam season')).toBeOnTheScreen();
    expect(called('POST', '/api/offers/unlock')[0]?.body).toEqual({ code: 'DIWALI' });
    expect(screen.getByText('30 days of Pro, free.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Get 30 days of Pro' }));
    expect(await screen.findByText('Done! 30 days of Pro are yours.')).toBeOnTheScreen();
    // Taken: no second go, and the way on is to the plan.
    expect(screen.queryByRole('button', { name: 'Get 30 days of Pro' })).toBeNull();
    expect(called('POST', '/api/offers/unlock')).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: 'See your plan' }));
    expect(router.replace).toHaveBeenCalledWith('/plans');
  });

  it("says why the offer can't be opened, with another go only when the server couldn't be reached", async () => {
    serve({ 'POST /api/offers/unlock': () => refused(410, 'This offer has ended.', 'ended') });
    const ended = await renderScreen(<OfferLinkScreen />);
    expect(await screen.findByText('This offer has ended.')).toBeOnTheScreen();
    expect(screen.getByText("Can't open this offer")).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'See plans' }));
    expect(router.replace).toHaveBeenCalledWith('/plans');
    await ended.unmount();

    let up = false;
    serve({ 'POST /api/offers/unlock': () => (up ? ok({ offer: offer() }) : new TypeError('Network request failed')) });
    await renderScreen(<OfferLinkScreen />);
    expect(await screen.findByText("Couldn't reach StudyMeAI. Check your connection and try again.")).toBeOnTheScreen();
    up = true;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Exam season')).toBeOnTheScreen();
  });

  it('passes on why a user added to a plan gets no offer', async () => {
    serve({ 'POST /api/offers/unlock': () => refused(403, 'Only the main account can take offers: they are for its plan. Switch to it first.', 'added_user') });
    await renderScreen(<OfferLinkScreen />);
    expect(await screen.findByText('Only the main account can take offers: they are for its plan. Switch to it first.')).toBeOnTheScreen();
  });
});
