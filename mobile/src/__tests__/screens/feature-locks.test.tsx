import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';

import MemoriesScreen from '@/app/memories';
import NoteTabScreen from '@/app/note-tab';
import NewPathScreen from '@/app/paths/new';
import { createNoteTab, getNoteTab, listNoteTabs } from '@/data/note-tabs';
import { createNote } from '@/data/notes';
import type { QuizQuestion } from '@/lib/quiz';
import { formatTabQuiz, parseTabQuiz } from '@/lib/tab-quiz';
import { setKnownFeatures } from '@/services/feature-locks';
import type { Plan } from '@/services/plans-api';
import { mockRouter } from '@/test-utils/mock-router';
import { createTestDb } from '@/test-utils/test-db';

// The screens that lock a plan feature (lib/features.ts): a new learning path, and putting a quiz
// in Memories. Below a plan with them, what the student already has keeps working.

let mockDb: SQLiteDatabase;

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(() => Promise.resolve(true)) }));
jest.mock('@/services/auth-client', () => ({ authFetchOptions: jest.fn() }));
jest.mock('@/providers/account-context', () => ({ useAccount: jest.fn(), useOptionalAccount: jest.fn(), useSyncVersion: () => 0 }));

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
const PLANS = [
  plan('free', 'Free', []),
  plan('starter', 'Starter', []),
  plan('plus', 'Plus', ['learning_paths', 'memories']),
  plan('pro_max', 'Pro Max', ['learning_paths', 'memories', 'advanced_ai']),
];
const onStarter = () => setKnownFeatures({ features: [], plans: PLANS });
const onPlus = () => setKnownFeatures({ features: ['learning_paths', 'memories'], plans: PLANS });

const QUESTIONS: QuizQuestion[] = [
  { id: 'a', type: 'fill_blank', question: 'The heart pumps ____ around the body.', answer: 'blood', accept: [], explanation: '' },
];

let noteId: string;
const addQuiz = async (inMemories: boolean) =>
  (await createNoteTab(mockDb, noteId, { kind: 'quiz', title: 'Quiz', body: formatTabQuiz({ questions: QUESTIONS, inQuizzes: true, inMemories }) }))!;
const memoriesSwitch = () => screen.getByLabelText('Show in Memories');

beforeEach(async () => {
  mockDb = await createTestDb();
  noteId = await createNote(mockDb, null, { title: 'The heart', style: 'plain', body: 'The heart pumps blood around the body.' });
  jest.clearAllMocks();
});
// Screens still showing hear of the change: inside act().
afterEach(async () => {
  await act(async () => setKnownFeatures(null));
});

describe('a quiz tab and Memories', () => {
  async function writeNewQuiz() {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId, kind: 'quiz' });
    await render(<NoteTabScreen />);
    await fireEvent.changeText(screen.getByLabelText('Sentence 1'), 'The heart pumps blood.');
    await fireEvent.changeText(screen.getByLabelText('Answer 1'), 'blood');
  }

  it('keeps a new quiz out of Memories below Plus, and says what it needs', async () => {
    onStarter();
    await writeNewQuiz();
    expect(memoriesSwitch().props.value).toBe(false);
    expect(memoriesSwitch().props.disabled).toBe(true);
    expect(screen.getByText('Needs Plus or higher. Questions already in Memories stay there.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('link', { name: 'See plans' }));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/plans');

    await fireEvent.press(screen.getByText('Add tab'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    const [saved] = await listNoteTabs(mockDb, noteId);
    expect(parseTabQuiz(saved.body)).toMatchObject({ inQuizzes: true, inMemories: false });
  });

  it.each([
    ['on Plus', onPlus],
    ['when the plan is not known', () => setKnownFeatures(null)],
  ])('puts a new quiz in Memories %s', async (_when, set) => {
    set();
    await writeNewQuiz();
    expect(memoriesSwitch().props.value).toBe(true);
    expect(memoriesSwitch().props.disabled).toBe(false);
    expect(screen.queryByText('See plans')).toBeNull();
  });

  async function openSavedQuiz(inMemories: boolean) {
    // Saved while the plan had Memories; now it doesn't.
    const tabId = await addQuiz(inMemories);
    onStarter();
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId, tabId });
    await render(<NoteTabScreen />);
    // Loaded: an existing tab is saved with Save, a new one added with Add tab.
    await screen.findByText('Save');
    return tabId;
  }
  const saveAndRead = async (tabId: string) => {
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    return parseTabQuiz((await getNoteTab(mockDb, tabId))!.body).inMemories;
  };

  it('leaves a quiz already in Memories there below Plus', async () => {
    const tabId = await openSavedQuiz(true);
    expect(memoriesSwitch().props.value).toBe(true);
    expect(memoriesSwitch().props.disabled).toBe(false);
    expect(await saveAndRead(tabId)).toBe(true);
  });

  it('lets a quiz in Memories be taken out below Plus', async () => {
    const tabId = await openSavedQuiz(true);
    await fireEvent(memoriesSwitch(), 'valueChange', false);
    expect(await saveAndRead(tabId)).toBe(false);
  });

  it("doesn't let a quiz out of Memories go in below Plus", async () => {
    const tabId = await openSavedQuiz(false);
    expect(memoriesSwitch().props.value).toBe(false);
    expect(memoriesSwitch().props.disabled).toBe(true);
    expect(await saveAndRead(tabId)).toBe(false);
  });
});

describe('a new learning path', () => {
  it('says what it needs below Plus, and that the paths there keep working', async () => {
    onStarter();
    mockRouter.useLocalSearchParams.mockReturnValue({});
    await render(<NewPathScreen />);
    expect(screen.getByText('New learning paths need Plus or higher')).toBeOnTheScreen();
    expect(screen.getByText(/The learning paths you already have keep working/)).toBeOnTheScreen();
    // Neither StudyMe AI nor ChatGPT or Claude: both make a new path.
    expect(screen.queryByRole('tab')).toBeNull();
    await fireEvent.press(screen.getByText('See plans'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/plans');
  });
});

describe('the Memories screen', () => {
  it('says what Memories needs when there is nothing in it below Plus', async () => {
    onStarter();
    await render(<MemoriesScreen />);
    expect(await screen.findByText('Memories needs Plus or higher')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('See plans'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/plans');
  });

  it('keeps the questions already in it coming back below Plus', async () => {
    await addQuiz(true);
    onStarter();
    await render(<MemoriesScreen />);
    expect(await screen.findByText('These questions keep coming back. Putting new ones in Memories needs Plus or higher.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Start'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/memories-review');
  });

  it('says nothing about plans on Plus', async () => {
    onPlus();
    await addQuiz(true);
    await render(<MemoriesScreen />);
    expect(await screen.findByText('Start')).toBeOnTheScreen();
    expect(screen.queryByTestId('memories-locked')).toBeNull();
  });
});
