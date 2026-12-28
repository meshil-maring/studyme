import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ReactNode } from 'react';
import { Linking } from 'react-native';

import AssistantChatScreen from '@/app/assistant/[id]';
import ExerciseScreen from '@/app/paths/[id]/exercise/[exerciseId]';
import PathScreen from '@/app/paths/[id]';
import PathProgressScreen from '@/app/paths/[id]/progress';
import ScheduleScreen from '@/app/paths/[id]/schedule';
import PathSettingsScreen from '@/app/paths/[id]/settings';
import TopicScreen from '@/app/paths/[id]/topic/[nodeId]';
import PathsScreen from '@/app/paths';
import NewPathScreen from '@/app/paths/new';
import { createNote, getNote } from '@/data/notes';
import { saveLesson } from '@/data/path-lessons';
import { startPath } from '@/data/path-calendar';
import { addExercises, addNodes, createPath, getNode, getPath, listExerciseAttempts, listNodes, listPaths, listSessions, setNodeState } from '@/data/paths';
import type { PathPlan } from '@/lib/path-plan';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { fetchAiStatus, runAi } from '@/services/ai-api';
import { startWaiting } from '@/services/ai-waiting';
import { mockRouter } from '@/test-utils/mock-router';
import { createTestQueryClient, TestQueryProvider } from '@/test-utils/query';
import { createTestDb } from '@/test-utils/test-db';

let mockDb: SQLiteDatabase;

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('@/providers/account-context', () => ({ useAccount: jest.fn(), useOptionalAccount: jest.fn(), useSyncVersion: () => 0 }));
jest.mock('@/services/auth-client', () => ({ authFetchOptions: jest.fn() }));
jest.mock('@/services/path-alerts', () => ({ refreshSessionAlerts: jest.fn(() => Promise.resolve('ok')) }));
jest.mock('@/services/connections-api', () => ({
  useConnections: jest.fn(() => ({ data: { connections: [{ clientId: 'c1', name: 'ChatGPT' }] } })),
}));
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(() => Promise.resolve(true)) }));
// The code sandbox, run in-process (real JavaScript, no web view).
jest.mock('@/components/paths/code-sandbox', () => {
  const runner = jest.requireActual('@/test-utils/js-runner').inProcessRunner();
  return { CodeSandboxProvider: ({ children }: { children: ReactNode }) => children, useCodeRunner: () => runner };
});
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

const usage = { used: 1, limit: 30, left: 29 };
const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false };
const wrap = (children: ReactNode) => <TestQueryProvider client={createTestQueryClient()}>{children}</TestQueryProvider>;

const PLAN: PathPlan = {
  title: 'Python for data',
  summary: 'Analyse data with Python.',
  language: 'python',
  stages: [
    {
      title: 'Basics',
      description: '',
      milestone: 'Write a script that counts words',
      modules: [
        {
          title: 'Syntax',
          description: '',
          topics: [
            { key: 't1', kind: 'topic', title: 'Variables', description: '', objectives: ['Store values'], prerequisites: [], minutes: 60, difficulty: 'easy', material: [], activities: [] },
            { key: 't2', kind: 'topic', title: 'Loops', description: '', objectives: [], prerequisites: ['t1'], minutes: 60, difficulty: 'easy', material: [], activities: [] },
            { key: 't3', kind: 'project', title: 'Word counter', description: '', objectives: [], prerequisites: ['t1', 't2'], minutes: 90, difficulty: 'medium', material: [], activities: [] },
          ],
        },
      ],
    },
  ],
  fixes: { droppedTopics: 0, droppedPrereqs: 0, reordered: 0 },
};

beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  jest.mocked(useAccount).mockReturnValue(signedIn as never);
  jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 0, limit: 30, left: 30 } });
  mockRouter.useLocalSearchParams.mockReturnValue({});
});

/** A started path with two topics and a project. */
async function startedPath() {
  const id = await createPath(mockDb, { title: 'Python', goal: 'Learn Python', preferences: { codeLanguage: 'javascript' } });
  await addNodes(mockDb, id, [
    { id: 's', kind: 'stage', title: 'Basics' },
    { id: 'm', parentId: 's', kind: 'module', title: 'Syntax' },
    { id: 'a', parentId: 'm', kind: 'topic', title: 'Variables', position: 0, estMinutes: 60 },
    { id: 'b', parentId: 'm', kind: 'topic', title: 'Loops', position: 1, prereqIds: ['a'], estMinutes: 60 },
    { id: 'ms', parentId: 's', kind: 'milestone', title: 'Write a script', position: 2 },
  ]);
  await startPath(mockDb, id);
  return id;
}

describe('learning paths list', () => {
  it('invites the student to plan a first path', async () => {
    await render(wrap(<PathsScreen />));
    await fireEvent.press(await screen.findByText('Plan a learning path'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/paths/new');
    await fireEvent.press(screen.getByText('Use ChatGPT or Claude'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/paths/new', params: { via: 'external' } });
  });

  it('shows each path with completion and mastery apart', async () => {
    await startedPath();
    await setNodeState(mockDb, 'a', 'completed');
    await render(wrap(<PathsScreen />));
    await fireEvent.press(await screen.findByLabelText('Paths'));
    expect(await screen.findByText('Python')).toBeTruthy();
    expect(screen.getByText('Completed')).toBeTruthy();
    expect(screen.getByText('Mastered')).toBeTruthy();
    expect(screen.getByText('1 of 2 · 50%')).toBeTruthy();
    expect(screen.getByText('Next: Loops')).toBeTruthy();
    expect(screen.getByText('Continue learning')).toBeTruthy();
  });
});

describe('typing study times', () => {
  it('takes a typed time, refuses one that does not fit, and keeps the last good one', async () => {
    await render(wrap(<NewPathScreen />));
    await fireEvent.changeText(await screen.findByLabelText('What do you want to learn?'), 'Learn Python');
    await fireEvent.press(screen.getByText('Next'));

    const starts = screen.getByLabelText('Starts time');
    await fireEvent(starts, 'focus');
    await fireEvent.changeText(starts, '5:30 pm');
    await fireEvent(starts, 'blur');
    expect(await screen.findByText(/^5:30 pm – 7:00 pm/)).toBeTruthy();

    // Ending before it starts doesn't fit.
    const ends = screen.getByLabelText('Ends time');
    await fireEvent(ends, 'focus');
    await fireEvent.changeText(ends, '17:00');
    await fireEvent(ends, 'blur');
    expect(await screen.findByText('Between 5:45 pm and 12:00 am.')).toBeTruthy();
    expect(screen.getByText(/^5:30 pm – 7:00 pm/)).toBeTruthy();

    await fireEvent(ends, 'focus');
    await fireEvent.changeText(ends, 'soon');
    await fireEvent(ends, 'blur');
    expect(await screen.findByText('Type a time like 17:30 or 5:30 pm.')).toBeTruthy();

    // And the buttons still step by 15 minutes.
    await fireEvent.press(screen.getByLabelText('Later: Ends'));
    expect(await screen.findByText(/^5:30 pm – 7:15 pm/)).toBeTruthy();
    expect(screen.queryByText('Type a time like 17:30 or 5:30 pm.')).toBeNull();

    // Midnight as an end is the end of the day.
    await fireEvent(ends, 'focus');
    await fireEvent.changeText(ends, '12:00 am');
    await fireEvent(ends, 'blur');
    expect(await screen.findByText(/^5:30 pm – 12:00 am/)).toBeTruthy();
  });
});

describe('planning a path', () => {
  it('asks for the goal and time, previews the roadmap, lets topics go, and starts the path on the calendar', async () => {
    jest.mocked(runAi).mockResolvedValue({ plan: PLAN, totals: { topics: 2, minutes: 210 }, usage } as never);
    await render(wrap(<NewPathScreen />));

    // Where they are, and why Next can't be pressed yet.
    expect(await screen.findByText('Step 1 of 4 · Your goal')).toBeTruthy();
    expect(screen.getByText('Describe your goal in a few words to continue.')).toBeTruthy();
    await fireEvent.changeText(await screen.findByLabelText('What do you want to learn?'), 'Learn Python for data analysis');
    expect(screen.queryByText('Describe your goal in a few words to continue.')).toBeNull();
    await fireEvent.press(screen.getByText('Know the basics'));
    await fireEvent.press(screen.getByText('Next'));
    await fireEvent.press(screen.getByLabelText('Sat'));
    // A second study time each day: 18:00-19:00, then 20:00-21:00.
    await fireEvent.press(screen.getByText('Add another time'));
    expect(screen.getByText('6 days × 2 h = 12 h a week')).toBeTruthy();
    await fireEvent.press(screen.getByText('2 months · ~96 h'));
    await fireEvent.press(screen.getByText('Next'));
    // The last step offers learning styles and practice to tap, and more details if wanted.
    expect(screen.getByText('Step 3 of 4 · How you learn')).toBeTruthy();
    await fireEvent.press(screen.getByText('Examples first'));
    await fireEvent.press(screen.getByText('Lots of practice'));
    // Skipping a topic's steps is allowed unless it is turned off here.
    expect(screen.getByText('On · skip a lesson, practice or quiz you don’t need, at a cost of 5 to 10 XP')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Allow skipping steps'));
    expect(screen.getByText('Off · every step of a topic is there to be done')).toBeTruthy();
    await fireEvent.press(screen.getByText('Add more details (optional)'));
    await fireEvent.changeText(screen.getByLabelText('Anything else?'), 'Analogies help');
    await fireEvent.press(screen.getByText('Hands-on'));
    await fireEvent.press(screen.getByText('Plan my roadmap'));

    expect(await screen.findByText('Python for data')).toBeTruthy();
    const [action, request] = jest.mocked(runAi).mock.calls[0];
    expect(action).toBe('path_plan');
    expect(request).toMatchObject({ goal: 'Learn Python for data analysis', level: 'intermediate', weeks: 8, minutesPerWeek: 12 * 60, style: 'Examples first; Lots of practice; Analogies help' });
    expect(screen.getByText('Write a script that counts words')).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Remove Loops'));
    expect(screen.queryByText('Loops')).toBeNull();
    await fireEvent.press(screen.getByText('Start this path'));

    await waitFor(() => expect(mockRouter.router.replace).toHaveBeenCalled());
    const [path] = await listPaths(mockDb);
    expect(path).toMatchObject({ title: 'Python for data', status: 'active', level: 'intermediate', preferences: { codeLanguage: 'python', practiceShare: 0.65, allowSkip: false } });
    expect(path.availability).toMatchObject({ windows: [{ from: 18 * 60, to: 19 * 60 }, { from: 20 * 60, to: 21 * 60 }], minutesPerDay: 120 });
    expect((await listNodes(mockDb, path.id)).map((n) => n.title)).not.toContain('Loops');
    expect((await listSessions(mockDb, path.id)).length).toBeGreaterThan(0);
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/paths/[id]', params: { id: path.id } });
  });
});

describe('planning a path with ChatGPT or Claude', () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const HOW =
    'Build it up from my level, with practice in every topic, a project at the end of each module and a milestone for each stage.\n' +
    'Show me the roadmap first and wait for my OK before you save it. When I say yes, save it, plan my study sessions on my StudyMe calendar, and give me the link to open it.';

  it('opens on StudyMe AI, with the ChatGPT or Claude tab one tap away', async () => {
    await render(wrap(<NewPathScreen />));
    expect(await screen.findByText('Step 1 of 4 · Your goal')).toBeTruthy();
    expect(screen.queryByText('How it works')).toBeNull();
    await fireEvent.press(screen.getByText('ChatGPT or Claude'));
    expect(screen.getByText('How it works')).toBeTruthy();
    expect(screen.queryByText('Step 1 of 4 · Your goal')).toBeNull();
  });

  it('builds a prompt from the goal and time to copy or open in the AI app, even with StudyMe AI off', async () => {
    jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: false, actions: [], usage: { used: 0, limit: 30, left: 30 } });
    mockRouter.useLocalSearchParams.mockReturnValue({ via: 'external' });
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await render(wrap(<NewPathScreen />));

    // Which app is connected, how it goes, and that nothing is saved before the student says yes.
    expect(screen.getByText('Connected: ChatGPT')).toBeTruthy();
    expect(screen.getByText(/Nothing is saved before that/)).toBeTruthy();
    expect(screen.queryByText('AI assistant coming soon')).toBeNull();
    expect(screen.getByText('Copy prompt')).toBeDisabled();
    expect(screen.getByText('Describe your goal in a few words first.')).toBeTruthy();

    // An example fills in the goal, level, target and length; then Saturday and a second study time.
    await fireEvent.press(screen.getByRole('button', { name: 'Use example: Coding interviews' }));
    await fireEvent.press(screen.getByLabelText('Sat'));
    await fireEvent.press(screen.getByText('Add another time'));
    await fireEvent.press(screen.getByText('Add more details (optional)'));
    await fireEvent.press(screen.getByText('Lots of practice'));
    await fireEvent.changeText(screen.getByLabelText('Anything else?'), 'Mostly in Python');

    const prompt =
      'Using StudyMeAI, plan a learning path for me in my StudyMe account.\n' +
      'Goal: Get good at data structures and algorithms for coding interviews.\n' +
      'Level: intermediate now; I want to reach advanced.\n' +
      'Study time: Monday to Saturday, 18:00–19:00 and 20:00–21:00 (2 h a day). Length: about 2 months (56 days).\n' +
      `My time zone is ${zone}. Teach me in English.\n` +
      'How I like to learn: lots of practice.\n' +
      'Also: Mostly in Python.\n' +
      HOW;
    expect(screen.getByLabelText('Your prompt')).toHaveTextContent(prompt);
    expect(screen.queryByText('Describe your goal in a few words first.')).toBeNull();

    await fireEvent.press(screen.getByText('Copy prompt'));
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(prompt);
    expect(await screen.findByText('Copied')).toBeTruthy();
    await fireEvent.press(screen.getByText('Open ChatGPT'));
    expect(open).toHaveBeenCalledWith(`https://chatgpt.com/?q=${encodeURIComponent(prompt)}`);
    await fireEvent.press(screen.getByText('Open Claude'));
    expect(open).toHaveBeenCalledWith(`https://claude.ai/new?q=${encodeURIComponent(prompt)}`);

    // What to ask next once it's saved, ready to copy.
    expect(screen.getByText('After it’s saved')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Copy: How am I doing on my learning path? What should I revise this week?'));
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith('How am I doing on my learning path? What should I revise this week?');
    await fireEvent.press(screen.getByText('More about learning paths with ChatGPT or Claude'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/help/ai-learning-paths');
    // The student's own AI app does the planning.
    expect(runAi).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('asks the AI app to follow a syllabus note, in the language picked', async () => {
    await createNote(mockDb, null, { title: 'Chemistry syllabus', style: 'plain', body: 'Unit 1: atoms. Unit 2: bonding.' });
    mockRouter.useLocalSearchParams.mockReturnValue({ via: 'external' });
    await render(wrap(<NewPathScreen />));

    await fireEvent.changeText(screen.getByLabelText('What do you want to learn?'), 'Prepare for my chemistry exam');
    await fireEvent.press(screen.getByText('Add more details (optional)'));
    await fireEvent.changeText(screen.getByLabelText('Language for lessons'), 'Hindi');
    await fireEvent.press(screen.getByText('Add a note'));
    await fireEvent.press(await screen.findByText('Chemistry syllabus'));

    expect(screen.getByLabelText('Your prompt')).toHaveTextContent(
      'Using StudyMeAI, plan a learning path for me in my StudyMe account.\n' +
        'Goal: Prepare for my chemistry exam.\n' +
        'Level: beginner now; I want to reach intermediate.\n' +
        'Study time: Monday to Friday, 18:00–19:00 (1 h a day). Length: suggest how long it should take.\n' +
        `My time zone is ${zone}. Teach me in Hindi.\n` +
        'Read my StudyMe note "Chemistry syllabus" first, and follow it where it fits.\n' +
        HOW,
    );
    // Taken off again, it's left out.
    await fireEvent.press(screen.getByLabelText('Remove Chemistry syllabus'));
    expect(screen.getByLabelText('Your prompt')).not.toHaveTextContent(/Chemistry syllabus/);
  });
});

describe('the roadmap', () => {
  it('shows stages, topics and the milestone, and turns a suggestion into a step', async () => {
    const id = await startedPath();
    await setNodeState(mockDb, 'a', 'completed');
    mockRouter.useLocalSearchParams.mockReturnValue({ id });
    await render(wrap(<PathScreen />));

    // The current stage starts open.
    expect(await screen.findByLabelText(/^Stage 1: Basics,/)).toBeTruthy();
    expect(screen.getByText('Variables')).toBeTruthy();
    expect(screen.getByText(/Milestone: Write a script/)).toBeTruthy();
    // Variables is done, but nothing shows it was learned: the app asks for a quiz.
    await fireEvent.press(await screen.findByLabelText('Yes: Quiz yourself on Variables'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/quiz-new', params: { pathNodeId: 'a', rec: expect.stringContaining('take_quiz:a') } });
  });
});

describe('a topic', () => {
  it('makes the lesson as a note, which starts the topic but never masters it', async () => {
    const id = await startedPath();
    mockRouter.useLocalSearchParams.mockReturnValue({ id, nodeId: 'a' });
    jest.mocked(runAi).mockResolvedValue({ body: '## In simple words\nA variable is a name for a value.', keyPoints: ['Names hold values'], usage } as never);
    await render(wrap(<TopicScreen />));

    expect(await screen.findByText('Score 80% or more')).toBeTruthy();
    await fireEvent.press(screen.getByText('Make the lesson'));
    expect(await screen.findByText('Lesson ready in your notes')).toBeTruthy();
    expect(jest.mocked(runAi).mock.calls[0][0]).toBe('path_lesson');
    const node = await getNode(mockDb, 'a');
    expect(node!.state).toBe('in_progress');
    expect((await getNote(mockDb, node!.noteId!))!.body).toContain('A variable is a name');
    expect(screen.getByText('Learning')).toBeTruthy();
  });

  it('keeps showing the lesson as being written while the server still answers the request before', async () => {
    const id = await startedPath();
    mockRouter.useLocalSearchParams.mockReturnValue({ id, nodeId: 'a' });
    const still = 'This request is still being answered. Wait a moment, then try again.';
    let answer: (lesson: unknown) => void = () => undefined;
    jest.mocked(runAi).mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
    await render(wrap(<TopicScreen />));

    await fireEvent.press(await screen.findByText('Make the lesson'));
    expect(await screen.findByText('Writing your lesson…')).toBeTruthy();
    expect(screen.getByText('This can take up to a minute.')).toBeTruthy();
    let stop: () => void = () => undefined;
    await act(async () => {
      stop = startWaiting('path_lesson', still);
    });
    expect(screen.getByText('Writing your lesson…')).toBeTruthy();
    expect(screen.getByText(still)).toBeTruthy();

    await act(async () => {
      stop();
      answer({ body: 'A variable is a name for a value.', keyPoints: [], usage });
    });
    expect(await screen.findByText('Lesson ready in your notes')).toBeTruthy();
    expect(screen.queryByText(still)).toBeNull();
  });
});

describe('an exercise', () => {
  async function coding() {
    const id = await startedPath();
    const [exerciseId] = await addExercises(mockDb, id, 'a', [
      {
        kind: 'coding',
        title: 'Double it',
        prompt: 'Write twice(n) returning n doubled.',
        language: 'javascript',
        spec: {
          entry: 'twice',
          starterCode: 'function twice(n) {\n}',
          tests: [
            { visible: true, input: 'twice(2)', expected: '4' },
            { visible: true, input: 'twice(0)', expected: '0' },
            { visible: false, input: 'twice(-3)', expected: '-6', label: 'negatives' },
          ],
          solution: 'function twice(n) { return n * 2; }',
          hints: ['Multiply'],
          verified: true,
        },
      },
    ]);
    mockRouter.useLocalSearchParams.mockReturnValue({ id, exerciseId });
    return exerciseId;
  }

  it('runs the visible tests without recording, and submits against every test', async () => {
    const exerciseId = await coding();
    await render(wrap(<ExerciseScreen />));
    const editor = await screen.findByLabelText('Your code');
    await fireEvent.changeText(editor, 'function twice(n) { return Math.abs(n) * 2; }');

    await fireEvent.press(screen.getByText('Run'));
    expect(await screen.findByText('2 of 2 visible tests passed')).toBeTruthy();
    expect(await listExerciseAttempts(mockDb, { exerciseId })).toEqual([]);

    await fireEvent.press(screen.getByText('Submit'));
    expect(await screen.findByText('2 of 3 tests passed')).toBeTruthy();
    expect(screen.getByText('✗ Hidden test 3 (negatives)')).toBeTruthy();
    const [attempt] = await listExerciseAttempts(mockDb, { exerciseId });
    expect(attempt).toMatchObject({ passed: false, result: { testsRun: 3, testsPassed: 2 } });
  });

  it('gives hints one at a time, and the solution only after asking', async () => {
    const exerciseId = await coding();
    await render(wrap(<ExerciseScreen />));
    expect(screen.queryByText(/return n \* 2/)).toBeNull();
    await fireEvent.press(await screen.findByText('Show a hint'));
    expect(await screen.findByText('Hint 1')).toBeTruthy();
    expect(screen.getByText('Multiply')).toBeTruthy();
    await fireEvent.press(screen.getByText('Show the solution'));
    expect(await screen.findByText('function twice(n) { return n * 2; }')).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText('Your code'), 'function twice(n) { return n * 2; }');
    await fireEvent.press(screen.getByText('Submit'));
    expect(await screen.findByText('3 of 3 tests passed')).toBeTruthy();
    const [attempt] = await listExerciseAttempts(mockDb, { exerciseId });
    expect(attempt).toMatchObject({ passed: true, solutionSeen: true, hintsUsed: 1 });
  });
});

describe('progress', () => {
  it('shows measured numbers, with completion and mastery apart', async () => {
    const id = await startedPath();
    await setNodeState(mockDb, 'a', 'completed');
    mockRouter.useLocalSearchParams.mockReturnValue({ id });
    await render(wrap(<PathProgressScreen />));
    expect(await screen.findByText('1 of 2 · 50%')).toBeTruthy();
    expect(screen.getByLabelText('Mastered')).toBeTruthy();
    expect(screen.getByText(/Completed counts the work you did/)).toBeTruthy();
    expect(screen.getByText('Coming up')).toBeTruthy();
    expect(screen.getByText('Write a script')).toBeTruthy();
  });
});

describe('the schedule', () => {
  it('lists sessions by day and skips one, keeping it in the history', async () => {
    const id = await startedPath();
    mockRouter.useLocalSearchParams.mockReturnValue({ id });
    await render(wrap(<ScheduleScreen />));
    const [first] = (await listSessions(mockDb, id)).filter((s) => s.status === 'planned');
    const rows = await screen.findAllByLabelText(/Learn, Variables/);
    await fireEvent.press(rows[0]);
    await fireEvent.press(await screen.findByText('Skip this session'));
    await waitFor(async () => expect((await listSessions(mockDb, id)).find((s) => s.id === first.id)!.status).toBe('skipped'));
  });
});

describe('path settings', () => {
  it('saves new study days and plans the calendar again, keeping what was studied', async () => {
    const id = await startedPath();
    mockRouter.useLocalSearchParams.mockReturnValue({ id });
    await render(wrap(<PathSettingsScreen />));
    await fireEvent.press(await screen.findByLabelText('Sat'));
    await fireEvent.press(screen.getByText('Save changes'));
    expect(await screen.findByText(/planned again from now/)).toBeTruthy();
    expect((await getPath(mockDb, id))!.availability.days).toContain(6);
  });

  it('pauses, and deletes after asking', async () => {
    const id = await startedPath();
    mockRouter.useLocalSearchParams.mockReturnValue({ id });
    await render(wrap(<PathSettingsScreen />));
    await fireEvent.press(await screen.findByText('Pause'));
    await waitFor(async () => expect((await getPath(mockDb, id))!.status).toBe('paused'));
    await fireEvent.press(screen.getByText('Delete path'));
    await waitFor(async () => expect(await getPath(mockDb, id)).toBeNull());
    expect(mockRouter.router.dismissTo).toHaveBeenCalledWith('/paths');
  });
});

describe('working with the rest of the app', () => {
  it('lets the study assistant answer from the lessons, knowing where the student is', async () => {
    const id = await startedPath();
    await saveLesson(mockDb, 'a', { body: '## In simple words\nA variable names a value.', keyPoints: [] });
    jest.mocked(runAi).mockResolvedValue({ answer: 'A variable is a name.', sources: ['N1'], basis: 'notes', usage } as never);
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'new', pathId: id, nodeId: 'a' });
    await render(wrap(<AssistantChatScreen />));

    await fireEvent.changeText(await screen.findByLabelText('Your question'), 'What is a variable?');
    await fireEvent.press(screen.getByLabelText('Send'));
    expect(await screen.findByText('A variable is a name.')).toBeTruthy();
    const [action, input] = jest.mocked(runAi).mock.calls[0] as unknown as [string, { sources: { title: string }[]; scope: string; journey: string }];
    expect(action).toBe('chat');
    expect(input.sources.map((s) => s.title)).toEqual(['Variables']);
    expect(input.scope).toBe('the lessons of their learning path "Python"');
    expect(input.journey).toContain('Learning path: Python. Goal: Learn Python.');
    expect(input.journey).toContain('Asking about the topic: Variables');
    expect(input.journey).toContain('Coming sessions:');
  });

  it('counts a finished session in the streak and statistics', async () => {
    const id = await startedPath();
    const [session] = await listSessions(mockDb, id);
    mockRouter.useLocalSearchParams.mockReturnValue({ id, nodeId: session.nodeId, sessionId: session.id });
    await render(wrap(<TopicScreen />));
    await fireEvent.press(await screen.findByLabelText('Finish session'));
    await waitFor(async () => expect((await listSessions(mockDb, id)).find((s) => s.id === session.id)!.status).toBe('done'));
  });

  it('makes flashcards from the lesson into the path deck', async () => {
    const id = await startedPath();
    await saveLesson(mockDb, 'a', { body: 'Lesson', keyPoints: [] });
    mockRouter.useLocalSearchParams.mockReturnValue({ id, nodeId: 'a' });
    await render(wrap(<TopicScreen />));
    await fireEvent.press(await screen.findByText('Make flashcards'));
    await waitFor(() => expect(mockRouter.router.push).toHaveBeenCalled());
    const deckId = (await getPath(mockDb, id))!.deckId;
    expect(deckId).toBeTruthy();
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note-cards', params: { noteId: (await getNode(mockDb, 'a'))!.noteId, ai: '1', deckId } });
  });

  it('explains progress from the measured snapshot', async () => {
    const id = await startedPath();
    await setNodeState(mockDb, 'a', 'completed');
    jest.mocked(runAi).mockResolvedValue({ summary: 'You finished 1 of 2 topics.', suggestions: ['Quiz yourself on Variables.'], usage } as never);
    mockRouter.useLocalSearchParams.mockReturnValue({ id });
    await render(wrap(<PathProgressScreen />));
    await fireEvent.press(await screen.findByText('Explain my progress'));
    expect(await screen.findByText('You finished 1 of 2 topics.')).toBeTruthy();
    const [action, input] = jest.mocked(runAi).mock.calls[0] as unknown as [string, { snapshot: { completion: unknown; topics: { name: string; state: string }[] } }];
    expect(action).toBe('path_insights');
    expect(input.snapshot.completion).toMatchObject({ done: 1, total: 2, percent: 50 });
    expect(input.snapshot.topics.map((t) => [t.name, t.state])).toEqual([
      ['Variables', 'completed'],
      ['Loops', 'not_started'],
    ]);
  });
});
