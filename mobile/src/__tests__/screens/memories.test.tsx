import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';

import MemoriesScreen from '@/app/memories';
import MemoriesReviewScreen from '@/app/memories-review';
import QuizPlayScreen from '@/app/quiz-play';
import QuizScreen from '@/app/quiz/[id]';
import QuizzesScreen from '@/app/quizzes';
import { listMemoryReviews, loadMemories, saveMemoryReview } from '@/data/memories';
import { createNoteTab, deleteNoteTab, getNoteTab, updateNoteTab } from '@/data/note-tabs';
import { createNote } from '@/data/notes';
import { getQuiz, listAllAttempts, listAttempts, listQuizzes, loadQuizData } from '@/data/quizzes';
import { memoryKey } from '@/lib/memories';
import { tabQuizId, type QuizQuestion } from '@/lib/quiz';
import { formatTabQuiz, parseTabQuiz } from '@/lib/tab-quiz';
import { mockRouter } from '@/test-utils/mock-router';
import { createTestDb } from '@/test-utils/test-db';

let mockDb: SQLiteDatabase;

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(() => Promise.resolve(true)) }));
// The same order every time, so the right option is where the test looks for it.
jest.mock('@/lib/tab-quiz', () => ({ ...jest.requireActual('@/lib/tab-quiz'), shuffleChoices: (q: unknown) => q }));

const QUESTIONS: QuizQuestion[] = [
  { id: 'a', type: 'fill_blank', question: 'The heart pumps ____ around the body.', answer: 'blood', accept: [], explanation: 'It carries oxygen.' },
  { id: 'b', type: 'mcq', question: 'How many chambers has the heart?', options: ['Two', 'Four'], answer: 1, explanation: '' },
];

let noteId: string;
let tabId: string;
const addQuizTab = async (show: { inQuizzes: boolean; inMemories: boolean }, questions = QUESTIONS) =>
  (await createNoteTab(mockDb, noteId, { kind: 'quiz', title: 'Quiz', body: formatTabQuiz({ questions, ...show }) }))!;

beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  noteId = await createNote(mockDb, null, { title: 'The heart', style: 'plain', body: 'The heart pumps blood around the body.' });
  tabId = await addQuizTab({ inQuizzes: true, inMemories: true });
});

describe('a Quiz tab in Quizzes', () => {
  it('is a quiz while Quizzes is on, made from the tab as it is now', async () => {
    const [quiz] = await listQuizzes(mockDb);
    expect(quiz).toMatchObject({
      id: tabQuizId(tabId),
      title: 'The heart quiz',
      source: { kind: 'tab', noteId, tabId, title: 'The heart' },
      attempts: 0,
    });
    expect(quiz.questions.map((q) => q.id)).toEqual(['a', 'b']);

    const tab = (await getNoteTab(mockDb, tabId))!;
    await updateNoteTab(mockDb, tabId, { title: 'Exam check', body: formatTabQuiz({ ...parseTabQuiz(tab.body), inQuizzes: false }) });
    expect(await listQuizzes(mockDb)).toEqual([]);
    // Still opens from the tab itself.
    expect((await getQuiz(mockDb, tabQuizId(tabId)))?.title).toBe('The heart · Exam check');
  });

  it('is not one without questions, and its scores go when the tab does', async () => {
    await addQuizTab({ inQuizzes: true, inMemories: true }, []);
    expect(await listQuizzes(mockDb)).toHaveLength(1);
    const { saveAttempt } = jest.requireActual('@/data/quizzes');
    await saveAttempt(mockDb, { quizId: tabQuizId(tabId), mode: 'all', responses: [], score: 1, total: 2, startedAt: new Date().toISOString() });
    expect((await loadQuizData(mockDb)).attempts).toHaveLength(1);
    await deleteNoteTab(mockDb, tabId);
    expect(await listAllAttempts(mockDb)).toEqual([]);
    expect(await getQuiz(mockDb, tabQuizId(tabId))).toBeNull();
  });

  it('is listed, played with scores kept, and taken out of Quizzes without losing the questions', async () => {
    await render(<QuizzesScreen />);
    expect(await screen.findByText('The heart quiz')).toBeOnTheScreen();
    expect(screen.getByText('2 questions · from a Quiz tab · not taken yet')).toBeOnTheScreen();

    mockRouter.useLocalSearchParams.mockReturnValue({ quizId: tabQuizId(tabId) });
    await render(<QuizPlayScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Your answer'), 'Blood');
    await fireEvent.press(screen.getByText('Check'));
    expect(screen.getByText('Correct')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Next question'));
    await fireEvent.press(screen.getByLabelText('Two'));
    await fireEvent.press(screen.getByText('Check'));
    expect(screen.getByText('Not quite. The answer is: Four')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('See results'));
    expect(await screen.findByText('50%')).toBeOnTheScreen();
    expect((await listAttempts(mockDb, tabQuizId(tabId)))[0]).toMatchObject({ score: 1, total: 2 });

    mockRouter.useLocalSearchParams.mockReturnValue({ id: tabQuizId(tabId) });
    await render(<QuizScreen />);
    expect(await screen.findByText(/Your own questions/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('From The heart'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: noteId, tab: tabId } });
    await fireEvent.press(screen.getByText('Edit the questions'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note-tab', params: { noteId, tabId } });
    await fireEvent.press(screen.getByText('Take out of Quizzes'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    const tab = parseTabQuiz((await getNoteTab(mockDb, tabId))!.body);
    expect(tab).toMatchObject({ inQuizzes: false, inMemories: true });
    expect(tab.questions).toHaveLength(2);
    expect(await listAttempts(mockDb, tabQuizId(tabId))).toHaveLength(1);
  });
});

describe('Memories', () => {
  it('asks how to add questions when there are none', async () => {
    await updateNoteTab(mockDb, tabId, { body: formatTabQuiz({ questions: QUESTIONS, inQuizzes: true, inMemories: false }) });
    await render(<MemoriesScreen />);
    expect(await screen.findByText('Nothing in Memories yet')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Go to my notes'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/notes');
  });

  it('shows what is to answer today and where it comes from', async () => {
    await render(<MemoriesScreen />);
    expect(await screen.findByText('questions to answer today')).toBeOnTheScreen();
    expect(screen.getByText('2 new')).toBeOnTheScreen();
    expect(screen.getByText('Quiz · 2 questions · 2 today')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('The heart'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: noteId, tab: tabId } });
    await fireEvent.press(screen.getByText('Start'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/memories-review');
  });

  it('saves each answer, asks a missed one again at the end, and schedules them', async () => {
    await render(<MemoriesReviewScreen />);
    expect(await screen.findByText('The heart · Quiz')).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByLabelText('Your answer'), 'blood');
    await fireEvent.press(screen.getByText('Check'));
    expect(screen.getByText('It comes back in a few days.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Next'));

    await fireEvent.press(screen.getByLabelText('Two'));
    await fireEvent.press(screen.getByText('Check'));
    expect(screen.getByText('It comes back tomorrow, and once more before you finish.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Next'));

    // Once more, for practice: not saved again.
    expect(screen.getByText('Once more · 3 of 3')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Four'));
    await fireEvent.press(screen.getByText('Check'));
    await fireEvent.press(screen.getByText('Finish'));

    expect(await screen.findByText('1 of 2 right')).toBeOnTheScreen();
    expect(await screen.findByText('Next: 1 question tomorrow')).toBeOnTheScreen();
    const reviews = await listMemoryReviews(mockDb);
    expect(reviews.map((r) => [r.key, r.rating])).toEqual([
      [memoryKey(tabId, 'a'), 'ok'],
      [memoryKey(tabId, 'b'), 'hard'],
    ]);
    const { plan } = await loadMemories(mockDb);
    expect(plan).toMatchObject({ due: [], fresh: [], learning: 2, next: { count: 1 } });
  });

  it('has nothing to ask once today is done', async () => {
    for (const q of QUESTIONS) await saveMemoryReview(mockDb, { key: memoryKey(tabId, q.id), noteId, rating: 'ok' });
    await render(<MemoriesScreen />);
    expect(await screen.findByText('All done for today')).toBeOnTheScreen();
    expect(screen.getByText(/Next: 2 questions in 3 days/)).toBeOnTheScreen();
  });
});
