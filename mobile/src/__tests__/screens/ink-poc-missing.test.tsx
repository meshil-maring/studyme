import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { Platform } from 'react-native';

jest.mock('expo-router', () => {
  const { mockRouter } = jest.requireActual('@/test-utils/mock-router');
  return { ...mockRouter, Stack: { Screen: () => null } };
});

// An Android build without the native page (a production build, or one made before it).
Object.defineProperty(Platform, 'OS', { get: () => 'android' });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const InkPocScreen = (require('@/app/dev/ink-poc') as typeof import('@/app/dev/ink-poc')).default;

describe('the native ink test screen without the native page', () => {
  it('says so, and goes back', async () => {
    await render(<InkPocScreen />);
    expect(screen.getByText(/doesn’t have the native handwriting page/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Back'));
    expect(router.back).toHaveBeenCalled();
  });
});
