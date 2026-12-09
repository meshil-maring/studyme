import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import { useState, type ReactNode } from 'react';
import { Linking, Text } from 'react-native';

import { RichTextInput } from '@/components/ui/rich-text-input';
import { VoiceButton } from '@/components/ui/voice-input';
import { getVoicePrefs } from '@/data/settings';
import { appendSpoken, NOT_HEARD } from '@/lib/dictation';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { AiRequestError, fetchAiStatus, runAi } from '@/services/ai-api';
import { loadSpeech, speechSupport } from '@/services/speech';
import { createTestQueryClient, TestQueryProvider } from '@/test-utils/query';
import { createTestDb } from '@/test-utils/test-db';

let mockDb: SQLiteDatabase;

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
// The phone's recognizer: a stand-in each test drives by sending its events.
jest.mock('@/services/speech', () => ({
  speechSupport: jest.fn(),
  loadSpeech: jest.fn(),
  deviceLanguage: jest.fn(() => 'en-GB'),
}));

type Handler = (event: unknown) => void;

/** A recognizer like expo-speech-recognition's: start, stop, and events sent with `send`. */
function makeRecognizer() {
  const handlers = new Map<string, Set<Handler>>();
  const rec = {
    isRecognitionAvailable: jest.fn(() => true),
    requestPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
    start: jest.fn(),
    stop: jest.fn(),
    abort: jest.fn(),
    addListener: jest.fn((name: string, handler: Handler) => {
      const set = handlers.get(name) ?? new Set<Handler>();
      set.add(handler);
      handlers.set(name, set);
      return { remove: () => set.delete(handler) };
    }),
  };
  /** What the recognizer says, from outside React. */
  const send = (name: string, event: object = {}) =>
    act(async () => {
      handlers.get(name)?.forEach((handler) => handler(event));
    });
  const say = (transcript: string, isFinal: boolean) => send('result', { isFinal, results: [{ transcript }] });
  return { rec, send, say };
}

let recognizer: ReturnType<typeof makeRecognizer>;

const usage = { used: 1, limit: 30, left: 29, cost: 1 };
const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false };

const wrap = (children: ReactNode) => <TestQueryProvider client={createTestQueryClient()}>{children}</TestQueryProvider>;

/** A one-line box, like a note's title. */
function TitleBox({ start = '' }: { start?: string }) {
  const [text, setText] = useState(start);
  return (
    <>
      <Text testID="title">{text}</Text>
      <VoiceButton label="Title" field="line" onText={(spoken) => setText((t) => appendSpoken(t, spoken, 'line'))} />
    </>
  );
}

/** A note's text box, with voice typing in its toolbar. */
function NoteBox({ start }: { start: string }) {
  const [text, setText] = useState(start);
  return (
    <>
      <RichTextInput value={text} onChangeText={setText} label="Note" voice="note" />
      <Text testID="note">{text}</Text>
    </>
  );
}

/** Opens voice typing and waits for it to start listening. */
async function openAndListen(label: string) {
  await fireEvent.press(screen.getByLabelText(`Voice typing: ${label}`));
  await waitFor(() => expect(recognizer.rec.start).toHaveBeenCalled());
  await recognizer.send('start');
}

async function stopListening() {
  await fireEvent.press(screen.getByLabelText('Stop listening'));
  expect(recognizer.rec.stop).toHaveBeenCalled();
  await recognizer.send('end');
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  recognizer = makeRecognizer();
  jest.mocked(speechSupport).mockReturnValue('ok');
  jest.mocked(loadSpeech).mockResolvedValue(recognizer.rec as never);
  jest.mocked(useAccount).mockReturnValue({ user: null, isPending: false } as never);
  jest.mocked(useOptionalAccount).mockReturnValue({ user: null, isPending: false } as never);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 0, limit: 30, left: 30 } });
});

describe('voice typing', () => {
  it('listens in the phone’s language, shows the words as they come, and adds them to the box', async () => {
    await render(wrap(<TitleBox />));
    await openAndListen('Title');

    expect(recognizer.rec.requestPermissionsAsync).toHaveBeenCalled();
    expect(recognizer.rec.start).toHaveBeenCalledWith(
      expect.objectContaining({ lang: 'en-GB', interimResults: true, continuous: true }),
    );
    expect(screen.getByText('Listening… Tap the red button when you’re done.')).toBeOnTheScreen();
    // Signed out: StudyMe AI's choices aren't offered.
    expect(screen.getByText('Sign in to have StudyMe AI tidy up, translate or make notes of what you say.')).toBeOnTheScreen();

    await recognizer.say('newton', false);
    expect(screen.getByLabelText('Heard: newton')).toBeOnTheScreen();
    await recognizer.say('newton laws of motion', true);
    await stopListening();

    expect(screen.getByLabelText('Heard: newton laws of motion')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Add'));

    expect(screen.getByTestId('title')).toHaveTextContent('Newton laws of motion');
    expect(screen.queryByText('Voice typing')).toBeNull();
    expect(runAi).not.toHaveBeenCalled();
  });

  it('adds what was heard so far when Add is pressed while still listening', async () => {
    await render(wrap(<TitleBox start="Chapter 1:" />));
    await openAndListen('Title');
    await recognizer.say('forces', true);
    await recognizer.say('and motion', false);

    await fireEvent.press(screen.getByLabelText('Add'));

    expect(recognizer.rec.abort).toHaveBeenCalled();
    expect(screen.getByTestId('title')).toHaveTextContent('Chapter 1: forces and motion');
  });

  it('turns spoken punctuation into marks, and can start again', async () => {
    await render(wrap(<TitleBox />));
    await openAndListen('Title');
    await recognizer.say('what is osmosis question mark', true);
    await stopListening();
    expect(screen.getByLabelText('Heard: what is osmosis?')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Start again'));
    expect(screen.getByText('Your words appear here.')).toBeOnTheScreen();
    expect(screen.getByLabelText('Add')).toBeDisabled();
  });

  it('says when nothing was heard', async () => {
    await render(wrap(<TitleBox />));
    await openAndListen('Title');
    await recognizer.send('error', { error: 'no-speech', message: '' });
    await recognizer.send('end');

    expect(screen.getByText(NOT_HEARD)).toBeOnTheScreen();
    expect(screen.getByLabelText('Start listening')).toBeOnTheScreen();
  });

  it('opens the phone’s settings when the microphone was refused for good', async () => {
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    recognizer.rec.requestPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: false });
    await render(wrap(<TitleBox />));
    await fireEvent.press(screen.getByLabelText('Voice typing: Title'));

    expect(
      await screen.findByText(
        'Allow StudyMeAI to use the microphone (and speech recognition, on an iPhone) in your phone’s settings, then try again.',
      ),
    ).toBeOnTheScreen();
    expect(recognizer.rec.start).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Open settings'));
    expect(openSettings).toHaveBeenCalled();
  });

  it('asks for an update on a phone app built before voice typing', async () => {
    jest.mocked(speechSupport).mockReturnValue('update');
    await render(wrap(<TitleBox />));
    await fireEvent.press(screen.getByLabelText('Voice typing: Title'));

    expect(
      await screen.findByText('Voice typing needs the newest version of StudyMeAI. Update the app, then try again.'),
    ).toBeOnTheScreen();
    expect(loadSpeech).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Close'));
    expect(screen.queryByText('Voice typing')).toBeNull();
  });

  it('has no microphone in a browser that can’t hear', async () => {
    jest.mocked(speechSupport).mockReturnValue('browser');
    await render(wrap(<NoteBox start="" />));

    expect(screen.queryByLabelText('Voice typing: Note')).toBeNull();
  });
});

describe('voice typing with StudyMe AI', () => {
  beforeEach(() => {
    jest.mocked(useAccount).mockReturnValue(signedIn as never);
    jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
  });

  it('makes study notes in another language from what was said, and remembers the choices', async () => {
    jest.mocked(runAi).mockResolvedValue({ text: '## Photosynthesis\n- Plants make sugar from light', usage } as never);
    await render(wrap(<NoteBox start="Intro" />));
    await openAndListen('Note');

    // Speak Hindi: listening starts again in it.
    await fireEvent.press(screen.getByLabelText('I speak English (UK). Change'));
    await fireEvent.press(screen.getByLabelText('Hindi'));
    expect(recognizer.rec.stop).toHaveBeenCalled();
    await recognizer.send('end');
    await waitFor(() => expect(recognizer.rec.start).toHaveBeenLastCalledWith(expect.objectContaining({ lang: 'hi-IN' })));
    await recognizer.send('start');
    await recognizer.say('पौधे धूप से चीनी बनाते हैं', true);
    await stopListening();

    // Study notes, written in English.
    await fireEvent.press(await screen.findByRole('radio', { name: 'Study notes' }));
    await fireEvent.press(screen.getByLabelText('Write in the language I speak. Change'));
    await fireEvent.press(screen.getByLabelText('English'));
    await fireEvent.press(screen.getByLabelText('Make notes in English'));

    expect(runAi).toHaveBeenCalledWith('voice_text', {
      text: 'पौधे धूप से चीनी बनाते हैं',
      style: 'notes',
      field: 'note',
      spoken: 'Hindi',
      to: 'English',
    });
    expect(await screen.findByText('Made into study notes, in English')).toBeOnTheScreen();
    expect(screen.getByText('Used 1 AI credit · 29 of 30 left today')).toBeOnTheScreen();

    // Their own words could still go in instead.
    expect(screen.getByText('Add my words instead')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Add'));
    expect(runAi).toHaveBeenCalledTimes(1);
    // In a paragraph of its own after the text already there.
    expect(screen.getByTestId('note').props.children).toBe(
      ['Intro', '', '## Photosynthesis', '- Plants make sugar from light'].join('\n'),
    );
    expect(await getVoicePrefs(mockDb)).toEqual({ lang: 'hi-IN', style: 'notes', to: 'English' });
  });

  it('offers to add the words as they were when StudyMe AI can’t help', async () => {
    jest.mocked(runAi).mockRejectedValue(new AiRequestError('No AI credits left today.', 429));
    await render(wrap(<TitleBox />));
    await openAndListen('Title');
    // A title can't be made into study notes, so it's tidied up.
    await fireEvent.press(await screen.findByRole('radio', { name: 'Tidied up' }));
    expect(screen.queryByRole('radio', { name: 'Study notes' })).toBeNull();
    await recognizer.say('the french revolution', true);
    await stopListening();

    await fireEvent.press(screen.getByLabelText('Tidy up'));
    expect(runAi).toHaveBeenCalledWith('voice_text', {
      text: 'the french revolution',
      style: 'tidy',
      field: 'line',
      spoken: 'English (UK)',
    });
    expect(await screen.findByText('No AI credits left today.')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Add my words instead'));
    expect(screen.getByTestId('title')).toHaveTextContent('The french revolution');
  });

  it('starts with the choices made last time on this phone', async () => {
    jest.mocked(runAi).mockResolvedValue({ text: 'The French Revolution', usage } as never);
    await mockDb.runAsync(
      'INSERT INTO settings (key, value) VALUES (?, ?)',
      'voice_typing',
      JSON.stringify({ lang: 'fr-FR', style: 'tidy', to: 'English' }),
    );
    await render(wrap(<TitleBox />));
    await openAndListen('Title');

    expect(recognizer.rec.start).toHaveBeenCalledWith(expect.objectContaining({ lang: 'fr-FR' }));
    await recognizer.say('la révolution française', true);
    await stopListening();
    await fireEvent.press(await screen.findByLabelText('Tidy up in English'));
    await fireEvent.press(await screen.findByLabelText('Add'));

    expect(screen.getByTestId('title')).toHaveTextContent('The French Revolution');
  });
});
