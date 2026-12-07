// Voice typing: what the phone or browser heard, turned into text for the box it was spoken into.
// Plain helpers with no React or native modules: services/speech.ts finds the recognizer,
// hooks/use-dictation.ts runs it, and components/ui/voice-input.tsx is the microphone and its sheet.
import type { Edit, Selection } from '@/lib/rich-text';

/** What a box holds: one line (a title, a flashcard question), some text, or a study note. */
export type VoiceField = 'line' | 'text' | 'note';

/**
 * What StudyMe AI makes of what was said: nothing (the words as heard), tidied up (punctuation,
 * misheard words), or a study note (only in a note). Any of them can be written in another language.
 */
export type VoiceStyle = 'words' | 'tidy' | 'notes';

export const VOICE_STYLES: { style: VoiceStyle; label: string; hint: string }[] = [
  { style: 'words', label: 'My words', hint: 'Just as you said them' },
  { style: 'tidy', label: 'Tidied up', hint: 'Punctuation and misheard words fixed' },
  { style: 'notes', label: 'Study notes', hint: 'Headings and bullet points' },
];

/** The styles a box offers: study notes only go in a note. */
export function stylesFor(field: VoiceField) {
  return VOICE_STYLES.filter((s) => s.style !== 'notes' || field === 'note');
}

/** A saved style that a box doesn't offer becomes the nearest one it does. */
export function fitStyle(style: VoiceStyle, field: VoiceField): VoiceStyle {
  return style === 'notes' && field !== 'note' ? 'tidy' : style;
}

// --- Languages -----------------------------------------------------------------------------------

/** A language to speak in: its tag as Android, iPhones and browsers name it, and its name. */
export type SpeechLanguage = { tag: string; name: string };

/** English first (US is the fallback), then the rest A to Z. Recognizers don't all know every one. */
export const SPEECH_LANGUAGES: SpeechLanguage[] = [
  { tag: 'en-US', name: 'English (US)' },
  { tag: 'en-GB', name: 'English (UK)' },
  { tag: 'en-IN', name: 'English (India)' },
  { tag: 'en-AU', name: 'English (Australia)' },
  { tag: 'ar-SA', name: 'Arabic' },
  { tag: 'as-IN', name: 'Assamese' },
  { tag: 'bn-IN', name: 'Bengali' },
  { tag: 'zh-CN', name: 'Chinese (simplified)' },
  { tag: 'zh-TW', name: 'Chinese (traditional)' },
  { tag: 'nl-NL', name: 'Dutch' },
  { tag: 'fil-PH', name: 'Filipino' },
  { tag: 'fr-FR', name: 'French' },
  { tag: 'de-DE', name: 'German' },
  { tag: 'el-GR', name: 'Greek' },
  { tag: 'gu-IN', name: 'Gujarati' },
  { tag: 'he-IL', name: 'Hebrew' },
  { tag: 'hi-IN', name: 'Hindi' },
  { tag: 'id-ID', name: 'Indonesian' },
  { tag: 'it-IT', name: 'Italian' },
  { tag: 'ja-JP', name: 'Japanese' },
  { tag: 'kn-IN', name: 'Kannada' },
  { tag: 'ko-KR', name: 'Korean' },
  { tag: 'ms-MY', name: 'Malay' },
  { tag: 'ml-IN', name: 'Malayalam' },
  { tag: 'mr-IN', name: 'Marathi' },
  { tag: 'ne-NP', name: 'Nepali' },
  { tag: 'or-IN', name: 'Odia' },
  { tag: 'fa-IR', name: 'Persian' },
  { tag: 'pl-PL', name: 'Polish' },
  { tag: 'pt-BR', name: 'Portuguese (Brazil)' },
  { tag: 'pt-PT', name: 'Portuguese (Portugal)' },
  { tag: 'pa-IN', name: 'Punjabi' },
  { tag: 'ru-RU', name: 'Russian' },
  { tag: 'es-ES', name: 'Spanish (Spain)' },
  { tag: 'es-MX', name: 'Spanish (Mexico)' },
  { tag: 'sw-KE', name: 'Swahili' },
  { tag: 'sv-SE', name: 'Swedish' },
  { tag: 'ta-IN', name: 'Tamil' },
  { tag: 'te-IN', name: 'Telugu' },
  { tag: 'th-TH', name: 'Thai' },
  { tag: 'tr-TR', name: 'Turkish' },
  { tag: 'uk-UA', name: 'Ukrainian' },
  { tag: 'ur-PK', name: 'Urdu' },
  { tag: 'vi-VN', name: 'Vietnamese' },
];

/** Languages StudyMe AI can write what was said in ("Write in"). */
export const WRITE_LANGUAGES: string[] = [
  'English',
  ...new Set(
    SPEECH_LANGUAGES.filter((l) => !l.tag.startsWith('en-')).map((l) => l.name.replace(/ \((Brazil|Portugal|Spain|Mexico)\)$/, '')),
  ),
];

/** The language to speak in when none was picked: the phone's (or browser's), else US English. */
export function defaultSpeechLanguage(locale: string | null | undefined): string {
  const wanted = (locale ?? '').replace(/_/g, '-').toLowerCase();
  const exact = SPEECH_LANGUAGES.find((l) => l.tag.toLowerCase() === wanted);
  if (exact) return exact.tag;
  const base = wanted.split('-')[0];
  return SPEECH_LANGUAGES.find((l) => l.tag.toLowerCase().split('-')[0] === base)?.tag ?? 'en-US';
}

export function languageName(tag: string): string {
  return SPEECH_LANGUAGES.find((l) => l.tag === tag)?.name ?? tag;
}

/** Whether writing in `to` is just the language spoken ("English" for English (India)). */
export function sameLanguage(tag: string, to: string): boolean {
  const name = languageName(tag);
  return to === name || to === name.replace(/\s*\(.*\)$/, '');
}

// --- What was heard ------------------------------------------------------------------------------

/** What has been heard: the parts the recognizer has finished with, and the part it is still working out. */
export type Heard = { done: string; live: string };
export const NOTHING_HEARD: Heard = { done: '', live: '' };

const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean);
const bare = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const joinWords = (a: string, b: string) => [a, b].filter(Boolean).join(' ');

/**
 * Adds a result from the recognizer. Each finished part goes after the ones before; the part still
 * being heard is replaced each time. Some recognizers (Chrome on Android) start each new part with
 * everything already finished, so that repeat is dropped.
 */
export function addHeard(heard: Heard, transcript: string, isFinal: boolean): Heard {
  const fresh = withoutRepeat(heard.done, transcript.trim());
  return isFinal ? { done: joinWords(heard.done, fresh), live: '' } : { done: heard.done, live: fresh };
}

function withoutRepeat(done: string, text: string): string {
  const before = wordsOf(done);
  const now = wordsOf(text);
  if (before.length === 0 || now.length < before.length) return text;
  return before.every((word, i) => bare(word) === bare(now[i])) ? now.slice(before.length).join(' ') : text;
}

/** All that was heard, the finished parts and the one still being worked out. */
export function heardText(heard: Heard): string {
  return joinWords(heard.done, heard.live);
}

/** Said as words, written as marks. A sentence's end makes the next word start with a capital. */
const SPOKEN_MARKS: { said: string[]; mark: string; ends: boolean }[] = [
  { said: ['new', 'paragraph'], mark: '\n\n', ends: true },
  { said: ['new', 'line'], mark: '\n', ends: true },
  { said: ['full', 'stop'], mark: '.', ends: true },
  { said: ['question', 'mark'], mark: '?', ends: true },
  { said: ['exclamation', 'mark'], mark: '!', ends: true },
  { said: ['exclamation', 'point'], mark: '!', ends: true },
  { said: ['comma'], mark: ',', ends: false },
];
const MIGHT_HAVE_MARKS = /\b(comma|stop|line|paragraph|mark|point)\b/i;

/**
 * In English, "comma", "full stop", "question mark", "exclamation mark", "new line" and "new
 * paragraph" become what they say. ("Period" stays a word: it's in too many science notes.)
 */
export function spokenPunctuation(text: string, tag: string): string {
  if (!/^en(-|$)/i.test(tag) || !MIGHT_HAVE_MARKS.test(text)) return text;
  const words = wordsOf(text);
  let out = '';
  let capital = false;
  for (let i = 0; i < words.length; ) {
    const command = SPOKEN_MARKS.find(({ said }) => said.every((word, j) => bare(words[i + j] ?? '') === word));
    if (command) {
      out = out.replace(/[ \t]+$/, '') + command.mark;
      capital ||= command.ends;
      i += command.said.length;
      continue;
    }
    if (out && !out.endsWith('\n')) out += ' ';
    out += capital ? words[i].replace(/^\p{Ll}/u, (c) => c.toUpperCase()) : words[i];
    capital = false;
    i += 1;
  }
  return out;
}

// --- Putting it in the box -----------------------------------------------------------------------

/** Whether text written after `before` starts a sentence: at the start, after . ! ? or a new line, or a heading or bullet mark. */
function startsSentence(before: string): boolean {
  const text = before.replace(/[ \t]+$/, '');
  return text === '' || /[.!?\n]$/.test(text) || /(^|\n)[ \t]*(#{1,4}|[-*•]|\d+[.)])$/.test(text);
}

/**
 * Puts spoken words into a box's text where the cursor was (in place of any selected text), or at
 * the end: a space or new paragraph apart from the text around them, with a capital letter when
 * they start a sentence. A one-line box gets them on one line. The cursor goes after the words.
 */
export function insertSpoken(value: string, at: Selection | null, spoken: string, field: VoiceField): Edit {
  let words = (field === 'line' ? spoken.replace(/\s+/g, ' ') : spoken).trim();
  const start = Math.max(0, Math.min(at?.start ?? value.length, value.length));
  const end = Math.max(start, Math.min(at?.end ?? value.length, value.length));
  if (!words) return { text: value, selection: { start: end, end } };

  const before = value.slice(0, start);
  const after = value.slice(end);
  if (startsSentence(before)) words = words.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
  // Several lines (study notes) go in as paragraphs of their own.
  const block = words.includes('\n');

  let lead = '';
  if (before.trim()) {
    if (block) lead = /\n[ \t]*\n[ \t]*$/.test(before) ? '' : /\n[ \t]*$/.test(before) ? '\n' : '\n\n';
    else lead = /\s$/.test(before) ? '' : ' ';
  }
  let trail = '';
  if (after.trim()) {
    if (block) trail = /^[ \t]*\n[ \t]*\n/.test(after) ? '' : /^[ \t]*\n/.test(after) ? '\n' : '\n\n';
    else trail = /^[\s.,;:!?)\]]/.test(after) ? '' : ' ';
  }

  const cursor = before.length + lead.length + words.length;
  return { text: before + lead + words + trail + after, selection: { start: cursor, end: cursor } };
}

/** Spoken words added at the end of a box's text (for boxes that don't keep track of the cursor). */
export function appendSpoken(value: string, spoken: string, field: VoiceField): string {
  return insertSpoken(value, null, spoken, field).text;
}

// --- StudyMe AI ----------------------------------------------------------------------------------

/** Whether StudyMe AI has anything to do: a style other than the words as heard, or another language. */
export function needsAi(style: VoiceStyle, to: string | null): boolean {
  return style !== 'words' || to !== null;
}

/** The button that asks StudyMe AI, e.g. "Tidy up" or "Translate into English". */
export function aiActionLabel(style: VoiceStyle, to: string | null): string {
  if (style === 'notes') return to ? `Make notes in ${to}` : 'Make notes';
  if (style === 'tidy') return to ? `Tidy up in ${to}` : 'Tidy up';
  return `Translate into ${to ?? 'another language'}`;
}

/** What StudyMe AI did, over its result: "Tidied up", "Translated into English". */
export function aiResultLabel(style: VoiceStyle, to: string | null): string {
  if (style === 'words') return `Translated into ${to ?? 'another language'}`;
  const done = style === 'notes' ? 'Made into study notes' : 'Tidied up';
  return to ? `${done}, in ${to}` : done;
}

// --- Choices kept on the device ------------------------------------------------------------------

/** The language spoken (null = the phone's), and what StudyMe AI should make of it. */
export type VoicePrefs = { lang: string | null; style: VoiceStyle; to: string | null };
export const DEFAULT_VOICE_PREFS: VoicePrefs = { lang: null, style: 'words', to: null };

/** Saved choices, or the defaults for anything missing or no longer offered. */
export function readVoicePrefs(saved: string | null): VoicePrefs {
  if (!saved) return DEFAULT_VOICE_PREFS;
  try {
    const value = JSON.parse(saved) as Partial<Record<keyof VoicePrefs, unknown>>;
    return {
      lang: SPEECH_LANGUAGES.some((l) => l.tag === value.lang) ? (value.lang as string) : null,
      style: VOICE_STYLES.some((s) => s.style === value.style) ? (value.style as VoiceStyle) : 'words',
      to: typeof value.to === 'string' && WRITE_LANGUAGES.includes(value.to) ? value.to : null,
    };
  } catch {
    return DEFAULT_VOICE_PREFS;
  }
}

// --- When it doesn't work ------------------------------------------------------------------------

/** Why voice typing can't go on; each has a message (problemMessage). */
export type VoiceProblem =
  /** A phone app built before voice typing: an update can't add the recognizer, a new version can. */
  | 'update'
  /** A browser without speech recognition (Firefox). */
  | 'browser'
  /** No speech service on this phone, or it's turned off. */
  | 'unavailable'
  /** The microphone wasn't allowed. */
  | 'denied'
  /** It wasn't allowed and the phone won't ask again: only its settings can allow it. */
  | 'blocked'
  | 'language'
  | 'network'
  /** The microphone couldn't be used. */
  | 'mic'
  | 'busy'
  | 'failed';

export const NOT_HEARD = 'Didn’t catch that. Tap the microphone and speak again.';
const INTERRUPTED = 'Voice typing stopped because something else used the microphone. Tap the microphone to carry on.';

/** What a recognizer's error code means here: a problem, a hint to carry on, or nothing (stopped on purpose). */
export function readSpeechError(code: string): { problem: VoiceProblem } | { hint: string } | null {
  switch (code) {
    case 'aborted':
      return null;
    case 'no-speech':
    case 'speech-timeout':
      return { hint: NOT_HEARD };
    case 'interrupted':
      return { hint: INTERRUPTED };
    case 'not-allowed':
      return { problem: 'denied' };
    case 'service-not-allowed':
      return { problem: 'unavailable' };
    case 'language-not-supported':
      return { problem: 'language' };
    case 'network':
      return { problem: 'network' };
    case 'audio-capture':
      return { problem: 'mic' };
    case 'busy':
    case 'too-many-requests':
      return { problem: 'busy' };
    default:
      return { problem: 'failed' };
  }
}

export function problemMessage(problem: VoiceProblem, { web, language }: { web: boolean; language: string }): string {
  switch (problem) {
    case 'update':
      return 'Voice typing needs the newest version of StudyMeAI. Update the app, then try again.';
    case 'browser':
      return 'This browser can’t turn speech into text. Voice typing works in Chrome, Edge and Safari.';
    case 'unavailable':
      return web
        ? 'This browser’s voice typing isn’t working. Try Chrome, Edge or Safari.'
        : 'Speech recognition isn’t available on this phone. On Android, check that the Google app or Google’s Speech Recognition & Synthesis is installed and turned on. On an iPhone, turn on Siri & Dictation in Settings.';
    case 'denied':
      return web
        ? 'Allow this site to use your microphone (the icon in the address bar), then try again.'
        : 'StudyMeAI needs the microphone to hear you. Tap the microphone and allow it.';
    case 'blocked':
      return 'Allow StudyMeAI to use the microphone (and speech recognition, on an iPhone) in your phone’s settings, then try again.';
    case 'language':
      return `Voice typing can’t hear ${language} on this ${web ? 'browser' : 'phone'} yet. Pick another language.`;
    case 'network':
      return web
        ? 'Your browser couldn’t reach its speech service. Check your internet connection, or try Chrome, Edge or Safari.'
        : 'Voice typing needs an internet connection on this phone. Check yours and try again.';
    case 'mic':
      return 'Couldn’t use the microphone. Close other apps that might be using it, then try again.';
    case 'busy':
      return 'Voice typing is busy. Try again in a moment.';
    case 'failed':
      return 'Voice typing stopped. Tap the microphone to try again.';
  }
}
