// Highlighting while reading: the note's words, tapped to mark a section (first word, then last
// word) or to take a highlight off. In Mark mode a tapped word gets a mark (lib/marks.ts), a place
// to come back to from the list of marks, or loses the one it has. Each change is saved straight
// away by the screen showing it.
import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useMemo, useState } from 'react';
import { BackHandler, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, useColors } from '@/components/ui';
import { scaledText, useReadingSize } from '@/components/ui/rich-text';
import type { Note } from '@/data/types';
import { highlightLines, highlightRange, removeHighlight, type HighlightLine, type HighlightWord } from '@/lib/highlight';
import { toggleMarkAt } from '@/lib/marks';
import { noteParts, withPart, type Part, type PartKey } from '@/lib/selection';

type Mode = 'highlight' | 'mark';

export function NoteHighlighter({
  note,
  startMode = 'highlight',
  onChange,
  onDone,
}: {
  note: Note;
  /** What tapping does at first: highlight words, or mark places. */
  startMode?: Mode;
  /** The note with a highlight added or removed, to save. */
  onChange: (next: Note) => void;
  onDone: () => void;
}) {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const [mode, setMode] = useState<Mode>(startMode);
  // The first word of a section, waiting for its last word.
  const [first, setFirst] = useState<{ key: PartKey; start: number } | null>(null);
  const [history, setHistory] = useState<Note[]>([]);

  // Android back button and Escape on the web leave highlighting, not the note.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onDone();
      return true;
    });
    let onKey: ((e: KeyboardEvent) => void) | undefined;
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      onKey = (e) => {
        if (e.key === 'Escape') onDone();
      };
      document.addEventListener('keydown', onKey);
    }
    return () => {
      sub.remove();
      if (onKey) document.removeEventListener('keydown', onKey);
    };
  }, [onDone]);

  function change(part: Part, shown: string) {
    const text = part.text.slice(0, part.from) + shown;
    if (text === part.text) return;
    setHistory((h) => [...h, note]);
    onChange(withPart(note, part.key, text));
  }

  function tap(part: Part, word: HighlightWord, line: HighlightLine) {
    const shown = part.text.slice(part.from);
    if (mode === 'mark') {
      // Named after the words from the one tapped to the end of its line.
      const from = line.words.indexOf(word);
      change(part, toggleMarkAt(shown, word.start, line.words.slice(from).map((w) => w.text).join(' ')).text);
      return;
    }
    // A section can't run from one Cornell row into another: a tap elsewhere starts again.
    if (first?.key === part.key) {
      setFirst(null);
      change(part, highlightRange(shown, first.start, word.start));
    } else if (!first && word.mark) {
      change(part, removeHighlight(shown, word.start));
    } else {
      setFirst({ key: part.key, start: word.start });
    }
  }

  function undo() {
    const previous = history[history.length - 1];
    if (!previous) return;
    setHistory(history.slice(0, -1));
    setFirst(null);
    onChange(previous);
  }

  return (
    <View className="flex-1 bg-page" style={{ paddingTop: insets.top }}>
      <View className="border-b border-line bg-card px-4 py-3">
        <View className="w-full max-w-3xl self-center">
          <View className="flex-row items-center justify-between gap-3">
            <Text accessibilityRole="header" className="text-lg font-bold text-ink">
              {mode === 'mark' ? 'Mark places' : 'Highlight words'}
            </Text>
            <View className="flex-row rounded-full border border-line p-0.5" accessibilityRole="radiogroup">
              {(['highlight', 'mark'] as const).map((m) => (
                <Pressable
                  key={m}
                  onPress={() => {
                    setMode(m);
                    setFirst(null);
                  }}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: mode === m }}
                  className="flex-row items-center gap-1 rounded-full px-3 py-1.5"
                  style={mode === m ? { backgroundColor: colors.primary } : undefined}
                >
                  <Ionicons name={m === 'mark' ? 'bookmark' : 'color-wand'} size={14} color={mode === m ? colors.white : colors.muted} />
                  <Text className="text-sm font-bold" style={{ color: mode === m ? colors.white : colors.muted }}>
                    {m === 'mark' ? 'Mark' : 'Highlight'}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
          <Text accessibilityLiveRegion="polite" className="text-sm text-muted">
            {mode === 'mark'
              ? 'Tap a word to mark the place, to come back to from the list of marks. Tap a heading to mark its section. Tap a marked word to take its mark off.'
              : first
                ? 'Now tap the last word (or the same word again for just one).'
                : 'Tap the first word, then the last word. Tap a highlight to remove it.'}
          </Text>
        </View>
      </View>

      <ScrollView contentContainerClassName="w-full max-w-3xl self-center gap-5 px-5 py-4">
        {noteParts(note).map((part) => (
          <View key={String(part.key)} className="gap-1.5">
            {part.label ? <Text className="text-sm font-bold text-primary">{part.label}</Text> : null}
            <PartWords
              text={part.text.slice(part.from)}
              picked={first?.key === part.key ? first.start : null}
              onTap={(word, line) => tap(part, word, line)}
            />
          </View>
        ))}
      </ScrollView>

      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-3xl flex-row justify-between gap-2 self-center">
          <Button label="Undo" icon="arrow-undo-outline" variant="secondary" disabled={history.length === 0} onPress={undo} />
          <Button label="Done" icon="checkmark" onPress={onDone} />
        </View>
      </View>
    </View>
  );
}

function PartWords({
  text,
  picked,
  onTap,
}: {
  text: string;
  picked: number | null;
  onTap: (word: HighlightWord, line: HighlightLine) => void;
}) {
  const colors = useColors();
  const size = useReadingSize();
  const lines = useMemo(() => highlightLines(text), [text]);
  const body = `${scaledText('text-lg', size)} leading-loose text-ink`;
  // A mark shows as a bookmark: before the word it is in front of, or after a heading it ends.
  const markedBefore = (line: HighlightLine, word: HighlightWord) =>
    line.marks.some((m) => m.end <= word.start && /^[\s*_=~]*$/.test(text.slice(m.end, word.start)));
  const markedAfter = (line: HighlightLine) => {
    const last = line.words[line.words.length - 1];
    return last !== undefined && line.marks.some((m) => m.start >= last.end);
  };
  const bookmark = <Ionicons name="bookmark" size={16} color={colors.primary} />;

  return (
    <View className="gap-1">
      {lines.map((line, i) =>
        line.kind === 'blank' ? (
          <View key={i} className="h-2" />
        ) : (
          <Text key={i} className={`${body} ${line.kind === 'heading' ? 'font-bold' : ''}`}>
            {line.marker ? `${line.marker} ` : ''}
            {line.words.map((word, w) => {
              const next = line.words[w + 1];
              const chosen = picked === word.start;
              const style = chosen
                ? { backgroundColor: colors.primary, color: colors.white }
                : word.mark
                  ? { backgroundColor: colors.highlight, color: colors.highlightInk }
                  : undefined;
              // The space after a word is highlighted too when the highlight carries on.
              const joined = word.mark !== undefined && next?.mark?.open === word.mark.open;
              return (
                <Text key={word.start}>
                  {markedBefore(line, word) ? <Text>{bookmark} </Text> : null}
                  <Text
                    onPress={() => onTap(word, line)}
                    suppressHighlighting
                    accessibilityRole="button"
                    accessibilityState={{ selected: chosen || word.mark !== undefined }}
                    className={`${word.bold ? 'font-extrabold' : ''} ${word.italic ? 'italic' : ''} ${word.underline ? 'underline' : ''}`}
                    style={style}
                  >
                    {word.text}
                  </Text>
                  {next ? (
                    <Text style={joined ? { backgroundColor: colors.highlight } : undefined}>
                      {line.kind === 'row' && next.run !== word.run ? '  ' : ' '}
                    </Text>
                  ) : null}
                </Text>
              );
            })}
            {markedAfter(line) ? <Text> {bookmark}</Text> : null}
          </Text>
        ),
      )}
    </View>
  );
}
