import { fireEvent, render, screen } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ReactNode } from 'react';

import NewQuizScreen from '@/app/quiz-new';
import QuizPlayScreen from '@/app/quiz-play';
import QuizScreen from '@/app/quiz/[id]';
import QuizzesScreen from '@/app/quizzes';
import { createFolder } from '@/data/folders';
import { createNote } from '@/data/notes';
import { createQuiz, getQuiz, listAttempts, listQuizzes } from '@/data/quizzes';
import { AI_AUTHOR } from '@/lib/ai';
import type { QuizQuestion } from '@/lib/quiz';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { fetchAiStatus, runAi } from '@/services/ai-api';
import { mockRouter } from '@/test-utils/mock-router';
import { createTestQueryClient, TestQueryProvider } from '@/test-utils/query';
import { createTestDb } from '@/test-utils/test-db';

let mockDb: SQLiteDatabase;

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('@/providers/account-context', () => ({ useAccount: jest.fn(), useOptionalAccount: jest.fn() }));
jest.mock('@/services/auth-client', () => ({ authFetchOptions: jest.fn() }));
jest.mock('@/services/ai-api', () => {
  const actual = jest.requireActual('@/services/ai-api');
  const { useQuery } = jest.requireActual('@tanstack/react-query');
  const fetchAiStatus = jest.fn();
  return {
    ...actual,
    fetchAiStatus,
    runAi: jest.fn(),
    useAiStatus: (userId: string | null) =>
      useQuery({ queryKey: actual.aiStatusKey(userId), queryFn: () => fetchAiStatus(), enabled: userId !== null }),
  };
});

const usage = { used: 1, limit: 30, left: 29 };
const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false };
const wrap = (children: ReactNode) => <TestQueryProvider client={createTestQueryClient()}>{children}</TestQueryProvider>;

const QUESTIONS: QuizQuestion[] = [
  { id: 'q1', type: 'mcq', question: 'What is speedup?', options: ['T1/Tp', 'Tp/T1', 'p', '1'], answer: 0, explanation: 'By definition.' },
  { id: 'q2', type: 'true_false', question: 'Efficiency can be above 1.', answer: false, explanation: 'Ideal is 1.' },
  { id: 'q3', type: 'fill_blank', question: 'E = S divided by ____', answer: 'p', accept: [], explanation: '' },
  { id: 'q4', type: 'short_answer', question: 'Why is speedup limited?', answer: 'Serial parts.', keyPoints: ["Amdahl's law"], explanation: '' },
];

let folder: string;
let noteId: string;
beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  folder = await createFolder(mockDb, { parentId: null, name: 'Parallel' });
  noteId = await createNote(mockDb, folder, { title: 'Speedup', style: 'plain', body: 'S = T1 / Tp. E = S / p.' });
  jest.mocked(useAccount).mockReturnValue(signedIn as never);
  jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 0, limit: 30, left: 30 } });
});

const makeQuiz = () =>
  createQuiz(mockDb, { title: 'Speedup quiz', source: { kind: 'note', id: noteId, title: 'Speedup' }, difficulty: 'medium', questions: QUESTIONS });

describe('making a quiz', () => {
  it('asks for the chosen kinds, count and difficulty, lets questions be removed, and saves the quiz', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId });
    jest.mocked(runAi).mockResolvedValue({ questions: QUESTIONS.slice(0, 3), dropped: 2, usage } as never);
    await render(wrap(<NewQuizScreen />));

    // Multiple choice, true/false and fill in the blank are on at first; add written answers, drop true/false.
    await fireEvent.press(await screen.findByLabelText('Short answer: A sentence or two'));
    await fireEvent.press(screen.getByLabelText('True or false: Is the statement right?'));
    await fireEvent.press(screen.getByText('15'));
    await fireEvent.press(screen.getByText('Hard'));
    await fireEvent.press(screen.getByText('Make quiz'));

    expect(runAi).toHaveBeenCalledWith('quiz', {
      title: 'Speedup',
      body: 'S = T1 / Tp. E = S / p.',
      source: 'note',
      types: ['mcq', 'fill_blank', 'short_answer'],
      count: 15,
      difficulty: 'hard',
      instructions: undefined,
    });
    expect(await screen.findByText(/2 more didn’t pass the checks/)).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Remove question 2'));
    expect(screen.queryByText('Efficiency can be above 1.')).toBeNull();
    await fireEvent.press(screen.getByText('Save and start (2)'));

    const [saved] = await listQuizzes(mockDb);
    expect(saved).toMatchObject({ title: 'Speedup quiz', difficulty: 'hard', source: { kind: 'note', id: noteId }, createdBy: AI_AUTHOR });
    expect(saved.questions.map((q) => [q.id, q.question])).toEqual([
      ['q1', 'What is speedup?'],
      ['q2', 'E = S divided by ____'],
    ]);
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/quiz-play', params: { quizId: saved.id } });
  });

  it("makes one quiz from several selected notes", async () => {
    const other = await createNote(mockDb, null, { title: 'Efficiency', style: 'plain', body: 'E = S / p.' });
    mockRouter.useLocalSearchParams.mockReturnValue({ noteIds: `${noteId},${other}` });
    jest.mocked(runAi).mockResolvedValue({ questions: QUESTIONS.slice(0, 1), dropped: 0, usage } as never);
    await render(wrap(<NewQuizScreen />));
    expect(await screen.findByText('Speedup and 1 more')).toBeTruthy();
    await fireEvent.press(screen.getByText('Make quiz'));
    const input = jest.mocked(runAi).mock.calls[0][1] as { source: string; body: string };
    expect(input.source).toBe('notes');
    expect(input.body).toContain('# Speedup');
    expect(input.body).toContain('# Efficiency');
  });
});

describe('taking a quiz', () => {
  it('marks each answer, shows explanations, saves the attempt and offers to retry the missed ones', async () => {
    const quizId = await makeQuiz();
    mockRouter.useLocalSearchParams.mockReturnValue({ quizId });
    await render(<QuizPlayScreen />);

    // 1. Multiple choice, right.
    await fireEvent.press(await screen.findByLabelText('T1/Tp'));
    await fireEvent.press(screen.getByText('Check'));
    expect(screen.getByText('Correct')).toBeTruthy();
    expect(screen.getByText('By definition.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Next question'));

    // 2. True or false, wrong.
    await fireEvent.press(screen.getByLabelText('True'));
    await fireEvent.press(screen.getByText('Check'));
    expect(screen.getByText('Not quite. The answer is: False')).toBeTruthy();
    await fireEvent.press(screen.getByText('Next question'));

    // 3. Fill in the blank, right whatever the case.
    await fireEvent.changeText(screen.getByLabelText('Your answer'), ' P ');
    await fireEvent.press(screen.getByText('Check'));
    expect(screen.getByText('Correct')).toBeTruthy();
    await fireEvent.press(screen.getByText('Next question'));

    // 4. Written: see the model answer, mark it partly right.
    await fireEvent.press(screen.getByText('Show model answer'));
    expect(screen.getByText("• Amdahl's law")).toBeTruthy();
    await fireEvent.press(screen.getByText('Partly'));
    await fireEvent.press(screen.getByText('See results'));

    expect(await screen.findByText('63%')).toBeTruthy();
    expect(screen.getByText('2.5 of 4 right')).toBeTruthy();
    expect(screen.getByText('To go over (2)')).toBeTruthy();
    const [attempt] = await listAttempts(mockDb, quizId);
    expect(attempt).toMatchObject({ mode: 'all', score: 2.5, total: 4 });
    expect(attempt.responses.map((r) => r.mark)).toEqual(['correct', 'wrong', 'correct', 'partial']);

    await fireEvent.press(screen.getByText('Retry the 2 I missed'));
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/quiz-play', params: { quizId, mode: 'wrong' } });
  });

  it('retries only the questions not yet answered right', async () => {
    const quizId = await makeQuiz();
    const { saveAttempt } = jest.requireActual('@/data/quizzes');
    await saveAttempt(mockDb, {
      quizId,
      mode: 'all',
      responses: [
        { questionId: 'q1', given: 0, mark: 'correct' },
        { questionId: 'q2', given: true, mark: 'wrong' },
        { questionId: 'q3', given: 'p', mark: 'correct' },
        { questionId: 'q4', given: '', mark: 'correct' },
      ],
      score: 3,
      total: 4,
      startedAt: new Date().toISOString(),
    });
    mockRouter.useLocalSearchParams.mockReturnValue({ quizId, mode: 'wrong' });
    await render(<QuizPlayScreen />);
    expect(await screen.findByText('Retry · Question 1 of 1')).toBeTruthy();
    expect(screen.getByText('Efficiency can be above 1.')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('False'));
    await fireEvent.press(screen.getByText('Check'));
    await fireEvent.press(screen.getByText('See results'));
    expect(await screen.findByText('100%')).toBeTruthy();
    expect((await listAttempts(mockDb, quizId))[0]).toMatchObject({ mode: 'wrong', score: 1, total: 1 });
  });
});

describe('quiz overview and list', () => {
  it('shows scores, the questions most often missed, and retries', async () => {
    const quizId = await makeQuiz();
    const { saveAttempt } = jest.requireActual('@/data/quizzes');
    await saveAttempt(mockDb, {
      quizId,
      mode: 'all',
      responses: [
        { questionId: 'q1', given: 1, mark: 'wrong' },
        { questionId: 'q2', given: false, mark: 'correct' },
      ],
      score: 1,
      total: 2,
      startedAt: new Date().toISOString(),
    });
    mockRouter.useLocalSearchParams.mockReturnValue({ id: quizId });
    await render(<QuizScreen />);
    expect(await screen.findByText('Retry 1 not yet right')).toBeTruthy();
    expect(screen.getByText('Missed 1 of 1 time')).toBeTruthy();
    expect(screen.getByText('50%')).toBeTruthy();
    await fireEvent.press(screen.getByText('From Speedup'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: noteId } });
    await fireEvent.press(screen.getByText('Take it again'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/quiz-play', params: { quizId } });
  });

  it('lists quizzes with their scores', async () => {
    await makeQuiz();
    await render(<QuizzesScreen />);
    expect(await screen.findByText('Speedup quiz')).toBeTruthy();
    expect(screen.getByText('4 questions · not taken yet')).toBeTruthy();
    await fireEvent.press(screen.getByText('Make a quiz'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/quiz-new');
    expect(await getQuiz(mockDb, (await listQuizzes(mockDb))[0].id)).not.toBeNull();
  });
});
