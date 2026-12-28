import type { SQLiteDatabase } from 'expo-sqlite';

import { ALL_FILTERS, savedFilters, tidyFilters, type CalendarFilter } from '@/lib/calendar';
import { readVoicePrefs, type VoicePrefs } from '@/lib/dictation';
import { SORT_OPTIONS, type SortArea, type SortOrder } from '@/lib/sort';

/** Keys of the app's small saved settings. */
export const SETTINGS = {
  welcomeSeen: 'welcome_seen',
  lastCustomAutoNext: 'last_custom_auto_next',
  noteFocusSize: 'note_focus_size',
  noteHandwriting: 'note_handwriting',
  showNotePages: 'show_note_pages',
  theme: 'theme',
  /** Times as 5:30 pm or 17:30 (lib/time-format.ts). */
  timeFormat: 'time_format',
  readingSize: 'reading_size',
  readingFont: 'reading_font',
  /** Text size for the whole app: menus, lists, buttons, headers (lib/app-text.ts). */
  appTextSize: 'app_text_size',
  /** Font for the whole app (lib/react-native-app-font.tsx). */
  appFont: 'app_font',
  lastReadNote: 'last_read_note',
  textbookPrefs: 'textbook_prefs',
  noteViewDefault: 'note_view_default',
  /** Study sounds: the last one picked and its volume, as JSON (lib/focus-sounds.ts). */
  focusSound: 'focus_sound',
  /** Pomodoro timer: the lengths picked, as JSON (lib/pomodoro.ts). */
  pomodoro: 'pomodoro',
  /** Where the floating timer and sounds pill was dragged to, as JSON (lib/study-pill.ts). */
  studyPill: 'study_pill',
  /** Favourite colours for pens, highlighter, text and fills (★ in the colour panel), newest first, as JSON. */
  inkColors: 'ink_colors',
  /** The colours used lately in the colour panel, newest first, as JSON. */
  inkRecentColors: 'ink_recent_colors',
  /**
   * Handwriting: '1' = only a digital pen writes and fingers scroll and zoom; '0' = fingers
   * write too. Unset until a pen is first used, which turns it on.
   */
  inkPenOnly: 'ink_pen_only',
  /** Whether Notes lists folders and notes apart, under headings ('0' = one list). */
  noteSections: 'note_sections',
  /** The study reminder on this device, as JSON (data/reminders.ts). */
  studyReminder: 'study_reminder',
  /** The other phone notifications wanted on this device, as JSON (data/notifications.ts). */
  notifications: 'notifications',
  /** The Notifications list's items already seen, as a JSON list of ids (data/notifications.ts). */
  inboxSeen: 'inbox_seen',
  /** The highest level seen on this device, so reaching a new one is celebrated once (components/stats/level-up.tsx). */
  xpLevelSeen: 'xp_level_seen',
  /** Study: type each answer from memory before turning the card over ('1' = on). */
  studyRecall: 'study_recall',
  /** What the Calendar hides, as JSON {hidden: [filters]} (lib/calendar.ts savedFilters; once a list of those shown). */
  calendarFilters: 'calendar_filters',
  /** Calendar reminder banners already closed on this device, as a JSON list (components/notifications/reminder-keeper.tsx). */
  reminderRingsSeen: 'reminder_rings_seen',
  /** Voice typing: the language spoken and what StudyMe AI makes of it, as JSON (lib/dictation.ts). */
  voiceTyping: 'voice_typing',
  /** The note editor's commands used last, newest first, as a JSON list of ids (lib/editor-commands.ts). */
  editorRecent: 'editor_recent_commands',
} as const;

// Screen tips are saved one key each, e.g. 'tip:study' (see components/ui/screen-tip.tsx).
// Auto-next time per deck is saved as 'autoNext:<deckId>'.
// How a note is read (standard or textbook) and its bookmarked sections: 'noteView:<noteId>',
// 'bookmarks:<noteId>'. These stay on the device.
// Learning paths: 'pathResumed:<pathId>' = the day it was last resumed (missed days before it no
// longer count towards pausing it), 'autoPaused:<pathId>' = the day it paused itself ('' = not).
type SettingKey =
  | `pathResumed:${string}`
  | `autoPaused:${string}`
  | (typeof SETTINGS)[keyof typeof SETTINGS]
  | `tip:${string}`
  | `autoNext:${string}`
  | `autoNextPause:${string}`
  | `noteView:${string}`
  | `bookmarks:${string}`
  | `layout:${ViewArea}`
  | `sort:${SortArea}`;

export async function getSetting(db: SQLiteDatabase, key: SettingKey): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
  return row?.value ?? null;
}

export async function setSetting(db: SQLiteDatabase, key: SettingKey, value: string): Promise<void> {
  await db.runAsync(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    key,
    value,
  );
}

/** Whether the welcome tour has been finished or skipped. */
export async function hasSeenWelcome(db: SQLiteDatabase): Promise<boolean> {
  return (await getSetting(db, SETTINGS.welcomeSeen)) === '1';
}

export async function markWelcomeSeen(db: SQLiteDatabase): Promise<void> {
  await setSetting(db, SETTINGS.welcomeSeen, '1');
}

/** Whether a screen tip was closed with "Got it". */
export async function isTipDismissed(db: SQLiteDatabase, tipId: string): Promise<boolean> {
  return (await getSetting(db, `tip:${tipId}`)) === '1';
}

export async function dismissTip(db: SQLiteDatabase, tipId: string): Promise<void> {
  await setSetting(db, `tip:${tipId}`, '1');
}

/** Choices for the time per card while studying; 0 = off. */
export const AUTO_NEXT_OPTIONS = [0, 10, 20, 30, 45, 60, 90, 120];
/** Limits for a custom time per card, in seconds. */
export const AUTO_NEXT_MIN = 5;
export const AUTO_NEXT_MAX = 30 * 60;

/** Seconds each card of a deck stays before study moves on by itself (0 = off). */
export async function getAutoNext(db: SQLiteDatabase, deckId: string): Promise<number> {
  const value = Number(await getSetting(db, `autoNext:${deckId}`));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export async function setAutoNext(db: SQLiteDatabase, deckId: string, seconds: number): Promise<void> {
  await setSetting(db, `autoNext:${deckId}`, String(Math.max(0, Math.round(seconds))));
}

/** Whether the countdown waits while the answer is showing (per deck; off by default). */
export async function getAutoNextPauseOnAnswer(db: SQLiteDatabase, deckId: string): Promise<boolean> {
  return (await getSetting(db, `autoNextPause:${deckId}`)) === '1';
}

export async function setAutoNextPauseOnAnswer(db: SQLiteDatabase, deckId: string, on: boolean): Promise<void> {
  await setSetting(db, `autoNextPause:${deckId}`, on ? '1' : '0');
}

/** Whether study asks you to type each answer from memory first (off by default). */
export async function getStudyRecall(db: SQLiteDatabase): Promise<boolean> {
  return (await getSetting(db, SETTINGS.studyRecall)) === '1';
}

export async function setStudyRecall(db: SQLiteDatabase, on: boolean): Promise<void> {
  await setSetting(db, SETTINGS.studyRecall, on ? '1' : '0');
}

/** What the Calendar shows: everything, until some kinds are hidden. */
export async function getCalendarFilters(db: SQLiteDatabase): Promise<CalendarFilter[]> {
  const raw = await getSetting(db, SETTINGS.calendarFilters);
  if (raw === null) return [...ALL_FILTERS];
  try {
    return tidyFilters(JSON.parse(raw));
  } catch {
    return [...ALL_FILTERS];
  }
}

export async function setCalendarFilters(db: SQLiteDatabase, filters: readonly CalendarFilter[]): Promise<void> {
  await setSetting(db, SETTINGS.calendarFilters, JSON.stringify(savedFilters(filters)));
}

/** How many closed reminder banners are remembered: enough for the last few days. */
export const REMINDER_RINGS_KEPT = 100;

/** The Calendar reminder banners closed on this device (lib/calendar-reminders.ts ringKey), oldest first. */
export async function getReminderRingsSeen(db: SQLiteDatabase): Promise<string[]> {
  const raw = await getSetting(db, SETTINGS.reminderRingsSeen);
  try {
    const value: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : [];
  } catch {
    return [];
  }
}

export async function setReminderRingsSeen(db: SQLiteDatabase, keys: string[]): Promise<void> {
  await setSetting(db, SETTINGS.reminderRingsSeen, JSON.stringify(keys.slice(-REMINDER_RINGS_KEPT)));
}

/** The last custom time per card someone typed, offered first in the picker (0 = none yet). */
export async function getLastCustomAutoNext(db: SQLiteDatabase): Promise<number> {
  const value = Number(await getSetting(db, SETTINGS.lastCustomAutoNext));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export async function setLastCustomAutoNext(db: SQLiteDatabase, seconds: number): Promise<void> {
  await setSetting(db, SETTINGS.lastCustomAutoNext, String(Math.round(seconds)));
}

/** Text sizes for reading a note in focus mode, smallest first. */
export const NOTE_FOCUS_SIZES = ['base', 'lg', 'xl'] as const;
export type NoteFocusSize = (typeof NOTE_FOCUS_SIZES)[number];

/** The text size last picked in focus mode (large by default). */
export async function getNoteFocusSize(db: SQLiteDatabase): Promise<NoteFocusSize> {
  const value = await getSetting(db, SETTINGS.noteFocusSize);
  return NOTE_FOCUS_SIZES.find((size) => size === value) ?? 'lg';
}

export async function setNoteFocusSize(db: SQLiteDatabase, size: NoteFocusSize): Promise<void> {
  await setSetting(db, SETTINGS.noteFocusSize, size);
}

/** Whether Cornell notes are shown in a handwritten font (on until turned off). */
export async function getNoteHandwriting(db: SQLiteDatabase): Promise<boolean> {
  return (await getSetting(db, SETTINGS.noteHandwriting)) !== '0';
}

export async function setNoteHandwriting(db: SQLiteDatabase, on: boolean): Promise<void> {
  await setSetting(db, SETTINGS.noteHandwriting, on ? '1' : '0');
}

/** Whether handwriting for headings and questions shows with the note's text (on until hidden). */
export async function getShowNotePages(db: SQLiteDatabase): Promise<boolean> {
  return (await getSetting(db, SETTINGS.showNotePages)) !== '0';
}

export async function setShowNotePages(db: SQLiteDatabase, on: boolean): Promise<void> {
  await setSetting(db, SETTINGS.showNotePages, on ? '1' : '0');
}

/** Light or dark colours, or follow the phone's setting. */
export const THEME_PREFERENCES = ['system', 'light', 'dark'] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];

/** The chosen theme (follows the phone by default). */
export async function getThemePreference(db: SQLiteDatabase): Promise<ThemePreference> {
  const value = await getSetting(db, SETTINGS.theme);
  return THEME_PREFERENCES.find((theme) => theme === value) ?? 'system';
}

export async function setThemePreference(db: SQLiteDatabase, theme: ThemePreference): Promise<void> {
  await setSetting(db, SETTINGS.theme, theme);
}

/** Times as 5:30 pm ('12') or 17:30 ('24'), or as the phone shows them. */
export const TIME_FORMATS = ['system', '12', '24'] as const;
export type TimeFormat = (typeof TIME_FORMATS)[number];

/** The chosen time format (follows the phone by default). */
export async function getTimeFormat(db: SQLiteDatabase): Promise<TimeFormat> {
  const value = await getSetting(db, SETTINGS.timeFormat);
  return TIME_FORMATS.find((format) => format === value) ?? 'system';
}

export async function setTimeFormat(db: SQLiteDatabase, format: TimeFormat): Promise<void> {
  await setSetting(db, SETTINGS.timeFormat, format);
}

/** Text sizes for notes and flashcards, smallest first ('base' = Medium, the default). */
export const READING_SIZES = ['sm', 'base', 'lg', 'xl'] as const;
export type ReadingSize = (typeof READING_SIZES)[number];

/** The text size for reading notes and flashcards (Medium by default). */
export async function getReadingSize(db: SQLiteDatabase): Promise<ReadingSize> {
  const value = await getSetting(db, SETTINGS.readingSize);
  return READING_SIZES.find((size) => size === value) ?? 'base';
}

export async function setReadingSize(db: SQLiteDatabase, size: ReadingSize): Promise<void> {
  await setSetting(db, SETTINGS.readingSize, size);
}

/** Font families for reading notes and flashcards ('default' = the app's usual font). */
export const READING_FONTS = ['default', 'serif', 'handwritten', 'mono'] as const;
export type ReadingFont = (typeof READING_FONTS)[number];

export async function getReadingFont(db: SQLiteDatabase): Promise<ReadingFont> {
  const value = await getSetting(db, SETTINGS.readingFont);
  return READING_FONTS.find((font) => font === value) ?? 'default';
}

export async function setReadingFont(db: SQLiteDatabase, font: ReadingFont): Promise<void> {
  await setSetting(db, SETTINGS.readingFont, font);
}

/** Text sizes for the whole app, smallest first ('base' = Default, as designed). */
export const APP_TEXT_SIZES = ['sm', 'base', 'lg', 'xl'] as const;
export type AppTextSize = (typeof APP_TEXT_SIZES)[number];

export async function getAppTextSize(db: SQLiteDatabase): Promise<AppTextSize> {
  const value = await getSetting(db, SETTINGS.appTextSize);
  return APP_TEXT_SIZES.find((size) => size === value) ?? 'base';
}

export async function setAppTextSize(db: SQLiteDatabase, size: AppTextSize): Promise<void> {
  await setSetting(db, SETTINGS.appTextSize, size);
}

/** The font for the whole app: the same choices as the reading font ('default' = the phone's own). */
export type AppFont = ReadingFont;

export async function getAppFont(db: SQLiteDatabase): Promise<AppFont> {
  const value = await getSetting(db, SETTINGS.appFont);
  return READING_FONTS.find((font) => font === value) ?? 'default';
}

export async function setAppFont(db: SQLiteDatabase, font: AppFont): Promise<void> {
  await setSetting(db, SETTINGS.appFont, font);
}

/** standard = the app's note view; textbook = typeset like a textbook (maths, numbered sections…). */
export type NoteView = 'standard' | 'textbook';

/** How this note was last chosen to be read, or null if never chosen (the app then decides). */
export async function getNoteView(db: SQLiteDatabase, noteId: string): Promise<NoteView | null> {
  const value = await getSetting(db, `noteView:${noteId}`);
  return value === 'standard' || value === 'textbook' ? value : null;
}

export async function setNoteView(db: SQLiteDatabase, noteId: string, view: NoteView): Promise<void> {
  await setSetting(db, `noteView:${noteId}`, view);
}

/** How notes open unless one was switched itself: auto = as a textbook when it has maths or textbook blocks. */
export const NOTE_VIEW_DEFAULTS = ['auto', 'standard', 'textbook'] as const;
export type NoteViewDefault = (typeof NOTE_VIEW_DEFAULTS)[number];

export async function getNoteViewDefault(db: SQLiteDatabase): Promise<NoteViewDefault> {
  const value = await getSetting(db, SETTINGS.noteViewDefault);
  return NOTE_VIEW_DEFAULTS.find((v) => v === value) ?? 'auto';
}

export async function setNoteViewDefault(db: SQLiteDatabase, value: NoteViewDefault): Promise<void> {
  await setSetting(db, SETTINGS.noteViewDefault, value);
}

/** The textbook reader's own settings (text size 0–3, column width, theme), as it saves them; null if never set. */
export async function getTextbookPrefs(db: SQLiteDatabase): Promise<unknown> {
  const value = await getSetting(db, SETTINGS.textbookPrefs);
  if (!value) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

export async function setTextbookPrefs(db: SQLiteDatabase, prefs: object): Promise<void> {
  await setSetting(db, SETTINGS.textbookPrefs, JSON.stringify(prefs));
}

/** The sections of a note bookmarked in the textbook reader (their ids, e.g. "sec-2-1"). */
export async function getNoteBookmarks(db: SQLiteDatabase, noteId: string): Promise<string[]> {
  const value = await getSetting(db, `bookmarks:${noteId}`);
  if (!value) return [];
  try {
    const ids: unknown = JSON.parse(value);
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string').slice(0, 200) : [];
  } catch {
    return [];
  }
}

export async function setNoteBookmarks(db: SQLiteDatabase, noteId: string, ids: string[]): Promise<void> {
  await setSetting(db, `bookmarks:${noteId}`, JSON.stringify(ids.slice(0, 200)));
}

/** How a list is laid out: full rows, two columns of tiles, or one line each. */
export const VIEW_LAYOUTS = ['list', 'grid', 'compact'] as const;
export type ViewLayout = (typeof VIEW_LAYOUTS)[number];
/** The lists that remember their layout: notes and folders, decks, and the cards in a deck. */
export type ViewArea = 'notes' | 'decks' | 'cards';

export async function getViewLayout(db: SQLiteDatabase, area: ViewArea): Promise<ViewLayout> {
  const value = await getSetting(db, `layout:${area}`);
  return VIEW_LAYOUTS.find((layout) => layout === value) ?? 'list';
}

export async function setViewLayout(db: SQLiteDatabase, area: ViewArea, layout: ViewLayout): Promise<void> {
  await setSetting(db, `layout:${area}`, layout);
}

/** How a list was last sorted (its first choice if never picked). */
export async function getSortOrder<A extends SortArea>(db: SQLiteDatabase, area: A): Promise<SortOrder<A>> {
  const value = await getSetting(db, `sort:${area}`);
  const options: readonly SortOrder<A>[] = SORT_OPTIONS[area];
  return options.find((order) => order === value) ?? options[0];
}

export async function setSortOrder(db: SQLiteDatabase, area: SortArea, order: SortOrder): Promise<void> {
  await setSetting(db, `sort:${area}`, order);
}

export async function getNoteSections(db: SQLiteDatabase): Promise<boolean> {
  return (await getSetting(db, SETTINGS.noteSections)) !== '0';
}

export async function setNoteSections(db: SQLiteDatabase, on: boolean): Promise<void> {
  await setSetting(db, SETTINGS.noteSections, on ? '1' : '0');
}

/** Shows every screen tip again. */
export async function resetTips(db: SQLiteDatabase): Promise<void> {
  await db.runAsync("DELETE FROM settings WHERE key LIKE 'tip:%'");
}

/** Voice typing's language and what StudyMe AI makes of it, as last picked on this device. */
export async function getVoicePrefs(db: SQLiteDatabase): Promise<VoicePrefs> {
  return readVoicePrefs(await getSetting(db, SETTINGS.voiceTyping));
}

export async function setVoicePrefs(db: SQLiteDatabase, prefs: VoicePrefs): Promise<void> {
  await setSetting(db, SETTINGS.voiceTyping, JSON.stringify(prefs));
}
