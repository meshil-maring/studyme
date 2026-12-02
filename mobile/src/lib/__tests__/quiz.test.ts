import { markAnswer, percentOf, questionsToRetry, rightAnswer, scoreOf, troubleQuestions, type QuizAttempt, type QuizQuestion } from '@/lib/quiz';

const mcq: QuizQuestion = { id: 'q1', type: 'mcq', question: 'Speedup?', options: ['T1/Tp', 'Tp/T1', 'p', '1'], answer: 0, explanation: '' };
const tf: QuizQuestion = { id: 'q2', type: 'true_false', question: 'E can exceed 1.', answer: false, explanation: '' };
const fill: QuizQuestion = { id: 'q3', type: 'fill_blank', question: 'E = S / ____', answer: 'p', accept: ['processors'], explanation: '' };
const written: QuizQuestion = { id: 'q4', type: 'short_answer', question: 'Define S.', answer: 'T1/Tp', keyPoints: [], explanation: '' };

const attempt = (finishedAt: string, marks: [string, 'correct' | 'partial' | 'wrong'][], mode: 'all' | 'wrong' = 'all'): QuizAttempt => ({
  id: finishedAt,
  quizId: 'z',
  mode,
  responses: marks.map(([questionId, mark]) => ({ questionId, given: null, mark })),
  score: 0,
  total: marks.length,
  startedAt: finishedAt,
  finishedAt,
});

describe('marking', () => {
  it('marks multiple choice and true/false exactly', () => {
    expect(markAnswer(mcq, 0)).toBe('correct');
    expect(markAnswer(mcq, 2)).toBe('wrong');
    expect(markAnswer(tf, false)).toBe('correct');
    expect(markAnswer(tf, true)).toBe('wrong');
    expect(markAnswer(tf, null)).toBe('wrong');
  });

  it('accepts a filled-in word in any case, spacing or punctuation, and other accepted answers', () => {
    expect(markAnswer(fill, '  P. ')).toBe('correct');
    expect(markAnswer(fill, 'Processors')).toBe('correct');
    expect(markAnswer(fill, 'q')).toBe('wrong');
    expect(markAnswer(fill, '   ')).toBe('wrong');
  });

  it('leaves written answers to the student', () => {
    expect(() => markAnswer(written, 'x')).toThrow();
  });

  it('shows the right answer as words', () => {
    expect(rightAnswer(mcq)).toBe('T1/Tp');
    expect(rightAnswer(tf)).toBe('False');
    expect(rightAnswer(fill)).toBe('p');
  });
});

describe('scores', () => {
  it('counts a partly right answer as half', () => {
    const responses = [
      { questionId: 'a', given: null, mark: 'correct' as const },
      { questionId: 'b', given: null, mark: 'partial' as const },
      { questionId: 'c', given: null, mark: 'wrong' as const },
    ];
    expect(scoreOf(responses)).toEqual({ score: 1.5, total: 3, percent: 50 });
    expect(scoreOf([])).toEqual({ score: 0, total: 0, percent: 0 });
    expect(percentOf({ score: 2, total: 3 })).toBe(67);
  });
});

describe('questionsToRetry', () => {
  it('lists the questions whose latest answer was not fully right, in quiz order', () => {
    const attempts = [
      attempt('2026-12-02T10:00', [['q1', 'wrong'], ['q2', 'wrong'], ['q3', 'correct'], ['q4', 'partial']]),
      // A later retry got q1 right.
      attempt('2026-12-02T11:00', [['q1', 'correct'], ['q2', 'wrong'], ['q4', 'partial']], 'wrong'),
    ];
    expect(questionsToRetry([mcq, tf, fill, written], attempts).map((q) => q.id)).toEqual(['q2', 'q4']);
  });

  it('is empty before any attempt', () => {
    expect(questionsToRetry([mcq], [])).toEqual([]);
  });
});

describe('troubleQuestions', () => {
  it('ranks questions by how often they were missed', () => {
    const attempts = [
      attempt('1', [['q1', 'wrong'], ['q2', 'correct'], ['q3', 'partial']]),
      attempt('2', [['q1', 'wrong'], ['q2', 'correct'], ['q3', 'correct']]),
    ];
    expect(troubleQuestions([mcq, tf, fill], attempts)).toEqual([
      { question: mcq, wrong: 2, asked: 2 },
      { question: fill, wrong: 1, asked: 2 },
    ]);
  });
});
