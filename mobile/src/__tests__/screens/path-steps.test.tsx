import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ReactNode } from 'react';
import { Linking } from 'react-native';

import ExternalStepScreen from '@/app/paths/[id]/external/[nodeId]';
import PathSettingsScreen from '@/app/paths/[id]/settings';
import TopicScreen from '@/app/paths/[id]/topic/[nodeId]';
import NewQuizScreen from '@/app/quiz-new';
import { listCards } from '@/data/cards';
import { getNote } from '@/data/notes';
import { listNoteTabs } from '@/data/note-tabs';
import { startPath } from '@/data/path-calendar';
import { saveLesson } from '@/data/path-lessons';
import { skipStep } from '@/data/path-skip';
import { addNodes, createPath, getNode, getPath, listExercises, listSessions } from '@/data/paths';
import { listQuizzes } from '@/data/quizzes';
import { confirm } from '@/lib/confirm';
import { isSkipped } from '@/lib/path-skip';
import type { Preferences } from '@/lib/paths';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { fetchAiStatus, runAi } from '@/services/ai-api';
import { mockRouter } from '@/test-utils/mock-router';
import { createTestQueryClient, TestQueryProvider } from '@/test-utils/query';
import { createTestDb } from '@/test-utils/test-db';

// Skipping a topic's steps, and doing one with another AI (copy the prompt, paste the answer back).

let mockDb: SQLiteDatabase;

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true), getStringAsync: jest.fn(async () => '') }));
jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('@/providers/account-context', () => ({ useAccount: jest.fn(), useOptionalAccount: jest.fn(), useSyncVersion: () => 0 }));
jest.mock('@/services/auth-client', () => ({ authFetchOptions: jest.fn() }));
jest.mock('@/services/path-alerts', () => ({ refreshSessionAlerts: jest.fn(() => Promise.resolve('ok')) }));
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(() => Promise.resolve(true)) }));
jest.mock('@/services/ai-api', () => {
  const actual = jest.requireActual('@/services/ai-api');
  const { useQuery } = jest.requireActual('@tanstack/react-query');
  const fetchAiStatus = jest.fn();
  return {
    ...actual,
    fetchAiStatus,
    runAi: jest.fn(),
    useAiStatus: (userId: string | null) => useQuery({ queryKey: actual.aiStatusKey(userId), queryFn: () => fetchAiStatus(), enabled: userId !== null }),
  };
});

const wrap = (children: ReactNode) => <TestQueryProvider client={createTestQueryClient()}>{children}</TestQueryProvider>;
const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false };
const signIn = (as: typeof signedIn | { user: null; isPending: boolean }) => {
  jest.mocked(useAccount).mockReturnValue(as as never);
  jest.mocked(useOptionalAccount).mockReturnValue(as as never);
};

beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  signIn(signedIn);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 0, limit: 30, left: 30 } });
  jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
});

async function startedPath(preferences: Partial<Preferences> = {}) {
  const id = await createPath(mockDb, { title: 'Python', goal: 'Learn Python', preferences: { codeLanguage: 'javascript', ...preferences } });
  await addNodes(mockDb, id, [
    { id: 'a', kind: 'topic', title: 'Variables', estMinutes: 60, objectives: ['Store a value'] },
    { id: 'p', kind: 'project', title: 'Word counter', estMinutes: 60 },
  ]);
  await startPath(mockDb, id);
  return id;
}

const onTopic = (id: string, more: object = {}) => mockRouter.useLocalSearchParams.mockReturnValue({ id, nodeId: 'a', ...more } as never);
const node = async () => (await getNode(mockDb, 'a'))!;

describe('skipping steps of a topic', () => {
  it('skips one after another, saying what each costs, and undoes a skip', async () => {
    const id = await startedPath();
    onTopic(id);
    await render(wrap(<TopicScreen />));

    await fireEvent.press(await screen.findByLabelText('Skip Learn it, −5 XP'));
    expect(await screen.findByText('Skipped · −5 XP. Do it after all and the XP comes back')).toBeTruthy();
    expect(screen.getByText(/0 of 4 done, 1 skipped/)).toBeTruthy();

    // The next step comes up, with its own skip.
    await fireEvent.press(await screen.findByLabelText('Skip Practise, −10 XP'));
    await fireEvent.press(await screen.findByLabelText('Skip Pass the quiz, −10 XP'));
    expect(await screen.findByText('Skipped with the quiz')).toBeTruthy();
    expect(screen.getByText(/0 of 4 done, 4 skipped/)).toBeTruthy();
    expect(screen.queryByText('Up next')).toBeNull();
    expect((await listSessions(mockDb, id)).filter((s) => s.nodeId === 'a')).toEqual([]);

    await fireEvent.press(screen.getByLabelText('More for Pass the quiz'));
    await fireEvent.press(await screen.findByText('Undo the skip'));
    expect(await screen.findByLabelText('Skip Pass the quiz, −10 XP')).toBeTruthy();
    expect(isSkipped(await node(), 'quiz')).toBe(false);
    expect(isSkipped(await node(), 'learn')).toBe(true);
  });

  it('skips a step that isn’t next from its menu, and ends the session that was for it', async () => {
    const id = await startedPath();
    const quiz = (await listSessions(mockDb, id)).find((s) => s.nodeId === 'a' && s.kind === 'quiz')!;
    onTopic(id, { sessionId: quiz.id });
    await render(wrap(<TopicScreen />));
    expect(await screen.findByText(/^Quiz session/)).toBeTruthy();

    await fireEvent.press(await screen.findByLabelText('Skip Pass the quiz, −10 XP'));
    await waitFor(() => expect(screen.queryByText(/^Quiz session/)).toBeNull());
    expect((await listSessions(mockDb, id)).find((s) => s.id === quiz.id)).toBeUndefined();

    await fireEvent.press(await screen.findByLabelText('More for Practise'));
    await fireEvent.press(await screen.findByText('Skip this step (−10 XP)'));
    await waitFor(async () => expect(isSkipped(await node(), 'practise')).toBe(true));
  });

  it('offers no skip when the path was made without it', async () => {
    const id = await startedPath({ allowSkip: false });
    onTopic(id);
    await render(wrap(<TopicScreen />));
    expect(await screen.findByText('Make the lesson')).toBeTruthy();
    expect(screen.queryByLabelText(/^Skip Learn it/)).toBeNull();
    await fireEvent.press(screen.getByLabelText('More for Practise'));
    expect(await screen.findAllByText('Copy prompt for another AI')).toHaveLength(2);
    expect(screen.queryByText(/^Skip this step/)).toBeNull();
  });

  it('turns skipping off in the path’s settings', async () => {
    const id = await startedPath();
    onTopic(id);
    await render(wrap(<PathSettingsScreen />));
    await fireEvent(await screen.findByLabelText('Allow skipping steps'), 'valueChange', false);
    await fireEvent.press(screen.getByText('Save changes'));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect((await getPath(mockDb, id))!.preferences.allowSkip).toBe(false);
  });

  it('forgets the skip once the step is done', async () => {
    const id = await startedPath();
    await skipStep(mockDb, 'a', 'learn');
    await saveLesson(mockDb, 'a', { body: 'A variable is a name.', keyPoints: [] });
    onTopic(id);
    await render(wrap(<TopicScreen />));
    expect(await screen.findByText('Lesson ready in your notes')).toBeTruthy();
    await waitFor(async () => expect((await node()).details.skipped).toBeUndefined());
  });
});

describe('a quiz for a topic whose lesson was skipped', () => {
  it('is made from what the topic is about', async () => {
    await startedPath();
    mockRouter.useLocalSearchParams.mockReturnValue({ pathNodeId: 'a' } as never);
    jest.mocked(runAi).mockResolvedValue({ questions: [{ id: 'q1', type: 'true_false', question: 'A variable holds a value.', answer: true, explanation: '' }], dropped: 0 } as never);
    await render(wrap(<NewQuizScreen />));
    expect(await screen.findByText('Learning path topic · from its goals, as it has no lesson yet')).toBeTruthy();
    await fireEvent.press(await screen.findByText('Make quiz'));
    expect(await screen.findByText('A variable holds a value.')).toBeTruthy();
    expect(jest.mocked(runAi).mock.calls[0]).toMatchObject(['quiz', { title: 'Variables', body: expect.stringContaining('- Store a value') }]);
  });
});

describe('doing a step with another AI', () => {
  const open = async (step: string, id: string) => {
    onTopic(id, { step });
    await render(wrap(<ExternalStepScreen />));
  };
  const paste = async (text: string) => {
    jest.mocked(Clipboard.getStringAsync).mockResolvedValue(text);
    await fireEvent.press(await screen.findByText('Paste the answer'));
  };

  it('opens from each step of the topic', async () => {
    const id = await startedPath();
    onTopic(id);
    await render(wrap(<TopicScreen />));
    await fireEvent.press(await screen.findByText('Copy prompt for another AI'));
    expect(mockRouter.router.push).toHaveBeenLastCalledWith({ pathname: '/paths/[id]/external/[nodeId]', params: { id, nodeId: 'a', step: 'learn' } });
    await fireEvent.press(screen.getByLabelText('More for Pass the quiz'));
    await fireEvent.press((await screen.findAllByText('Copy prompt for another AI'))[1]);
    expect(mockRouter.router.push).toHaveBeenLastCalledWith({ pathname: '/paths/[id]/external/[nodeId]', params: { id, nodeId: 'a', step: 'quiz' } });
  });

  it('copies the prompt, opens the AI app, and saves the lesson it wrote, signed out and without credits', async () => {
    signIn({ user: null, isPending: false });
    const id = await startedPath();
    await open('learn', id);
    await fireEvent.press(await screen.findByText('Copy prompt'));
    const prompt = jest.mocked(Clipboard.setStringAsync).mock.calls[0][0];
    expect(prompt).toContain('Topic: Variables');
    expect(prompt).toContain('- Store a value');

    await fireEvent.press(screen.getByLabelText('Open Gemini'));
    await waitFor(() => expect(Linking.openURL).toHaveBeenCalledWith('https://gemini.google.com/app'));
    expect(jest.mocked(Clipboard.setStringAsync)).toHaveBeenCalledTimes(2);

    await paste(prompt);
    expect(await screen.findByText(/That’s the prompt, not the answer/)).toBeTruthy();

    await paste(`# Variables\n\n## In simple words\n${'A variable is a name for a value. '.repeat(10)}\n\n## Key points\n- Names hold values`);
    await fireEvent.press(await screen.findByText('Save the lesson'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    const note = (await getNote(mockDb, (await node()).noteId!))!;
    expect(note).toMatchObject({ title: 'Variables', createdBy: 'Gemini' });
    expect(note.body.startsWith('## In simple words')).toBe(true);
    expect((await listNoteTabs(mockDb, note.id)).map((t) => t.body)).toEqual(['- Names hold values']);
    expect(confirm).not.toHaveBeenCalled();
    expect(runAi).not.toHaveBeenCalled();
  });

  it('asks before writing over a lesson that is there', async () => {
    const id = await startedPath();
    await saveLesson(mockDb, 'a', { body: 'My own words.', keyPoints: [] });
    await open('learn', id);
    await paste(`## In simple words\n${'A variable is a name for a value. '.repeat(10)}`);
    jest.mocked(confirm).mockResolvedValueOnce(false);
    await fireEvent.press(await screen.findByText('Save the lesson'));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect((await getNote(mockDb, (await node()).noteId!))!.body).toBe('My own words.');
  });

  it('saves the exercises that are right, to be checked by running them in Practice', async () => {
    const id = await startedPath();
    await open('practise', id);
    await paste('```json\n' + JSON.stringify({ exercises: [
      { kind: 'mcq', title: 'Pick a name', prompt: 'Which is a name?', options: ['1a', 'a1', '-a', 'a b'], answer: 1 },
      { kind: 'mcq', title: 'Broken', prompt: 'Which?', options: ['a', 'b'], answer: 0 },
      { kind: 'coding', title: 'Double it', prompt: 'Write double(n).', language: 'javascript', entry: 'double', starterCode: '', solution: 'function double(n) { return n * 2 }',
        tests: [{ input: 'double(1)', expected: '2' }, { input: 'double(2)', expected: '4' }, { input: 'double(3)', expected: '6' }] },
    ] }) + '\n```');
    expect(await screen.findByText(/1 more didn’t pass the checks and was left out/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Remove Pick a name'));
    await fireEvent.press(await screen.findByText('Save and practise (1)'));
    await waitFor(() => expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/paths/[id]/practice/[nodeId]', params: { id, nodeId: 'a' } }));
    const [saved, ...rest] = await listExercises(mockDb, { nodeId: 'a' });
    expect(rest).toEqual([]);
    expect(saved).toMatchObject({ title: 'Double it', kind: 'coding' });
    // Not run yet: Practice does that before it shows the exercise.
    expect(saved.spec.verified).toBeUndefined();
  });

  it('saves a quiz that counts for the topic, and starts it', async () => {
    const id = await startedPath();
    await open('quiz', id);
    await paste(JSON.stringify({ questions: [
      { type: 'true_false', question: 'A variable holds a value.', answer: true, explanation: 'Yes.' },
      { type: 'true_false', question: 'Names can start with a digit.', answer: false, explanation: 'No.' },
    ] }));
    await fireEvent.press(await screen.findByLabelText('Remove question 1'));
    await fireEvent.press(await screen.findByText('Save and start (1)'));
    await waitFor(() => expect(mockRouter.router.replace).toHaveBeenCalled());
    const [quiz] = await listQuizzes(mockDb);
    expect(quiz).toMatchObject({ title: 'Variables quiz', source: { kind: 'path_topic', pathId: id, nodeId: 'a' }, createdBy: 'another AI' });
    expect(quiz.questions).toMatchObject([{ id: 'q1', question: 'Names can start with a digit.' }]);
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/quiz-play', params: { quizId: quiz.id } });
  });

  it('makes flashcards from the lesson to revise with, in the path’s deck', async () => {
    const id = await startedPath();
    const noteId = await saveLesson(mockDb, 'a', { body: 'A variable is a name for a value.', keyPoints: [] });
    await open('revise', id);
    await fireEvent.press(await screen.findByText('Copy prompt'));
    expect(jest.mocked(Clipboard.setStringAsync).mock.calls[0][0]).toContain('A variable is a name for a value.');
    await paste('{"cards":[{"front":"What is a variable?","back":"A name for a value"}]}');
    await fireEvent.press(await screen.findByText('Add 1 card'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    const cards = await listCards(mockDb, (await getPath(mockDb, id))!.deckId!);
    expect(cards).toMatchObject([{ front: 'What is a variable?', back: 'A name for a value', noteId }]);
  });

  it('says what to do when there is nothing to paste or the answer can’t be read', async () => {
    const id = await startedPath();
    await open('quiz', id);
    await paste('');
    expect(await screen.findByText(/^Nothing to paste/)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('The AI’s answer'), 'Sure! Here is your quiz.');
    await fireEvent.press(await screen.findByText('Check the answer'));
    expect(await screen.findByText(/^This couldn’t be read/)).toBeTruthy();
  });
});
