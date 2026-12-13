import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Platform } from 'react-native';

import { DialogHost } from '@/components/ui/dialog-host';
import { confirm } from '@/lib/confirm';
import { tell, toast } from '@/lib/dialogs';

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const phone = Platform.OS;
const on = (os: typeof Platform.OS) => Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });

/** Opens one with the host on the screen; `answer` is what it was answered, once it is. */
async function ask(...args: Parameters<typeof confirm>) {
  const asked = { answer: undefined as boolean | undefined };
  await act(async () => {
    void confirm(...args).then((yes) => (asked.answer = yes));
  });
  return asked;
}

describe.each(['ios', 'android'] as const)('DialogHost on %s', (os) => {
  beforeEach(async () => {
    on(os);
    await render(<DialogHost />);
  });
  afterEach(() => on(phone));

  it('asks with the title, the message and both buttons, and gives the answer', async () => {
    expect(screen.queryByTestId('dialog')).toBeNull();
    const asked = await ask('Delete this image?', '"notes.jpeg" will be taken off this note for good.');

    expect(screen.getByText('Delete this image?')).toBeOnTheScreen();
    expect(screen.getByText('"notes.jpeg" will be taken off this note for good.')).toBeOnTheScreen();
    expect(screen.getByText('Cancel')).toBeOnTheScreen();
    expect(asked.answer).toBeUndefined();

    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    expect(asked.answer).toBe(true);
    expect(screen.queryByTestId('dialog')).toBeNull();
  });

  it('takes Cancel and a tap outside as a no', async () => {
    const first = await ask('Sign out?', 'Your notes stay in your account.', 'Sign out');
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(first.answer).toBe(false);

    const second = await ask('Sign out?', 'Your notes stay in your account.', 'Sign out');
    await fireEvent.press(screen.getByTestId('dialog-outside', { includeHiddenElements: true }));
    expect(second.answer).toBe(false);
    expect(screen.queryByTestId('dialog')).toBeNull();
  });

  it('shows one at a time, in the order they came', async () => {
    const first = await ask('First?', 'One');
    const second = await ask('Second?', 'Two');
    expect(screen.getByText('First?')).toBeOnTheScreen();
    expect(screen.queryByText('Second?')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    expect([first.answer, second.answer]).toEqual([true, undefined]);
    expect(screen.getByText('Second?')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(second.answer).toBe(false);
  });

  it('shows a message with one button to close it', async () => {
    await act(async () => tell('Name already used', 'There is already a folder called "Class 10" here.'));
    expect(screen.getByText('Name already used')).toBeOnTheScreen();
    expect(screen.queryByText('Cancel')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByText('Name already used')).toBeNull();
  });

  it('shows a short notice that goes away by itself, the newest only', async () => {
    jest.useFakeTimers();
    try {
      await act(async () => toast('Copied'));
      expect(screen.getByText('Copied')).toBeOnTheScreen();
      await act(async () => toast('Card added to Biology'));
      expect(screen.queryByText('Copied')).toBeNull();
      expect(screen.getByText('Card added to Biology')).toBeOnTheScreen();
      await act(async () => void jest.advanceTimersByTime(6000));
      expect(screen.queryByText('Card added to Biology')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('Back on Android', () => {
  afterEach(() => on(phone));

  it('closes the pop-up as a no', async () => {
    on('android');
    await render(<DialogHost />);
    const asked = await ask('Delete deck?', 'Biology and its 3 cards will be deleted.');
    let modal = screen.getByTestId('dialog');
    while (!modal.props.onRequestClose && modal.parent) modal = modal.parent;
    await fireEvent(modal, 'requestClose');
    expect(asked.answer).toBe(false);
  });
});

it("nothing in the app opens the browser's or the phone's own pop-ups", () => {
  const src = join(__dirname, '../../..');
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !/__tests__|test-utils/.test(f));
  expect(files.length).toBeGreaterThan(100);
  const own = files.filter((f) => /\bwindow\.(alert|confirm|prompt)\(|\bAlert\.(alert|prompt)\(|\bToastAndroid\b/.test(readFileSync(join(src, f), 'utf8')));
  // Use confirm (lib/confirm.ts), or tell and toast (lib/dialogs.ts).
  expect(own).toEqual([]);
});
