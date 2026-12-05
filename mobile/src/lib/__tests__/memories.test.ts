import { memoryKey, memoryPlan, NEW_PER_DAY, ratingFor, whenDue, type MemoryItem, type MemoryReview } from '@/lib/memories';

const item = (n: number): MemoryItem => ({
  key: memoryKey('tab', `q${n}`),
  tabId: 'tab',
  noteId: 'note',
  noteTitle: 'Heart',
  tabTitle: 'Quiz',
  question: { id: `q${n}`, type: 'true_false', question: `Statement ${n}`, answer: true, explanation: '' },
});
const review = (n: number, day: string, rating: MemoryReview['rating']): MemoryReview => ({ key: memoryKey('tab', `q${n}`), day, rating });

describe('what Memories asks today', () => {
  it('starts new questions, a day’s share at a time', () => {
    const items = Array.from({ length: NEW_PER_DAY + 5 }, (_, i) => item(i));
    const plan = memoryPlan(items, [], '2026-12-05');
    expect(plan.due).toEqual([]);
    expect(plan.fresh).toHaveLength(NEW_PER_DAY);
    expect(plan.unseen).toBe(NEW_PER_DAY + 5);
    expect(plan.next).toBeNull();
  });

  it('counts new questions already started today towards the share', () => {
    const items = Array.from({ length: NEW_PER_DAY + 5 }, (_, i) => item(i));
    const plan = memoryPlan(items, [review(0, '2026-12-05', 'ok'), review(1, '2026-12-05', 'hard')], '2026-12-05');
    expect(plan.fresh).toHaveLength(NEW_PER_DAY - 2);
    expect(plan.unseen).toBe(NEW_PER_DAY + 3);
  });

  it('brings a missed question back tomorrow and a right one in three days', () => {
    const items = [item(1), item(2)];
    const reviews = [review(1, '2026-12-01', 'ok'), review(2, '2026-12-01', 'hard')];
    expect(memoryPlan(items, reviews, '2026-12-01')).toMatchObject({ due: [], fresh: [], next: { day: '2026-12-02', count: 1 } });
    expect(memoryPlan(items, reviews, '2026-12-02').due.map((i) => i.key)).toEqual([memoryKey('tab', 'q2')]);
    // The longest waiting first.
    expect(memoryPlan(items, reviews, '2026-12-04').due.map((i) => i.key)).toEqual([memoryKey('tab', 'q2'), memoryKey('tab', 'q1')]);
  });

  it('counts mastered questions, and ignores answers to questions no longer there', () => {
    const days = ['2026-11-01', '2026-11-04', '2026-11-11', '2026-11-25'];
    const reviews = [...days.map((day) => review(1, day, 'ok')), review(9, '2026-11-01', 'ok')];
    const plan = memoryPlan([item(1), item(2)], reviews, '2026-11-26');
    expect(plan).toMatchObject({ mastered: 1, learning: 0, unseen: 1 });
  });

  it('turns a mark into a rating', () => {
    expect(ratingFor('correct')).toBe('ok');
    expect(ratingFor('partial')).toBe('hard');
    expect(ratingFor('wrong')).toBe('hard');
  });

  it('says when a day comes', () => {
    const now = new Date(2026, 11, 5, 15);
    expect(whenDue('2026-12-05', now)).toBe('today');
    expect(whenDue('2026-12-06', now)).toBe('tomorrow');
    expect(whenDue('2026-12-08', now)).toBe('in 3 days');
    expect(whenDue('2026-12-20', now)).toBe('on Dec 20');
  });
});
