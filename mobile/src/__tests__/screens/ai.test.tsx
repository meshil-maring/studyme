import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, type ReactNode } from 'react';

import AiNoteScreen from '@/app/ai-note';
import NoteAiScreen from '@/app/note-ai';
import NoteCardsScreen from '@/app/note-cards';
import { cardsPrompt } from '@/components/ai/external-ai-cards';
import { notePrompt } from '@/components/ai/external-ai-note';
import { SelectionAiSheet } from '@/components/ai/selection-ai';
import * as cards from '@/data/cards';
import * as decks from '@/data/decks';
import * as folders from '@/data/folders';
import * as noteTabs from '@/data/note-tabs';
import * as notes from '@/data/notes';
import type { Note } from '@/data/types';
import { AI_AUTHOR, noteForAi } from '@/lib/ai';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { AiRequestError, fetchAiStatus, runAi } from '@/services/ai-api';
import { clearNoteAiJob, getWriteJob, useNoteAiJobs, type NoteAiJob } from '@/services/note-ai-jobs';
import { mockRouter } from '@/test-utils/mock-router';
import { createTestQueryClient, TestQueryProvider } from '@/test-utils/query';

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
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
    // The real hook calls the module's own fetchAiStatus; this one calls the mock.
    useAiStatus: (userId: string | null) =>
      useQuery({ queryKey: actual.aiStatusKey(userId), queryFn: () => fetchAiStatus(), enabled: userId !== null }),
  };
});
jest.mock('@/data/notes', () => ({
  ...jest.requireActual('@/data/notes'),
  getNote: jest.fn(),
  createNote: jest.fn(async () => 'new-note'),
  updateNote: jest.fn(async () => undefined),
}));
jest.mock('@/data/note-tabs', () => ({
  listNoteTabs: jest.fn(async () => []),
  getNoteTab: jest.fn(async () => null),
  createNoteTab: jest.fn(async () => 'tab-1'),
  updateNoteTab: jest.fn(async () => undefined),
}));
jest.mock('@/data/folders', () => ({
  ...jest.requireActual('@/data/folders'),
  getFolderPath: jest.fn(async () => []),
  listAllFolders: jest.fn(async () => []),
}));
jest.mock('@/services/connections-api', () => ({
  useConnections: jest.fn(() => ({ data: { connections: [{ clientId: 'c1', name: 'Claude' }] } })),
}));
jest.mock('@/data/decks', () => ({ listDecks: jest.fn(async () => []), createDeck: jest.fn(async () => 'deck-1') }));
jest.mock('@/data/cards', () => ({ createCard: jest.fn(async () => 'card-1') }));

const usage = { used: 1, limit: 30, left: 29 };
const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false };

const NOTE: Note = {
  id: 'n1',
  folderId: 'f1',
  title: 'Photosynthesis',
  style: 'plain',
  body: 'Plants make glucose using light.',
  rows: [],
  summary: '',
  createdBy: null,
  favoritedAt: null,
  studyMarks: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  deletedAt: null,
};

function wrap(children: ReactNode) {
  return <TestQueryProvider client={createTestQueryClient()}>{children}</TestQueryProvider>;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useAccount).mockReturnValue(signedIn as never);
  jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 0, limit: 30, left: 30 } });
  jest.mocked(notes.getNote).mockResolvedValue(NOTE);
  mockRouter.useLocalSearchParams.mockReturnValue({});
});

describe('AI assistant gate', () => {
  it('asks a guest to sign in', async () => {
    jest.mocked(useAccount).mockReturnValue({ user: null, isPending: false } as never);
    jest.mocked(useOptionalAccount).mockReturnValue({ user: null, isPending: false } as never);
    await render(wrap(<AiNoteScreen />));
    expect(screen.getByText('Sign in to use the AI assistant')).toBeTruthy();
    await fireEvent.press(screen.getByText('Sign in'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/account');
    expect(fetchAiStatus).not.toHaveBeenCalled();
  });

  it('says when the server has no AI set up', async () => {
    jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: false, actions: [], usage: { used: 0, limit: 30, left: 30 } });
    await render(wrap(<AiNoteScreen />));
    expect(await screen.findByText('AI assistant coming soon')).toBeTruthy();
  });
});

describe('Make a note with AI', () => {
  it('has a ChatGPT or Claude tab that builds a prompt for the folder, to copy or open in the app', async () => {
    const { Linking } = jest.requireActual('react-native');
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const Clipboard = jest.requireMock('expo-clipboard');
    jest.mocked(folders.getFolderPath).mockResolvedValue([{ name: 'Class 10' }, { name: 'Biology' }] as never);
    await render(wrap(<AiNoteScreen />));

    await fireEvent.press(screen.getByText('ChatGPT or Claude'));
    expect(screen.getByText('Connected: Claude')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Topic'), 'Cell structure');
    await fireEvent.changeText(screen.getByLabelText('Level (optional)'), 'Class 10');

    const prompt =
      'Using StudyMeAI, write a clear study note on Cell structure for Class 10. ' +
      'Use tabs: one for the key points and one for questions & answers. ' +
      'If a diagram would help, add one. For the diagram, in this order: 1) if there is a good image ' +
      'online (or I share one), upload it to StudyMeAI from its link, with its source and licence; 2) if not, ask me if you may ' +
      "generate one with AI, then upload it; 3) if you can't do either, draw it as an SVG diagram. " +
      'Show it in the note where it belongs. End with a short summary, and save it in my "Class 10 / Biology" folder.';
    expect(await screen.findByText(prompt)).toBeTruthy();
    await fireEvent.press(screen.getByText('Copy prompt'));
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(prompt);
    await fireEvent.press(screen.getByText('Open Claude'));
    expect(open).toHaveBeenCalledWith(`https://claude.ai/new?q=${encodeURIComponent(prompt)}`);
    expect(runAi).not.toHaveBeenCalled();
  });

  it('fills in a whole example prompt from a chip, and hides the chips once there is a topic', async () => {
    await render(wrap(<AiNoteScreen />));
    await fireEvent.press(await screen.findByLabelText('Use example: Photosynthesis'));

    expect(screen.getByLabelText('Topic').props.value).toBe('Photosynthesis');
    expect(screen.getByLabelText('Level').props.value).toBe('Class 10');
    expect(screen.getByLabelText('Anything else?').props.value).toMatch(/light and dark reactions/);
    expect(screen.queryByLabelText(/^Use example/)).toBeNull();
  });

  it('writes a note, shows it to check, and saves it', async () => {
    jest.mocked(runAi).mockResolvedValue({ title: 'The Water Cycle', body: '## Evaporation\nWater turns to vapour.', usage } as never);
    await render(wrap(<AiNoteScreen />));
    expect(await screen.findByText('30 of 30 AI credits left today')).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText('Topic'), 'water cycle');
    // Level and length are folded away under More options.
    expect(screen.queryByLabelText('Level')).toBeNull();
    await fireEvent.press(screen.getByText('More options'));
    await fireEvent.changeText(screen.getByLabelText('Level'), 'Class 7');
    await fireEvent.press(screen.getByText('Short'));
    await fireEvent.press(screen.getByText('Write my note'));

    expect(runAi).toHaveBeenCalledWith('make_note', { topic: 'water cycle', level: 'Class 7', length: 'short' });
    expect(await screen.findByDisplayValue('The Water Cycle')).toBeTruthy();
    expect(screen.getByText('Water turns to vapour.')).toBeTruthy();
    expect(screen.getByText('29 of 30 AI credits left today')).toBeTruthy();

    await fireEvent.press(screen.getByText('Save note'));
    await waitFor(() =>
      expect(notes.createNote).toHaveBeenCalledWith(expect.anything(), null, {
        title: 'The Water Cycle',
        style: 'plain',
        body: '## Evaporation\nWater turns to vapour.',
        createdBy: AI_AUTHOR,
      }),
    );
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'new-note' } });
  });

  it('shows the server’s message when the AI fails', async () => {
    jest.mocked(runAi).mockRejectedValue(new AiRequestError("You've used all 30 AI credits for today.", 429, { used: 30, limit: 30, left: 0 }));
    await render(wrap(<AiNoteScreen />));
    await fireEvent.changeText(await screen.findByLabelText('Topic'), 'atoms');
    await fireEvent.press(screen.getByText('Write my note'));
    expect(await screen.findByText("You've used all 30 AI credits for today.")).toBeTruthy();
    expect(screen.getByText(/No AI credits left today/)).toBeTruthy();
  });
});

describe('AI assistant for a note', () => {
  beforeEach(() => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n1' });
  });
  afterEach(async () => {
    const left = getWriteJob('n1');
    if (left) await act(async () => clearNoteAiJob(left.id));
  });

  it('keeps working when the screen is left, and shows the new version on coming back', async () => {
    let answer: (value: unknown) => void = () => {};
    jest.mocked(runAi).mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
    const first = await render(wrap(<NoteAiScreen />));
    await fireEvent.press(await screen.findByLabelText('Simplify: Easier words'));
    await fireEvent.press(screen.getByText('Ask AI'));
    expect(screen.getByText(/You can go back to the note: the AI keeps working/)).toBeTruthy();
    await first.unmount();
    expect(getWriteJob('n1')).toMatchObject({ status: 'working', task: { kind: 'enhance', mode: 'simplify' } });

    await act(async () => answer({ body: 'Plants use light to make food.', usage }));
    await render(wrap(<NoteAiScreen />));
    expect(await screen.findByText('Plants use light to make food.')).toBeTruthy();
    expect(screen.queryByText(/You changed the note after asking/)).toBeNull();
    expect(runAi).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByText('Replace my note'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    expect(getWriteJob('n1')).toBeNull();
  });

  it('says when the note was changed while the AI wrote, before that is replaced', async () => {
    jest.mocked(runAi).mockResolvedValue({ body: 'Short.', usage } as never);
    const first = await render(wrap(<NoteAiScreen />));
    await fireEvent.press(await screen.findByLabelText('Shorten: Only what matters for exams'));
    await fireEvent.press(screen.getByText('Ask AI'));
    await screen.findByText('Short.');
    await first.unmount();

    jest.mocked(notes.getNote).mockResolvedValue({ ...NOTE, body: `${NOTE.body} They also need water.` });
    await render(wrap(<NoteAiScreen />));
    expect(await screen.findByText(/You changed the note after asking for this/)).toBeTruthy();
  });

  it('says why it failed, and asks again', async () => {
    jest.mocked(runAi).mockRejectedValueOnce(new AiRequestError('The AI is busy. Try again.', 503));
    await render(wrap(<NoteAiScreen />));
    await fireEvent.press(await screen.findByLabelText('Simplify: Easier words'));
    await fireEvent.press(screen.getByText('Ask AI'));
    expect(await screen.findByText('The AI is busy. Try again.')).toBeTruthy();

    jest.mocked(runAi).mockResolvedValueOnce({ body: 'Easier words.', usage } as never);
    await fireEvent.press(screen.getByText('Ask AI'));
    expect(await screen.findByText('Easier words.')).toBeTruthy();
    expect(screen.queryByText('The AI is busy. Try again.')).toBeNull();
  });

  it('simplifies the note and replaces its text', async () => {
    jest.mocked(runAi).mockResolvedValue({ body: 'Plants use **light** to make food.', usage } as never);
    await render(wrap(<NoteAiScreen />));
    await fireEvent.press(await screen.findByLabelText('Simplify: Easier words'));
    await fireEvent.press(screen.getByText('Ask AI'));
    expect(runAi).toHaveBeenCalledWith('enhance_note', { title: 'Photosynthesis', body: NOTE.body, mode: 'simplify' });

    await fireEvent.press(await screen.findByText('Replace my note'));
    await waitFor(() =>
      expect(notes.updateNote).toHaveBeenCalledWith(expect.anything(), 'n1', {
        title: 'Photosynthesis',
        style: 'plain',
        body: 'Plants use **light** to make food.',
      }),
    );
    expect(mockRouter.router.back).toHaveBeenCalled();
  });

  it('needs instructions for its own change', async () => {
    await render(wrap(<NoteAiScreen />));
    await fireEvent.press(await screen.findByLabelText('Your own: Say what to change'));
    await fireEvent.press(screen.getByText('Ask AI'));
    expect(runAi).not.toHaveBeenCalled();
  });

  it('adds a key points tab written by the AI', async () => {
    jest.mocked(runAi).mockResolvedValue({ body: '- Needs **light**', usage } as never);
    await render(wrap(<NoteAiScreen />));
    await fireEvent.press(await screen.findByLabelText('Key points tab: The most important points, short'));
    await fireEvent.press(screen.getByText('Ask AI'));
    await fireEvent.press(await screen.findByText('Add tab to note'));
    await waitFor(() =>
      expect(noteTabs.createNoteTab).toHaveBeenCalledWith(expect.anything(), 'n1', {
        kind: 'key_points',
        title: 'Key points',
        body: '- Needs **light**',
        createdBy: AI_AUTHOR,
      }),
    );
  });

  it('from a questions tab, writes new questions and adds them to that tab', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n1', tabId: 'qa-1' });
    const tab = {
      id: 'qa-1',
      noteId: 'n1',
      kind: 'qa',
      title: 'Practice',
      body: 'Q: What do plants make?\nA: Glucose',
      position: 0,
      createdBy: null,
      createdAt: '',
      updatedAt: '',
    };
    jest.mocked(noteTabs.listNoteTabs).mockResolvedValueOnce([tab] as never);
    jest.mocked(runAi).mockResolvedValue({ body: 'Q: What do they need?\nA: Light', usage } as never);
    await render(wrap(<NoteAiScreen />));
    // Practice questions is already picked.
    await waitFor(() => expect(screen.getByText('Ask AI')).toBeTruthy());
    await fireEvent.press(screen.getByText('Ask AI'));
    expect(runAi).toHaveBeenCalledWith(
      'questions',
      expect.objectContaining({ count: 10, instructions: expect.stringContaining('- What do plants make?') }),
    );

    await fireEvent.press(await screen.findByText('Add to "Practice" tab'));
    await waitFor(() =>
      expect(noteTabs.updateNoteTab).toHaveBeenCalledWith(expect.anything(), 'qa-1', {
        body: 'Q: What do plants make?\nA: Glucose\n\nQ: What do they need?\nA: Light',
      }),
    );
  });

  it('sends flashcards to the review screen with the chosen count', async () => {
    await render(wrap(<NoteAiScreen />));
    await fireEvent.press(await screen.findByLabelText('Make flashcards: Check them, then add to a deck'));
    await fireEvent.press(screen.getByText('20'));
    await fireEvent.press(screen.getByText('Ask AI'));
    expect(mockRouter.router.replace).toHaveBeenCalledWith({
      pathname: '/note-cards',
      params: { noteId: 'n1', ai: '1', count: '20' },
    });
    expect(runAi).not.toHaveBeenCalled();
  });

  it('offers to type a handwritten note out first', async () => {
    jest.mocked(notes.getNote).mockResolvedValue({ ...NOTE, style: 'handwritten', body: '{"strokes":[]}' });
    await render(wrap(<NoteAiScreen />));
    expect(await screen.findByText('Type it out first')).toBeTruthy();
    await fireEvent.press(screen.getByText('Type it with AI'));
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/handwriting-ai', params: { noteId: 'n1', from: 'ai' } });
    expect(runAi).not.toHaveBeenCalled();
  });
});

describe('Flashcards with AI', () => {
  it('lists the AI’s cards to check, then adds them to a deck', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n1', ai: '1', count: '2' });
    jest.mocked(runAi).mockResolvedValue({
      cards: [
        { front: 'What do plants make?', back: 'Glucose' },
        { front: 'What do they need?', back: 'Light' },
      ],
      usage,
    } as never);
    await render(wrap(<NoteCardsScreen />));
    expect(await screen.findByDisplayValue('What do plants make?')).toBeTruthy();
    expect(runAi).toHaveBeenCalledWith('flashcards', { title: 'Photosynthesis', body: NOTE.body, count: 2, instructions: undefined });

    await fireEvent.press(screen.getByText('Add 2 cards'));
    await waitFor(() => expect(cards.createCard).toHaveBeenCalledTimes(2));
    expect(decks.createDeck).toHaveBeenCalledWith(expect.anything(), { name: 'Photosynthesis' });
    expect(cards.createCard).toHaveBeenCalledWith(expect.anything(), 'deck-1', {
      front: 'What do plants make?',
      back: 'Glucose',
      noteId: 'n1',
      createdBy: AI_AUTHOR,
    });
  });

  it('checks cards the AI made from selected text, then goes back to the note', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({
      noteId: 'n1',
      cards: JSON.stringify([{ front: 'What do plants use?', back: 'Light' }]),
    });
    await render(wrap(<NoteCardsScreen />));
    expect(await screen.findByDisplayValue('What do plants use?')).toBeTruthy();
    expect(runAi).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Add 1 card'));
    await waitFor(() =>
      expect(cards.createCard).toHaveBeenCalledWith(expect.anything(), 'deck-1', {
        front: 'What do plants use?',
        back: 'Light',
        noteId: 'n1',
        createdBy: AI_AUTHOR,
      }),
    );
    expect(mockRouter.router.back).toHaveBeenCalled();
  });
});

describe('Ask AI about selected text', () => {
  const selection = { text: 'glucose using light', position: 0.5, section: null };
  const open = (onChange = jest.fn(), onClose = jest.fn()) =>
    render(wrap(<SelectionAiSheet note={NOTE} selection={selection} onChange={onChange} onClose={onClose} />));

  it('does what the student types, and puts a new version in place of the selection', async () => {
    jest.mocked(runAi).mockResolvedValue({ kind: 'rewrite', text: 'sugar from sunlight', usage } as never);
    const onChange = jest.fn();
    const onClose = jest.fn();
    await open(onChange, onClose);
    await fireEvent.changeText(await screen.findByLabelText('What should AI do?'), 'make it simpler');
    await fireEvent.press(screen.getByLabelText('Send'));
    expect(runAi).toHaveBeenCalledWith('ask_selection', {
      title: 'Photosynthesis',
      body: NOTE.body,
      passage: 'glucose using light',
      request: 'make it simpler',
    });
    expect(await screen.findByText('sugar from sunlight')).toBeTruthy();
    await fireEvent.press(screen.getByText('Replace selected text'));
    expect(onChange).toHaveBeenCalledWith({ ...NOTE, body: 'Plants make sugar from sunlight.' });
    expect(onClose).toHaveBeenCalled();
  });

  it('lets the student edit the new version before putting it in', async () => {
    jest.mocked(runAi).mockResolvedValue({ kind: 'rewrite', text: 'sugar from sunlight', usage } as never);
    const onChange = jest.fn();
    await open(onChange);
    await fireEvent.press(await screen.findByText('Simplify it'));
    await fireEvent.press(await screen.findByText('Edit'));
    await fireEvent.changeText(screen.getByLabelText("Edit the AI's text"), 'sugar from light');
    await fireEvent.press(screen.getByText('Done'));
    expect(screen.getByText('sugar from light')).toBeTruthy();
    await fireEvent.press(screen.getByText('Replace selected text'));
    expect(onChange).toHaveBeenCalledWith({ ...NOTE, body: 'Plants make sugar from light.' });
  });

  it('makes flashcards from a suggestion and sends them to be checked', async () => {
    const made = [{ front: 'What do plants use?', back: 'Light' }];
    jest.mocked(runAi).mockResolvedValue({ kind: 'flashcards', cards: made, usage } as never);
    const onClose = jest.fn();
    await open(jest.fn(), onClose);
    await fireEvent.press(await screen.findByText('Make flashcards'));
    expect(runAi).toHaveBeenCalledWith('ask_selection', expect.objectContaining({ request: 'Make flashcards' }));
    expect(await screen.findByText('What do plants use?')).toBeTruthy();
    await fireEvent.press(screen.getByText('Check and add to a deck'));
    expect(onClose).toHaveBeenCalled();
    expect(mockRouter.router.push).toHaveBeenCalledWith({
      pathname: '/note-cards',
      params: { noteId: 'n1', cards: JSON.stringify(made) },
    });
  });

  it('lets the student edit the flashcards before checking them', async () => {
    jest.mocked(runAi).mockResolvedValue({
      kind: 'flashcards',
      cards: [{ front: 'What do plants use?', back: 'Light' }],
      usage,
    } as never);
    await open();
    await fireEvent.press(await screen.findByText('Make flashcards'));
    await fireEvent.press(await screen.findByText('Edit'));
    await fireEvent.changeText(screen.getByLabelText('Card 1 answer'), 'Sunlight');
    await fireEvent.press(screen.getByText('Done'));
    expect(screen.getByText('Sunlight')).toBeTruthy();
    await fireEvent.press(screen.getByText('Check and add to a deck'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({
      pathname: '/note-cards',
      params: { noteId: 'n1', cards: JSON.stringify([{ front: 'What do plants use?', back: 'Sunlight' }]) },
    });
  });

  it('shows an answer without changing the note', async () => {
    jest.mocked(runAi).mockResolvedValue({ kind: 'answer', text: 'Plants turn light into food.', usage } as never);
    await open();
    await fireEvent.press(await screen.findByText('Explain it'));
    expect(await screen.findByText('Plants turn light into food.')).toBeTruthy();
    expect(screen.queryByText('Replace selected text')).toBeNull();
    expect(screen.getByText('Copy')).toBeTruthy();
  });

  // A note of its own: the other tests leave their answers open.
  const closed: Note = { ...NOTE, id: 'n-closed' };
  /** What the note is shown as having going on with AI. */
  const jobs: { now: NoteAiJob[] } = { now: [] };
  function Jobs() {
    const now = useNoteAiJobs(closed.id);
    useEffect(() => {
      jobs.now = now;
    }, [now]);
    return null;
  }

  it('keeps working when closed, and opens again at the answer', async () => {
    let answer: (value: unknown) => void = () => {};
    jest.mocked(runAi).mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
    const onClose = jest.fn();
    const first = await render(
      wrap(
        <>
          <Jobs />
          <SelectionAiSheet note={closed} selection={selection} onChange={jest.fn()} onClose={onClose} />
        </>,
      ),
    );
    await fireEvent.press(await screen.findByText('Simplify it'));
    expect(screen.getByText(/You can close this and keep reading/)).toBeTruthy();
    await fireEvent.press(screen.getAllByLabelText('Close').at(-1)!);
    expect(onClose).toHaveBeenCalled();
    expect(jobs.now).toEqual([expect.objectContaining({ kind: 'ask', status: 'working', request: 'Simplify it', selection, tabId: null })]);
    await act(async () => answer({ kind: 'rewrite', text: 'sugar from sunlight', usage }));
    expect(jobs.now[0]).toMatchObject({ status: 'ready' });
    const { id } = jobs.now[0];
    await first.unmount();

    // Opened again from the note: the answer, even with no connection now. Closing it is the end of it.
    jest.mocked(fetchAiStatus).mockRejectedValue(new AiRequestError('Could not reach StudyMeAI.', 0));
    await render(
      wrap(
        <>
          <Jobs />
          <SelectionAiSheet note={closed} selection={selection} jobId={id} onChange={jest.fn()} onClose={onClose} />
        </>,
      ),
    );
    expect(screen.getByText('sugar from sunlight')).toBeTruthy();
    await fireEvent.press(screen.getAllByLabelText('Close').at(-1)!);
    expect(jobs.now).toEqual([]);
    expect(runAi).toHaveBeenCalledTimes(1);
  });

  it('says why it failed, and tries again with the same request', async () => {
    jest.mocked(runAi).mockRejectedValueOnce(new AiRequestError('The AI is busy. Try again.', 503));
    await open();
    await fireEvent.press(await screen.findByText('Explain it'));
    expect(await screen.findByText('The AI is busy. Try again.')).toBeTruthy();
    expect(screen.getByLabelText('What should AI do?').props.value).toBe('Explain it');

    jest.mocked(runAi).mockResolvedValueOnce({ kind: 'answer', text: 'Light makes food.', usage } as never);
    await fireEvent.press(screen.getByText('Try again'));
    expect(await screen.findByText('Light makes food.')).toBeTruthy();
    expect(runAi).toHaveBeenLastCalledWith('ask_selection', expect.objectContaining({ request: 'Explain it' }));
  });

  it('asks a guest to sign in', async () => {
    jest.mocked(useAccount).mockReturnValue({ user: null, isPending: false } as never);
    await open();
    expect(screen.getByText(/Sign in to use the AI assistant/)).toBeTruthy();
  });
});

describe('noteForAi', () => {
  it('reads a Cornell note’s cues, notes and summary', () => {
    expect(
      noteForAi({
        style: 'cornell',
        body: '',
        rows: [
          { cue: 'Light', notes: 'Needed to make glucose' },
          { cue: '', notes: '' },
          { cue: '', notes: 'Happens in chloroplasts' },
        ],
        summary: 'Plants make food.',
      }),
    ).toBe('## Light\nNeeded to make glucose\n\nHappens in chloroplasts\n\n## Summary\nPlants make food.');
  });

  it('has nothing to read in a handwritten note', () => {
    expect(noteForAi({ style: 'handwritten', body: '{"strokes":[]}', rows: [], summary: '' })).toBe('');
  });
});

describe('cardsPrompt', () => {
  it('asks for the cards in this deck, with the level and extra wishes', () => {
    const prompt = cardsPrompt("Ohm's law", 'Class 9', 15, 'Physics', 'Include the formula.');
    expect(prompt).toContain("make 15 flashcards on Ohm's law for Class 9.");
    expect(prompt).toContain('Include the formula.');
    expect(prompt).toContain('Add them to my "Physics" deck');
  });

  it('asks for a new deck when there is none', () => {
    expect(cardsPrompt('', '', 10, null)).toContain('[your topic]');
    expect(cardsPrompt('Cells', '', 10, null)).toContain('new deck named after the topic');
  });
});

describe('notePrompt', () => {
  it('asks each example topic for its own set of note features', () => {
    const photo = notePrompt('Photosynthesis', '', null);
    expect(photo).toContain('labelled diagram');
    expect(photo).toContain('quiz tab');
    expect(photo).toContain('Good to know');

    const revolution = notePrompt('French Revolution', '', 'History');
    expect(revolution).toContain('timeline of the key events as a table');
    expect(revolution).toContain('good and limitations boxes');
    expect(revolution).toContain('flashcard deck');
    expect(revolution).toContain('save it in my "History" folder.');

    const ohm = notePrompt("Ohm's law", 'Class 10', null);
    expect(ohm).toContain("study note on Ohm's law for Class 10.");
    expect(ohm).toContain('worked example');
    expect(ohm).toContain('exercises with hints and solutions');
    expect(ohm).toContain('"Formulas" tab');
    expect(ohm).toContain('Add a circuit diagram.');
  });

  it('matches example topics whatever the case, spacing or apostrophe', () => {
    expect(notePrompt('  ohm\u2019s LAW ', '', null)).toContain('"Formulas" tab');
  });

  it('asks for a diagram from a link first, then an AI image with permission, then SVG', () => {
    for (const topic of ['Photosynthesis', "Ohm's law", 'Cell structure']) {
      const prompt = notePrompt(topic, '', null);
      const link = prompt.indexOf('upload it to StudyMeAI from its link, with its source and licence');
      const ai = prompt.indexOf('ask me if you may generate one with AI');
      const svg = prompt.indexOf('draw it as an SVG diagram');
      expect(link).toBeGreaterThan(-1);
      expect(ai).toBeGreaterThan(link);
      expect(svg).toBeGreaterThan(ai);
    }
    expect(notePrompt('French Revolution', '', null)).not.toContain('SVG');
  });

  it('asks other topics for key points and questions & answers tabs', () => {
    expect(notePrompt('Cell structure', '', null)).toBe(
      'Using StudyMeAI, write a clear study note on Cell structure. ' +
        'Use tabs: one for the key points and one for questions & answers. ' +
        'If a diagram would help, add one. For the diagram, in this order: 1) if there is a good image ' +
        'online (or I share one), upload it to StudyMeAI from its link, with its source and licence; 2) if not, ask me if you may ' +
        "generate one with AI, then upload it; 3) if you can't do either, draw it as an SVG diagram. " +
        'Show it in the note where it belongs. End with a short summary, and save it in my notes.',
    );
  });
});
