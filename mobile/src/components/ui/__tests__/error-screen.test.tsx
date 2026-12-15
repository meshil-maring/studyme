import { render } from '@testing-library/react-native';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Stack } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
// Its screen is the testing library's own, so it also sees what render() draws.
import { fireEvent, renderRouter, screen, testRouter } from 'expo-router/testing-library';
import { Platform, Text } from 'react-native';

import { AppError, ScreenError } from '@/components/ui/error-screen';

// The root layout's two exports, as app/_layout.tsx has them (the last test checks it does).
const ROOT = { unstable_settings: { screenErrorBoundary: ScreenError }, ErrorBoundary: AppError };
const SCREEN_TEXT = 'This screen ran into a problem. Your saved notes and flashcards are safe.';

const phone = Platform.OS;
const on = (os: typeof Platform.OS) => Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });

// React reports every error it catches on the console; here they are thrown on purpose.
beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => undefined));
afterEach(() => {
  jest.restoreAllMocks();
  on(phone);
});

describe('A screen that fails while it is drawn', () => {
  it('shows the error screen in its place, and the tab bar still works', async () => {
    await renderRouter({
      _layout: { default: () => <Stack />, ...ROOT },
      // Like app/(tabs)/_layout.tsx: a tab shows only once it is declared.
      '(tabs)/_layout': () => (
        <Tabs>
          <Tabs.Screen name="index" />
          <Tabs.Screen name="more" />
        </Tabs>
      ),
      '(tabs)/index': () => {
        throw new Error('Could not read the decks');
      },
      '(tabs)/more': () => <Text>More screen</Text>,
    });
    expect(screen.getByText('Something went wrong')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Something went wrong' })).toBeOnTheScreen();
    expect(screen.getByText(SCREEN_TEXT)).toBeOnTheScreen();
    expect(screen.getByText('Details: Could not read the decks')).toBeOnTheScreen();
    // A tab has nothing behind it to go back to: the tab bar is the way out.
    expect(screen.queryByText('Go back')).toBeNull();

    await fireEvent.press(screen.getByText('more'));
    expect(screen).toHavePathname('/more');
    expect(screen.getByText('More screen')).toBeOnTheScreen();
  });

  it('draws the screen again on Try again', async () => {
    let broken = true;
    await renderRouter({
      _layout: { default: () => <Stack />, ...ROOT },
      index: () => {
        if (broken) throw new Error('Could not read the deck');
        return <Text>Deck screen</Text>;
      },
    });
    expect(screen.getByText('Something went wrong')).toBeOnTheScreen();

    broken = false;
    await fireEvent.press(screen.getByText('Try again'));
    expect(await screen.findByText('Deck screen')).toBeOnTheScreen();
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });

  it('offers Go back when there is a screen to go back to', async () => {
    await renderRouter({
      _layout: { default: () => <Stack />, ...ROOT },
      index: () => <Text>Home screen</Text>,
      deck: () => {
        throw new Error('Could not read the deck');
      },
    });
    await testRouter.push('/deck');
    expect(screen.getByText('Something went wrong')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Go back'));
    expect(screen).toHavePathname('/');
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });
});

describe('Something outside the screens that fails', () => {
  it('shows the error screen instead of the app, and Try again brings the app back', async () => {
    let broken = true;
    // Like the keepers in app/_layout.tsx: drawn by the root layout, beside the screens.
    function Keeper() {
      if (broken) throw new Error('Could not plan the reminders');
      return null;
    }
    await renderRouter({
      _layout: {
        default: () => (
          <>
            <Keeper />
            <Stack />
          </>
        ),
        ...ROOT,
      },
      index: () => <Text>Home screen</Text>,
    });
    expect(screen.getByText('Something went wrong')).toBeOnTheScreen();
    expect(
      screen.getByText(
        "StudyMeAI ran into a problem. Your saved notes and flashcards are safe. If trying again doesn't help, close the app and open it again.",
      ),
    ).toBeOnTheScreen();
    expect(screen.getByText('Details: Could not plan the reminders')).toBeOnTheScreen();
    expect(screen.queryByText('Home screen')).toBeNull();
    expect(screen.queryByText('Go back')).toBeNull();

    broken = false;
    await fireEvent.press(screen.getByText('Try again'));
    expect(await screen.findByText('Home screen')).toBeOnTheScreen();
  });

  it('says to reload the page in a browser', async () => {
    on('web');
    await render(<AppError error={new Error('Could not plan the reminders')} retry={jest.fn()} />);
    expect(screen.getByText(/If trying again doesn't help, reload the page\.$/)).toBeOnTheScreen();
  });

  it('leaves the details out when the error says nothing', async () => {
    await render(<AppError error={new Error('')} retry={jest.fn()} />);
    expect(screen.getByText('Something went wrong')).toBeOnTheScreen();
    expect(screen.queryByText(/Details/)).toBeNull();
  });
});

it("the app's root layout gives every screen the error screen, and the app the other one", () => {
  const layout = readFileSync(join(__dirname, '../../../app/_layout.tsx'), 'utf8');
  expect(layout).toContain('export const unstable_settings = { screenErrorBoundary: ScreenError };');
  expect(layout).toContain('export { AppError as ErrorBoundary };');
});
