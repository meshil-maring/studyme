import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { AiUsageLine, useUpdateAiUsage, usageText } from '@/components/ai/ai-usage';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { fetchAiStatus, type AiUsage } from '@/services/ai-api';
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

  it('counts credits from ads in today’s', () => {
    expect(usageText({ used: 1, limit: 3, left: 3, bonus: 1 })).toBe('3 of 4 AI credits left today (1 from an ad)');
    expect(usageText({ used: 3, limit: 3, left: 2, bonus: 2, cost: 1 })).toBe('Used 1 AI credit · 2 of 5 left today (2 from ads)');
    expect(usageText({ used: 4, limit: 3, left: 0, bonus: 1, rollover: null })).toBe('No AI credits left today (3 a day, plus 1 from an ad). More tomorrow.');
    expect(usageText({ used: 1, limit: 3, left: 2, bonus: 0 })).toBe('2 of 3 AI credits left today');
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
    expect(screen.queryByText(/AI budget/)).toBeNull();
  });
});

describe("When StudyMeAI's monthly AI budget has run out", () => {
  const resumesAt = '2026-12-31T18:30:00.000Z';
  const fast = {
    kind: 'fast' as const,
    message: "StudyMeAI's AI budget for this month has run out, so until 1 January (India time) the AI answers with its lighter, faster model.",
    resumesAt,
  };
  const paused = {
    kind: 'paused' as const,
    message: "AI on the free plan is paused for the rest of the month: StudyMeAI's AI budget for this month has run out. It's back on 1 January (India time).",
    resumesAt,
  };
  const classes = (text: string) => String(screen.getByText(text).props.className);

  /** Stands in for an AI screen: its answer's credits replace the ones kept for every screen. */
  function Answered({ usage }: { usage: AiUsage }) {
    const update = useUpdateAiUsage();
    return <Text onPress={() => update(usage)}>Answer</Text>;
  }

  it('says the AI uses its faster model, under the credits, until an answer says it is back to normal', async () => {
    jest.mocked(useOptionalAccount).mockReturnValue({ user: { id: 'u1' } } as never);
    jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 1, limit: 3, left: 2, rollover: null, ceiling: fast } });
    await render(
      <TestQueryProvider>
        <AiUsageLine />
        <Answered usage={{ used: 2, limit: 3, left: 1, cost: 1, rollover: null }} />
      </TestQueryProvider>,
    );
    expect(await screen.findByText('2 of 3 AI credits left today')).toBeOnTheScreen();
    expect(screen.getByText(fast.message)).toBeOnTheScreen();
    expect(classes(fast.message)).toContain('text-muted');

    await fireEvent.press(screen.getByText('Answer'));
    expect(await screen.findByText('Used 1 AI credit · 1 of 3 left today')).toBeOnTheScreen();
    expect(screen.queryByText(fast.message)).toBeNull();
  });

  it('says AI is paused, as a warning, once an answer says so', async () => {
    jest.mocked(useOptionalAccount).mockReturnValue({ user: { id: 'u1' } } as never);
    jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 0, limit: 3, left: 3, rollover: null } });
    await render(
      <TestQueryProvider>
        <AiUsageLine />
        <Answered usage={{ used: 0, limit: 3, left: 3, rollover: null, ceiling: paused }} />
      </TestQueryProvider>,
    );
    expect(await screen.findByText('3 of 3 AI credits left today')).toBeOnTheScreen();
    expect(screen.queryByText(paused.message)).toBeNull();

    await fireEvent.press(screen.getByText('Answer'));
    expect(await screen.findByText(paused.message)).toBeOnTheScreen();
    expect(classes(paused.message)).toContain('text-alert');
    expect(classes('3 of 3 AI credits left today')).toContain('text-muted');
  });
});
