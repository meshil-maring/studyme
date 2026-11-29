import type { Rating } from '@/data/types';
import { masteredOn, schedules } from '@/lib/srs';

const plan = (...reviews: [day: string, rating: Rating][]) =>
  schedules(reviews.map(([day, rating]) => ({ cardId: 'c', day, rating }))).get('c')!;

const mastered: [string, Rating][] = [
  ['2026-01-01', 'ok'],
  ['2026-01-04', 'ok'],
  ['2026-01-11', 'ok'],
  ['2026-01-25', 'ok'],
];

describe('spaced repetition', () => {
  it('spaces OK by one step and Easy by two', () => {
    expect(plan(['2026-01-01', 'ok'])).toMatchObject({ step: 1, due: '2026-01-04' });
    expect(plan(['2026-01-01', 'easy'])).toMatchObject({ step: 2, due: '2026-01-08' });
    expect(plan(['2026-01-01', 'hard'])).toMatchObject({ step: 0, due: '2026-01-02' });
  });

  it('masters a card only through spaced successes, not one right answer', () => {
    expect(plan(mastered[0]).mastered).toBe(false);
    expect(plan(...mastered)).toMatchObject({ mastered: true, due: '2026-02-24' });
  });

  it('cannot be mastered by rating it again and again in a day', () => {
    const crammed = plan(...Array.from({ length: 6 }, (): [string, Rating] => ['2026-01-01', 'ok']));
    expect(crammed).toMatchObject({ mastered: false, due: '2026-01-04', reviews: 6, successes: 1 });
  });

  it('needs three on-time successes, even with Easy', () => {
    expect(plan(['2026-01-01', 'easy'], ['2026-01-08', 'easy']).mastered).toBe(false);
    expect(plan(['2026-01-01', 'easy'], ['2026-01-08', 'easy'], ['2026-02-07', 'easy']).mastered).toBe(true);
  });

  it('starts again after Hard, and remembers when mastery changed', () => {
    const lost = plan(...mastered, ['2026-03-01', 'hard']);
    expect(lost).toMatchObject({ mastered: false, step: 0, due: '2026-03-02', hard: 1 });
    expect(masteredOn(lost, '2026-01-24')).toBe(false);
    expect(masteredOn(lost, '2026-02-15')).toBe(true);
    expect(masteredOn(lost, '2026-03-01')).toBe(false);
  });
});
