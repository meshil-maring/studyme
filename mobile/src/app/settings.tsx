import { router } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { Icon, type IconName, useColors } from '@/components/ui';
import { RichText } from '@/components/ui/rich-text';
import {
  getNoteViewDefault,
  setNoteViewDefault,
  type AppTextSize,
  type NoteViewDefault,
  type ReadingFont,
  type ReadingSize,
  type ThemePreference,
  type TimeFormat,
} from '@/data/settings';
import { PHONE_FONT } from '@/lib/react-native-app-font';
import { useOptionalAccount } from '@/providers/account-context';
import { useAppTextSetting } from '@/providers/app-text';
import { FONT_FAMILIES, useReadingSizeSetting } from '@/providers/reading-size';
import { useThemePreference } from '@/providers/theme';
import { useTimeFormat } from '@/providers/time-format';

import { inkCanvasAvailable } from '../../modules/ink-canvas';

const THEMES: { value: ThemePreference; icon: IconName; title: string; subtitle: string }[] = [
  { value: 'system', icon: 'phone-portrait-outline', title: 'Same as phone', subtitle: "Follows your phone's light or dark mode" },
  { value: 'light', icon: 'sunny-outline', title: 'Light', subtitle: 'Dark text on a light background' },
  { value: 'dark', icon: 'moon-outline', title: 'Dark', subtitle: 'Light text on a dark background, easier at night' },
];

const NOTE_VIEWS: { value: NoteViewDefault; icon: IconName; title: string; subtitle: string }[] = [
  { value: 'auto', icon: 'sparkles-outline', title: 'Automatic', subtitle: 'As a textbook when the note has maths, definitions or exercises' },
  { value: 'standard', icon: 'document-text-outline', title: 'Standard', subtitle: 'The usual note view' },
  { value: 'textbook', icon: 'school-outline', title: 'Textbook', subtitle: 'Numbered sections, typeset maths, contents' },
];

/** The text size choices; the "A" on each grows with the size. */
const TEXT_SIZES: { value: ReadingSize; label: string; glyph: string }[] = [
  { value: 'sm', label: 'Small', glyph: 'text-sm' },
  { value: 'base', label: 'Medium', glyph: 'text-lg' },
  { value: 'lg', label: 'Large', glyph: 'text-2xl' },
  { value: 'xl', label: 'Extra large', glyph: 'text-3xl' },
];

/** The whole app's text size choices; "Default" is the size the app was designed at. */
const APP_TEXT_SIZES: { value: AppTextSize; label: string; glyph: string }[] = [
  { value: 'sm', label: 'Small', glyph: 'text-sm' },
  { value: 'base', label: 'Default', glyph: 'text-lg' },
  { value: 'lg', label: 'Large', glyph: 'text-2xl' },
  { value: 'xl', label: 'Extra large', glyph: 'text-3xl' },
];

/** The font choices; each "Ag" is drawn in its own font. */
const FONTS: { value: ReadingFont; label: string }[] = [
  { value: 'default', label: 'Default' },
  { value: 'serif', label: 'Serif' },
  { value: 'handwritten', label: 'Handwritten' },
  { value: 'mono', label: 'Mono' },
];

const PREVIEW = '## Photosynthesis\nPlants turn **light**, water and carbon dioxide into sugar and oxygen.';

/** URL: /settings — how the app looks. */
export default function SettingsScreen() {
  return (
    <ScrollView className="flex-1 bg-page" contentContainerClassName="w-full max-w-xl self-center p-5 gap-6">
      <AccountSection />
      <ThemeSection />
      <TimeFormatSection />
      <AppTextSection />
      <TextSizeSection />
      <FontSection />
      <NoteViewSection />
      {inkCanvasAvailable ? <NativeInkTestSection /> : null}
    </ScrollView>
  );
}

function SectionTitle({ children }: { children: string }) {
  return <Text className="px-1 text-xs font-bold uppercase tracking-wider text-muted">{children}</Text>;
}

/** The account's own settings: profile, security, privacy and account management (app/account/*). */
function AccountSection() {
  const colors = useColors();
  const account = useOptionalAccount();
  const signedIn = Boolean(account?.user);
  return (
    <View className="gap-2">
      <SectionTitle>Account</SectionTitle>
      <Pressable
        onPress={() => router.push('/account')}
        accessibilityRole="button"
        accessibilityLabel="Account"
        className="flex-row items-center gap-4 rounded-3xl bg-surface p-4 active:bg-line"
      >
        <View className="h-11 w-11 items-center justify-center rounded-xl bg-card">
          <Icon name="person-circle-outline" size={22} color={colors.primary} />
        </View>
        <View className="flex-1">
          <Text className="text-base font-bold text-ink">{signedIn ? account?.user?.name || 'Your account' : 'Sign in'}</Text>
          <Text className="text-sm text-muted">
            {signedIn ? 'Profile, security, privacy and account management' : 'Back up and sync your decks and notes'}
          </Text>
        </View>
        <Icon name="chevron-forward" size={18} color={colors.faint} />
      </Pressable>
    </View>
  );
}

/**
 * Only in builds that have the native handwriting page (the proof of concept in
 * docs/handwriting): opens its test screen.
 */
function NativeInkTestSection() {
  const colors = useColors();
  return (
    <View className="gap-2">
      <SectionTitle>Testing</SectionTitle>
      <Pressable
        onPress={() => router.push('/dev/ink-poc')}
        accessibilityRole="button"
        accessibilityLabel="Native ink test"
        className="flex-row items-center gap-4 rounded-3xl bg-surface p-4 active:bg-line"
      >
        <View className="h-11 w-11 items-center justify-center rounded-xl bg-card">
          <Icon name="brush-outline" size={22} color={colors.primary} />
        </View>
        <View className="flex-1">
          <Text className="text-base font-bold text-ink">Native ink test</Text>
          <Text className="text-sm text-muted">The handwriting page drawn natively, to try out (nothing is saved)</Text>
        </View>
        <Icon name="chevron-forward" size={18} color={colors.faint} />
      </Pressable>
    </View>
  );
}

function ThemeSection() {
  const { preference, setPreference } = useThemePreference();
  return (
    <View className="gap-2">
      <SectionTitle>Appearance</SectionTitle>
      <Choices label="Theme" options={THEMES} value={preference} onChange={(v) => void setPreference(v)} />
    </View>
  );
}

/** Every time the app shows, and the clock that sets one. */
function TimeFormatSection() {
  const { preference, setPreference, phone24 } = useTimeFormat();
  const options: { value: TimeFormat; icon: IconName; title: string; subtitle: string }[] = [
    { value: 'system', icon: 'phone-portrait-outline', title: "Same as phone's clock", subtitle: `Follows your phone's setting, like ${phone24 ? '17:30' : '5:30 pm'}` },
    { value: '12', icon: 'time-outline', title: '12-hour', subtitle: '5:30 pm' },
    { value: '24', icon: 'time-outline', title: '24-hour', subtitle: '17:30' },
  ];
  return (
    <View className="gap-2">
      <SectionTitle>Time format</SectionTitle>
      <Choices label="Time format" options={options} value={preference} onChange={(v) => void setPreference(v)} />
    </View>
  );
}

/** How notes open; each note can still be switched with the Textbook button at its top. */
function NoteViewSection() {
  const db = useSQLiteContext();
  const [value, setValue] = useState<NoteViewDefault>('auto');
  useEffect(() => {
    getNoteViewDefault(db)
      .then(setValue)
      .catch(() => {});
  }, [db]);
  const change = (next: NoteViewDefault) => {
    setValue(next);
    void setNoteViewDefault(db, next);
  };
  return (
    <View className="gap-2">
      <SectionTitle>Notes open as</SectionTitle>
      <Choices label="Notes open as" options={NOTE_VIEWS} value={value} onChange={change} />
      <Text className="px-1 text-sm text-muted">Switch any note with the Textbook button at its top; it remembers.</Text>
    </View>
  );
}

/** One choice from a list, as rows with an icon, a title and a radio button. */
function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; icon: IconName; title: string; subtitle: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const colors = useColors();
  return (
    <View className="overflow-hidden rounded-3xl bg-surface" accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((option, i) => {
        const selected = value === option.value;
        return (
          <Pressable
            key={option.value}
            onPress={() => onChange(option.value)}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={option.title}
            className={`flex-row items-center gap-4 p-4 active:bg-line ${i > 0 ? 'border-t border-line' : ''}`}
          >
            <View
              className={`h-11 w-11 items-center justify-center rounded-xl ${selected ? 'bg-primary' : 'bg-card'}`}
            >
              <Icon name={option.icon} size={22} color={selected ? colors.white : colors.muted} />
            </View>
            <View className="flex-1">
              <Text className="text-base font-bold text-ink">{option.title}</Text>
              <Text className="text-sm text-muted">{option.subtitle}</Text>
            </View>
            <Icon
              name={selected ? 'radio-button-on' : 'radio-button-off'}
              size={24}
              color={selected ? colors.primary : colors.faint}
            />
          </Pressable>
        );
      })}
    </View>
  );
}

/** The whole app's text: its size (text grows, the layout stays) and its font. */
function AppTextSection() {
  const { size, setSize, font, setFont } = useAppTextSetting();
  return (
    <View className="gap-2">
      <SectionTitle>App text</SectionTitle>
      <View className="gap-4 rounded-3xl bg-surface p-4">
        <Text className="text-sm text-muted">
          For the whole app: menus, lists, buttons and titles. Notes and flashcards follow the reading settings below.
        </Text>
        <Text className="px-1 text-sm font-bold text-ink">Size</Text>
        <Chips
          label="App text size"
          itemLabel="App text"
          options={APP_TEXT_SIZES.map((o) => ({ ...o, sample: 'A' }))}
          value={size}
          onChange={(v) => void setSize(v)}
        />
        <Text className="px-1 text-sm font-bold text-ink">Font</Text>
        <Chips
          label="App font"
          itemLabel="App font"
          options={FONTS.map((o) => ({
            ...o,
            sample: 'Ag',
            glyph: 'text-2xl',
            // Default shows the phone's own font (unnamed, it would take the app font).
            fontFamily: FONT_FAMILIES[o.value] ?? PHONE_FONT,
          }))}
          value={font}
          onChange={(v) => void setFont(v)}
        />
      </View>
    </View>
  );
}

function FontSection() {
  const { font, setFont } = useReadingSizeSetting();
  return (
    <View className="gap-2">
      <SectionTitle>Reading font</SectionTitle>
      <View className="gap-4 rounded-3xl bg-surface p-4">
        <Text className="text-sm text-muted">
          For reading notes and flashcards; the preview above shows it. Default follows the app font. The textbook view
          keeps its own fonts, and Cornell notes stay handwritten until you choose “Use normal font” in their ⋮ menu.
        </Text>
        <Chips
          label="Reading font"
          options={FONTS.map((o) => ({ ...o, sample: 'Ag', glyph: 'text-2xl', fontFamily: FONT_FAMILIES[o.value] }))}
          value={font}
          onChange={(v) => void setFont(v)}
        />
      </View>
    </View>
  );
}

function TextSizeSection() {
  const { size, setSize } = useReadingSizeSetting();
  return (
    <View className="gap-2">
      <SectionTitle>Reading text size</SectionTitle>
      <View className="gap-4 rounded-3xl bg-surface p-4">
        <Text className="text-sm text-muted">For reading notes and flashcards. Focus mode has its own A− / A+ buttons.</Text>
        <Chips
          label="Text size"
          options={TEXT_SIZES.map((o) => ({ ...o, sample: 'A' }))}
          value={size}
          onChange={(v) => void setSize(v)}
        />
        {/* Uses the picked size, so the change shows straight away. */}
        <View className="rounded-2xl border border-line bg-card p-4" accessibilityLabel="Preview">
          <RichText text={PREVIEW} />
        </View>
      </View>
    </View>
  );
}

/**
 * One choice from a row of tiles, each showing a sample ("A", "Ag") in its size or font.
 * itemLabel, when given, goes before each choice's name for screen readers ("App font: Serif").
 */
function Chips<T extends string>({
  label,
  itemLabel,
  options,
  value,
  onChange,
}: {
  label: string;
  itemLabel?: string;
  options: { value: T; label: string; sample: string; glyph: string; fontFamily?: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View className="flex-row gap-2" accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((option) => {
        const selected = value === option.value;
        return (
          <Pressable
            key={option.value}
            onPress={() => onChange(option.value)}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={itemLabel ? `${itemLabel}: ${option.label}` : option.label}
            className={`flex-1 items-center justify-end gap-1 rounded-2xl border px-1 py-3 ${
              selected ? 'border-primary bg-primary-soft' : 'border-line bg-card active:bg-line'
            }`}
          >
            <Text
              className={`${option.glyph} ${option.sample === 'A' ? 'font-extrabold' : ''} ${
                selected ? 'text-primary' : 'text-ink'
              }`}
              style={option.fontFamily ? { fontFamily: option.fontFamily } : undefined}
            >
              {option.sample}
            </Text>
            <Text
              className={`text-center text-xs font-semibold ${selected ? 'text-primary' : 'text-muted'}`}
              numberOfLines={1}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
