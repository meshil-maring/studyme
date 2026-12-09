import { featureState, needsText } from '@/lib/features';
import type { Plan } from '@/services/plans-api';

const plan = (id: string, name: string, features: string[]): Plan => ({
  id,
  name,
  version: 1,
  monthlyPaise: 0,
  annualPaise: null,
  dailyCredits: 3,
  mcpWritesPerDay: 10,
  storageMb: 100,
  rolloverCap: 0,
  ads: false,
  features,
});

describe('plan features', () => {
  it('is on or off by the plan, and unknown (nothing locked) without one', () => {
    expect(featureState(['learning_paths', 'memories'], 'memories')).toBe('on');
    expect(featureState(['learning_paths'], 'memories')).toBe('off');
    expect(featureState([], 'learning_paths')).toBe('off');
    expect(featureState(null, 'memories')).toBe('unknown');
  });

  it('names the cheapest plan with it, as the server lists them', () => {
    const plans = [plan('free', 'Free', []), plan('plus', 'Plus', ['memories']), plan('pro_max', 'Pro Max', ['memories', 'advanced_ai'])];
    expect(needsText(plans, 'memories')).toBe('Plus or higher');
    // The most a plan can be: no "or higher".
    expect(needsText(plans, 'advanced_ai')).toBe('Pro Max');
    expect(needsText(plans, 'learning_paths')).toBe('a higher plan');
    expect(needsText(null, 'memories')).toBe('a higher plan');
  });
});
