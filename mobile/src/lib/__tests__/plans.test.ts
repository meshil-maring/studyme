import { clockText, endsText, percentUsed, planLines, priceText, rupees, storageText, usedText } from '@/lib/plans';
import type { Plan } from '@/services/plans-api';

const plan = (terms: Partial<Plan>): Plan => ({
  id: 'starter',
  name: 'Starter',
  version: 1,
  monthlyPaise: 7_900,
  annualPaise: 49_000,
  dailyCredits: 10,
  mcpWritesPerDay: 50,
  storageMb: 200,
  rolloverCap: 0,
  ads: false,
  features: [],
  ...terms,
});

describe('plans as the app shows them', () => {
  it('writes rupees from paise, grouped the Indian way', () => {
    expect(rupees(0)).toBe('₹0');
    expect(rupees(7_900)).toBe('₹79');
    expect(rupees(7_950)).toBe('₹79.50');
    expect(rupees(7_905)).toBe('₹79.05');
    expect(rupees(199_900)).toBe('₹1,999');
    expect(rupees(1_999_000)).toBe('₹19,990');
    expect(rupees(10_000_000)).toBe('₹1,00,000');
    expect(rupees(1_234_567_800)).toBe('₹1,23,45,678');
  });

  it('writes storage in MB and GB', () => {
    expect(storageText(100)).toBe('100 MB');
    expect(storageText(1_024)).toBe('1 GB');
    expect(storageText(10_240)).toBe('10 GB');
    expect(storageText(1_536)).toBe('1.5 GB');
    expect(usedText(0)).toBe('0 MB');
    expect(usedText(10)).toBe('1 KB');
    expect(usedText(740 * 1024)).toBe('740 KB');
    expect(usedText(12.44 * 1024 * 1024)).toBe('12.4 MB');
    expect(usedText(200 * 1024 * 1024)).toBe('200 MB');
    expect(usedText(1.25 * 1024 * 1024 * 1024)).toBe('1.3 GB');
  });

  it('fills a bar from 0 to 100', () => {
    expect(percentUsed(0, 10)).toBe(0);
    expect(percentUsed(3, 10)).toBe(30);
    expect(percentUsed(12, 10)).toBe(100);
    expect(percentUsed(0, 0)).toBe(0);
    expect(percentUsed(1, 0)).toBe(100);
  });

  it('says when something ends: today, tomorrow, or the day and how far off', () => {
    const now = new Date(2026, 11, 9, 9, 0);
    expect(clockText(new Date(2026, 11, 9, 0, 5))).toBe('12:05 am');
    expect(clockText(new Date(2026, 11, 9, 12, 0))).toBe('12:00 pm');
    expect(clockText(new Date(2026, 11, 9, 21, 30))).toBe('9:30 pm');
    expect(endsText(new Date(2026, 11, 9, 21, 30).toISOString(), now)).toBe('today at 9:30 pm');
    expect(endsText(new Date(2026, 11, 10, 8, 0).toISOString(), now)).toBe('tomorrow at 8:00 am');
    expect(endsText(new Date(2026, 11, 15, 10, 30).toISOString(), now)).toBe('on Tuesday 15 December (in 6 days)');
    expect(endsText(new Date(2026, 11, 9, 8, 0).toISOString(), now)).toBe('now');
  });

  it("writes a plan's price, and what it gives a line each", () => {
    expect(priceText(plan({ monthlyPaise: 0, annualPaise: null }))).toBe('₹0');
    expect(priceText(plan({}))).toBe('₹79 a month or ₹490 a year');
    expect(priceText(plan({ annualPaise: null }))).toBe('₹79 a month');

    expect(planLines(plan({})).map((l) => l.text)).toEqual(['10 AI credits a day', '200 MB of file storage', '50 changes a day by ChatGPT or Claude', 'No ads']);
    expect(planLines(plan({ dailyCredits: 1, mcpWritesPerDay: 1 })).map((l) => l.text)).toEqual([
      '1 AI credit a day',
      '200 MB of file storage',
      '1 change a day by ChatGPT or Claude',
      'No ads',
    ]);
    // Free: its ads, and never "No ads" on a free plan without them.
    expect(planLines(plan({ monthlyPaise: 0, annualPaise: null, ads: true })).at(-1)).toEqual({ icon: 'megaphone-outline', text: 'A few ads, never while you study' });
    expect(planLines(plan({ monthlyPaise: 0, annualPaise: null, ads: false })).map((l) => l.text)).not.toContain('No ads');
    expect(planLines(plan({ dailyCredits: 500, mcpWritesPerDay: null, storageMb: 10_240, rolloverCap: 5_000 })).map((l) => l.text)).toEqual([
      '500 AI credits a day',
      '10 GB of file storage',
      'No daily limit on changes by ChatGPT or Claude',
      'Unused AI credits carry over, up to 5,000',
      'No ads',
    ]);
    // The features the app checks, when the plan has them; the others aren't shown.
    expect(planLines(plan({ features: ['learning_paths', 'memories', 'advanced_reminders', 'advanced_ai'] })).slice(3)).toEqual([
      { icon: 'map-outline', text: 'New learning paths' },
      { icon: 'repeat-outline', text: 'Memories: questions that come back in time' },
      { icon: 'checkmark-circle-outline', text: 'No ads' },
    ]);
    // Study music and background sounds (Starter and up), one line; themes aren't built, so not shown.
    expect(planLines(plan({ features: ['themes', 'study_music', 'background_sounds'] })).slice(3)).toEqual([
      { icon: 'musical-notes-outline', text: 'Study music and background sounds' },
      { icon: 'checkmark-circle-outline', text: 'No ads' },
    ]);
    expect(planLines(plan({ features: ['study_music'] })).slice(3, 4)).toEqual([{ icon: 'musical-notes-outline', text: 'Study music' }]);
    expect(planLines(plan({ features: ['background_sounds'] })).slice(3, 4)).toEqual([{ icon: 'musical-notes-outline', text: 'Background sounds' }]);
    expect(planLines(plan({ features: ['themes'] })).map((l) => l.text)).not.toContain('Themes for notes and flashcards');
    // A plan for more than one person (the main account included); a server from before says nothing.
    expect(planLines(plan({ maxUsers: 3 })).slice(3, 4)).toEqual([{ icon: 'people-outline', text: 'Up to 3 users, each with their own notes and decks' }]);
    expect(planLines(plan({ maxUsers: 1 })).map((l) => l.icon)).not.toContain('people-outline');
    expect(planLines(plan({})).map((l) => l.icon)).not.toContain('people-outline');
  });
});
