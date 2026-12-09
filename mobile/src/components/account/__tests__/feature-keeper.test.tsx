import { render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import { FeatureKeeper } from '@/components/account/feature-keeper';
import { AccountContext, type AccountContextValue } from '@/providers/account-context';
import { getKnownFeatures, setKnownFeatures } from '@/services/feature-locks';
import { useMyPlan, usePlans } from '@/services/plans-api';
import { TestQueryProvider } from '@/test-utils/query';

jest.mock('@/services/auth-fetch', () => ({ signedInFetchOptions: async () => ({ credentials: 'omit', headers: {} }) }));

const terms = { version: 1, monthlyPaise: 0, annualPaise: null, dailyCredits: 3, mcpWritesPerDay: 10, storageMb: 100, rolloverCap: 0, ads: false };
const PLANS = [
  { id: 'free', name: 'Free', ...terms, features: [] },
  { id: 'plus', name: 'Plus', ...terms, features: ['learning_paths', 'memories'] },
];
const MINE = {
  plan: PLANS[1],
  source: 'grant',
  endsAt: null,
  usage: {
    ai: { used: 0, limit: 15, left: 15, rollover: null, resetsAt: new Date().toISOString() },
    storage: { usedBytes: 0, limitBytes: 300 * 1024 * 1024 },
    mcp: { writesToday: 0, limit: null, resetsAt: new Date().toISOString() },
  },
};

const realFetch = global.fetch;
/** Answers GET /api/plans and /api/plans/mine; `null` = that one fails. */
function serve({ mine = MINE as object | null } = {}) {
  global.fetch = jest.fn(async (url: string) => {
    const body = url.endsWith('/api/plans/mine') ? mine : url.endsWith('/api/plans') ? { currency: 'INR', plans: PLANS } : null;
    return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404, json: async () => ({ error: 'Not Found' }) };
  }) as unknown as typeof fetch;
}

const user = { id: 'u1', name: 'Asha', email: 'asha@example.com' };
/** Says when the price list has come and the student's plan has failed to (they share the keeper's cache). */
function Loaded() {
  const plans = usePlans();
  const mine = useMyPlan(user.id);
  return <Text>{plans.data && mine.isError ? 'plans in, mine failed' : ''}</Text>;
}
const keep = (account: Partial<AccountContextValue> | null) =>
  render(
    <TestQueryProvider>
      <AccountContext.Provider value={account as AccountContextValue | null}>
        <FeatureKeeper />
        <Loaded />
      </AccountContext.Provider>
    </TestQueryProvider>,
  );

afterEach(() => {
  global.fetch = realFetch;
  setKnownFeatures(null);
});

describe('FeatureKeeper', () => {
  it("knows a signed-in student's plan features", async () => {
    serve();
    await keep({ user, isPending: false });
    await waitFor(() => expect(getKnownFeatures()).toEqual({ features: ['learning_paths', 'memories'], plans: PLANS }));
  });

  it("gives a guest Free's", async () => {
    serve();
    for (const account of [{ user: null, isPending: false }, null]) {
      setKnownFeatures(null);
      const shown = await keep(account);
      await waitFor(() => expect(getKnownFeatures()).toEqual({ features: [], plans: PLANS }));
      await shown.unmount();
    }
  });

  it('knows nothing while the session is checked', async () => {
    serve();
    await keep({ user, isPending: true });
    // Free's terms have come: still nothing known for someone who may be signed in.
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(getKnownFeatures()).toBeNull();
  });

  it("knows nothing when the student's plan can't be loaded", async () => {
    serve({ mine: null });
    await keep({ user, isPending: false });
    // Free's terms are there, but they aren't this student's.
    expect(await screen.findByText('plans in, mine failed')).toBeOnTheScreen();
    expect(getKnownFeatures()).toBeNull();
  });
});
