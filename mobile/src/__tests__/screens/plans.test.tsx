import { fireEvent, render, screen } from '@testing-library/react-native';

import PlansScreen from '@/app/plans';
import { useAccount } from '@/providers/account';
import { TestQueryProvider } from '@/test-utils/query';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('@/providers/account', () => ({ useAccount: jest.fn() }));
jest.mock('@/services/auth-fetch', () => ({ signedInFetchOptions: async () => ({ credentials: 'omit', headers: {} }) }));

const terms = { version: 1, ads: false, features: [] };
const PLANS = [
  { id: 'free', name: 'Free', monthlyPaise: 0, annualPaise: null, dailyCredits: 3, mcpWritesPerDay: 10, storageMb: 100, rolloverCap: 0, ...terms },
  { id: 'starter', name: 'Starter', monthlyPaise: 7_900, annualPaise: 49_000, dailyCredits: 10, mcpWritesPerDay: 50, storageMb: 200, rolloverCap: 0, ...terms },
  { id: 'pro_max', name: 'Pro Max', monthlyPaise: 199_900, annualPaise: 1_999_000, dailyCredits: 500, mcpWritesPerDay: null, storageMb: 10_240, rolloverCap: 5_000, ...terms },
];
const today = new Date();
const in6Days = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 6, 12, 0).toISOString();
const MINE = {
  plan: PLANS[1],
  source: 'trial',
  endsAt: in6Days,
  usage: {
    ai: { used: 4, limit: 10, left: 6, rollover: null, resetsAt: new Date().toISOString() },
    storage: { usedBytes: 0, limitBytes: 200 * 1024 * 1024 },
    mcp: { writesToday: 0, limit: 50, resetsAt: new Date().toISOString() },
  },
};

const realFetch = global.fetch;
/** Answers GET /api/plans and /api/plans/mine; `null` = the server doesn't have that route. */
function serve({ plans = { currency: 'INR', plans: PLANS } as object | null, mine = MINE as object | null } = {}) {
  global.fetch = jest.fn(async (url: string) => {
    const body = url.endsWith('/api/plans/mine') ? mine : url.endsWith('/api/plans') ? plans : null;
    return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404, json: async () => ({ error: 'Not Found' }) };
  }) as unknown as typeof fetch;
}

const renderPlans = () =>
  render(
    <TestQueryProvider>
      <PlansScreen />
    </TestQueryProvider>,
  );

beforeEach(() => {
  jest.mocked(useAccount).mockReturnValue({ user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false } as never);
});
afterEach(() => {
  global.fetch = realFetch;
});

describe('Plans', () => {
  it('lists every plan, its price and what it gives, and marks the free trial', async () => {
    serve();
    await renderPlans();

    expect(await screen.findByText('₹79 a month or ₹490 a year')).toBeOnTheScreen();
    expect(screen.getByText('Free')).toBeOnTheScreen();
    expect(screen.getByText('₹0')).toBeOnTheScreen();
    expect(screen.getByText('₹1,999 a month or ₹19,990 a year')).toBeOnTheScreen();
    expect(screen.getByText('3 AI credits a day')).toBeOnTheScreen();
    expect(screen.getByText('10 GB of file storage')).toBeOnTheScreen();
    expect(screen.getByText('No daily limit on changes by ChatGPT or Claude')).toBeOnTheScreen();
    expect(screen.getByText('Unused AI credits carry over, up to 5,000')).toBeOnTheScreen();

    expect(await screen.findByText("You're on Starter")).toBeOnTheScreen();
    expect(screen.getByText(/^Free trial\. It ends on \w+ \d+ \w+ \(in 6 days\), then you're on Free\. Nothing is deleted\.$/)).toBeOnTheScreen();
    expect(screen.getByText('Your free trial')).toBeOnTheScreen();
    expect(screen.getByText("Paid plans can't be bought in the app yet.")).toBeOnTheScreen();
    // Nothing to buy yet.
    expect(screen.queryByRole('button', { name: /buy|upgrade|subscribe/i })).toBeNull();
  });

  it('shows the plans to guests, without a plan of their own', async () => {
    jest.mocked(useAccount).mockReturnValue({ user: null, isPending: false } as never);
    serve();
    await renderPlans();
    expect(await screen.findByText('₹79 a month or ₹490 a year')).toBeOnTheScreen();
    expect(screen.queryByText(/^You're on/)).toBeNull();
    expect(screen.queryByText('Your plan')).toBeNull();
    expect(jest.mocked(global.fetch).mock.calls.map(([url]) => url)).not.toContainEqual(expect.stringMatching(/mine$/));
  });

  it('says when the plans could not be loaded, and tries again', async () => {
    serve({ plans: null, mine: null });
    await renderPlans();
    expect(await screen.findByText("The plans couldn't be loaded. Try again later.")).toBeOnTheScreen();

    serve();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('₹79 a month or ₹490 a year')).toBeOnTheScreen();
  });
});
