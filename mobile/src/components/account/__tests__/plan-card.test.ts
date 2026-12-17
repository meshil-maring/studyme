import { planStatus } from '@/components/account/plan-card';
import type { MyPlan } from '@/services/plans-api';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);

const mine = (over: Partial<MyPlan>): MyPlan => ({
  plan: { id: 'pro', name: 'Pro', version: 1, monthlyPaise: 49_900, annualPaise: 499_000, dailyCredits: 100, mcpWritesPerDay: null, storageMb: 1_024, rolloverCap: 0, ads: false, maxUsers: 3, features: [] },
  source: 'grant',
  endsAt: null,
  usage: {
    ai: { used: 0, limit: 100, left: 100, rollover: null, resetsAt: '2026-12-09T18:30:00.000Z' },
    storage: { usedBytes: 0, limitBytes: 1_024 * 1_048_576 },
    mcp: { writesToday: 0, limit: null, resetsAt: '2026-12-09T18:30:00.000Z' },
  },
  ...over,
});

describe('what the plan card says about the plan', () => {
  const now = new Date(2026, 11, 9, 10, 0);
  const asha = { id: 'u1', name: 'Asha' };

  it("says whose plan it is to a user the main account added, and when it ends, but not when it renews", () => {
    expect(planStatus(mine({ sharedBy: asha }), now)).toBe("Asha's plan, shared with you.");
    const tomorrow = new Date(2026, 11, 10, 8, 0).toISOString();
    expect(planStatus(mine({ sharedBy: asha, source: 'trial', endsAt: tomorrow }), now)).toBe("Asha's plan, shared with you. It ends tomorrow at 8:00 am.");
    expect(planStatus(mine({ sharedBy: asha, source: 'play', renews: true, endsAt: tomorrow }), now)).toBe("Asha's plan, shared with you.");
    expect(planStatus(mine({ sharedBy: asha, source: 'play', renews: false, endsAt: tomorrow }), now)).toBe("Asha's plan, shared with you. It ends tomorrow at 8:00 am.");
  });

  it('says where the main account has its plan from, as before', () => {
    expect(planStatus(mine({ sharedBy: null }), now)).toBe('Given to you by StudyMeAI.');
    expect(planStatus(mine({}), now)).toBe('Given to you by StudyMeAI.');
  });

  it('says a plan from an offer is one, and when it ends', () => {
    const in3Days = new Date(2026, 11, 12, 10, 0).toISOString();
    expect(planStatus(mine({ source: 'offer', endsAt: in3Days }), now)).toBe("From an offer. It ends on Saturday 12 December (in 3 days), then you're on Free.");
    expect(planStatus(mine({ source: 'offer' }), now)).toBe('From an offer.');
  });
});
