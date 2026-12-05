import { fireEvent, render, screen } from '@testing-library/react-native';

import HelpMenuScreen from '@/app/help-menu';
import MoreToolsScreen from '@/app/more-tools';
import MoreScreen from '@/app/(tabs)/more';
import { mockRouter } from '@/test-utils/mock-router';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));

beforeEach(() => {
  jest.clearAllMocks();
});

describe('More', () => {
  it.each([
    ['Account', '/account'],
    ['Help', '/help-menu'],
    ['Settings', '/settings'],
    ['Test your knowledge', '/quizzes'],
    ['Questions that come back in time', '/memories'],
    ['Assistant, summaries, quizzes', '/ai'],
  ])('opens %s', async (title, href) => {
    await render(<MoreScreen />);
    await fireEvent.press(screen.getByText(title));
    expect(mockRouter.router.push).toHaveBeenCalledWith(href);
  });

  it.each([
    ['Help & guide', '/help'],
    ['App tour', '/welcome'],
    ['Connect AI', '/connect-ai'],
  ])('opens %s from Help', async (title, href) => {
    await render(<HelpMenuScreen />);
    await fireEvent.press(screen.getByText(title));
    expect(mockRouter.router.push).toHaveBeenCalledWith(href);
  });

  it.each([
    ['Create cards quickly', 'quick-flashcards'],
    ['Connect and share', 'social-link'],
    ['Turn text into study notes', 'ai-note-maker'],
    ['Plan your revision days', 'calendar-reminders'],
  ])('shows the "%s" tile as coming soon', async (subtitle, feature) => {
    await render(<MoreScreen />);
    await fireEvent.press(screen.getByText(subtitle));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/coming-soon', params: { feature } });
  });

  it('opens the other tools from the More tile', async () => {
    await render(<MoreScreen />);
    await fireEvent.press(screen.getByText('Explore more tools'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/more-tools');
  });

  it.each([
    ['Notifications', 'notifications'],
  ])('shows %s as coming soon', async (title, feature) => {
    await render(<MoreToolsScreen />);
    await fireEvent.press(screen.getByText(title));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/coming-soon', params: { feature } });
  });
});
