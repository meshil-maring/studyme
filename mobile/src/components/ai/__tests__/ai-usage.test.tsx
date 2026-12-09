import { fireEvent, render, screen } from '@testing-library/react-native';

import { AiUsageLine, usageText } from '@/components/ai/ai-usage';
import { useAccount } from '@/providers/account-context';
import { fetchAiStatus } from '@/services/ai-api';
import { mockRouter } from '@/test-utils/mock-router';
import { TestQueryProvider } from '@/test-utils/query';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('@/providers/account-context', () => ({ useAccount: jest.fn(), useOptionalAccount: jest.fn() }));
jest.mock('@/services/ai-api', () => {
  const actual = jest.requireActual('@/services/ai-api');
  const { useQuery } = jest.requireActual('@tanstack/react-query');
  const fetchAiStatus = jest.fn();
  return {
    ...actual,
    fetchAiStatus,
    useAiStatus: (userId: string | null) =>
      useQuery({ queryKey: actual.aiStatusKey(userId), queryFn: () => fetchAiStatus(), enabled: userId !== null }),
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useAccount).mockReturnValue({ user: { id: 'u1' }, isPending: false } as never);
});

describe('AI credits left today', () => {
  it('says what is left, what the last request used, and what is carried over', () => {
    expect(usageText({ used: 4, limit: 30, left: 26 })).toBe('26 of 30 AI credits left today');
    expect(usageText({ used: 1, limit: 30, left: 29, cost: 1 })).toBe('Used 1 AI credit · 29 of 30 left today');
    expect(usageText({ used: 2, limit: 1, left: 0, cost: 2, rollover: null })).toBe('No AI credits left today (1 a day). More tomorrow.');
    expect(usageText({ used: 20, limit: 500, left: 480, cost: 20, rollover: 1_200 })).toBe('Used 20 AI credits · 480 of 500 left today · 1,200 carried over');
    // Today's are used up, but there are credits carried over to spend.
    expect(usageText({ used: 500, limit: 500, left: 0, rollover: 40 })).toBe('0 of 500 AI credits left today · 40 carried over');
    expect(usageText({ used: 500, limit: 500, left: 0, rollover: 0 })).toBe('No AI credits left today (500 a day). More tomorrow.');
  });

  it('links to the plans when none are left', async () => {
    jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 3, limit: 3, left: 0, rollover: null } });
    await render(
      <TestQueryProvider>
        <AiUsageLine />
      </TestQueryProvider>,
    );
    expect(await screen.findByText(/^No AI credits left today \(3 a day\)\. More tomorrow\./)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('link', { name: 'See plans' }));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/plans');
  });

  it('has no link while there are credits left', async () => {
    jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 1, limit: 3, left: 2, rollover: null } });
    await render(
      <TestQueryProvider>
        <AiUsageLine />
      </TestQueryProvider>,
    );
    expect(await screen.findByText('2 of 3 AI credits left today')).toBeOnTheScreen();
    expect(screen.queryByRole('link', { name: 'See plans' })).toBeNull();
  });
});
