import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Uniwind } from 'uniwind';

import SettingsScreen from '@/app/settings';
import * as settings from '@/data/settings';
import { showTime } from '@/lib/path-view';
import { setUses24Hour } from '@/lib/time-format';
import { AppTextProvider } from '@/providers/app-text';
import { ReadingSizeProvider } from '@/providers/reading-size';
import { ThemeProvider } from '@/providers/theme';
import { TimeFormatProvider } from '@/providers/time-format';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/data/settings');
jest.mock('@/services/notifications', () => ({ refreshStudyAlerts: jest.fn(() => Promise.resolve('ok')) }));
const mockPhone = { is24: false };
jest.mock('@/services/phone-clock', () => ({ phoneUses24Hour: () => mockPhone.is24 }));

beforeEach(() => {
  jest.clearAllMocks();
  mockPhone.is24 = false;
  jest.mocked(settings.getTimeFormat).mockResolvedValue('system');
  jest.mocked(settings.getThemePreference).mockResolvedValue('system');
  jest.mocked(settings.getReadingSize).mockResolvedValue('base');
  jest.mocked(settings.getReadingFont).mockResolvedValue('default');
  jest.mocked(settings.getNoteViewDefault).mockResolvedValue('auto');
  jest.mocked(settings.getAppTextSize).mockResolvedValue('base');
  jest.mocked(settings.getAppFont).mockResolvedValue('default');
});

async function renderSettings() {
  await render(
    <ThemeProvider>
      <TimeFormatProvider>
        <AppTextProvider>
          <ReadingSizeProvider>
            <SettingsScreen />
          </ReadingSizeProvider>
        </AppTextProvider>
      </TimeFormatProvider>
    </ThemeProvider>,
  );
}

describe('Settings', () => {
  it("shows times as the phone does until another format is picked", async () => {
    mockPhone.is24 = true;
    await renderSettings();
    expect(screen.getByRole('radio', { name: "Same as phone's clock" })).toBeChecked();
    expect(screen.getByText("Follows your phone's setting, like 17:30")).toBeOnTheScreen();
    expect(showTime(17 * 60 + 30)).toBe('17:30');

    await fireEvent.press(screen.getByRole('radio', { name: '12-hour' }));
    expect(settings.setTimeFormat).toHaveBeenCalledWith(expect.anything(), '12');
    expect(showTime(17 * 60 + 30)).toBe('5:30 pm');
  });

  it('applies the saved time format on start, whatever the phone does', async () => {
    jest.mocked(settings.getTimeFormat).mockResolvedValue('24');
    await renderSettings();
    await waitFor(() => expect(screen.getByRole('radio', { name: '24-hour' })).toBeChecked());
    expect(showTime(17 * 60 + 30)).toBe('17:30');
    setUses24Hour(false);
  });

  it('applies the saved theme on start and shows it picked', async () => {
    jest.mocked(settings.getThemePreference).mockResolvedValue('dark');
    await renderSettings();

    await waitFor(() => expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked());
    expect(Uniwind.setTheme).toHaveBeenCalledWith('dark');
  });

  it('switches to light and saves the choice', async () => {
    await renderSettings();
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Same as phone' })).toBeChecked());

    await fireEvent.press(screen.getByRole('radio', { name: 'Light' }));

    expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked();
    expect(Uniwind.setTheme).toHaveBeenLastCalledWith('light');
    expect(settings.setThemePreference).toHaveBeenCalledWith(expect.anything(), 'light');
  });

  it('saves a new reading font and shows it in the preview', async () => {
    await renderSettings();
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Default' })).toBeChecked());

    await fireEvent.press(screen.getByRole('radio', { name: 'Serif' }));

    expect(screen.getByRole('radio', { name: 'Serif' })).toBeChecked();
    expect(settings.setReadingFont).toHaveBeenCalledWith(expect.anything(), 'serif');
    expect(screen.getByRole('header', { name: 'Photosynthesis' })).toHaveStyle({ fontFamily: 'Georgia' });
  });

  it('shows the saved text size and saves a new one, with a preview', async () => {
    jest.mocked(settings.getReadingSize).mockResolvedValue('lg');
    await renderSettings();
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Large' })).toBeChecked());
    expect(screen.getByText('Photosynthesis')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('radio', { name: 'Extra large' }));

    expect(screen.getByRole('radio', { name: 'Extra large' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Large' })).not.toBeChecked();
    expect(settings.setReadingSize).toHaveBeenCalledWith(expect.anything(), 'xl');
  });

  it('shows how notes open and saves a new choice', async () => {
    jest.mocked(settings.getNoteViewDefault).mockResolvedValue('standard');
    await renderSettings();
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Standard' })).toBeChecked());

    await fireEvent.press(screen.getByRole('radio', { name: 'Textbook' }));

    expect(screen.getByRole('radio', { name: 'Textbook' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Automatic' })).not.toBeChecked();
    expect(settings.setNoteViewDefault).toHaveBeenCalledWith(expect.anything(), 'textbook');
  });

  it('applies the saved app text size and scales the whole app when another is picked', async () => {
    jest.mocked(settings.getAppTextSize).mockResolvedValue('lg');
    await renderSettings();
    await waitFor(() => expect(screen.getByRole('radio', { name: 'App text: Large' })).toBeChecked());
    // The mocked designed sizes are 12; Large is 1.15 times.
    expect(Uniwind.updateCSSVariables).toHaveBeenCalledWith('light', expect.objectContaining({ '--text-base': 12 * 1.15 }));

    await fireEvent.press(screen.getByRole('radio', { name: 'App text: Small' }));

    expect(screen.getByRole('radio', { name: 'App text: Small' })).toBeChecked();
    expect(settings.setAppTextSize).toHaveBeenCalledWith(expect.anything(), 'sm');
    expect(Uniwind.updateCSSVariables).toHaveBeenLastCalledWith('dark', expect.objectContaining({ '--text-xs': 12 * 0.9 }));
    // The reading size is its own setting.
    expect(screen.getByRole('radio', { name: 'Medium' })).toBeChecked();
  });

  it('saves a new app font and uses it for the screen text', async () => {
    await renderSettings();
    await waitFor(() => expect(screen.getByRole('radio', { name: 'App font: Default' })).toBeChecked());

    await fireEvent.press(screen.getByRole('radio', { name: 'App font: Mono' }));

    expect(screen.getByRole('radio', { name: 'App font: Mono' })).toBeChecked();
    expect(settings.setAppFont).toHaveBeenCalledWith(expect.anything(), 'mono');
    // The reading font stays Default, which follows the app font.
    expect(screen.getByRole('radio', { name: 'Default' })).toBeChecked();
  });
});
