// Highlighting while reading: the note's words, tapped to mark a section (first word, then last
// word) or to take a highlight off. Each change is saved straight away by the screen showing it.
import { useEffect, useMemo, useState } from 'react';
import { BackHandler, Platform, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, useColors } from '@/components/ui';
import { scaledText, useReadingSize } from '@/components/ui/rich-text';
import type { Note } from '@/data/types';
import { highlightLines, highlightRange, removeHighlight, type HighlightWord } from '@/lib/highlight';
import { bodyWithoutTitle } from '@/lib/notes';

type PartKey = 'body' | 'summary' | number;
/** A part of the note that can be highlighted: the text, a Cornell row's notes, or the summary. */
type Part = { key: PartKey; label?: string; text: string; from: number };

function noteParts(note: Note): Part[] {
  if (note.style !== 'cornell') {
    // A first heading that only repeats the title isn't shown; what is shown is the end of the body.
    const from = note.body.length - bodyWithoutTitle(note.body, note.title).length;
    return [{ key: 'body', text: note.body, from }];
  }
  return [
    ...note.rows.map((row, i) => ({ key: i, label: row.cue, text: row.notes, from: 0 })),
    ...(note.summary ? [{ key: 'summary' as const, label: 'Summary', text: note.summary, from: 0 }] : []),
  ];
}

function withPart(note: Note, key: PartKey, text: string): Note {
  if (key === 'body') return { ...note, body: text };
  if (key === 'summary') return { ...note, summary: text };
  return { ...note, rows: note.rows.map((row, i) => (i === key ? { ...row, notes: text } : row)) };
}

export function NoteHighlighter({
  note,
  onChange,
  onDone,
}: {
  note: Note;
  /** The note with a highlight added or removed, to save. */
  onChange: (next: Note) => void;
  onDone: () => void;
}) {
  const insets = useSafeAreaInsets();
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

  function tap(part: Part, word: HighlightWord) {
    const shown = part.text.slice(part.from);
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
          <Text accessibilityRole="header" className="text-lg font-bold text-ink">
            Highlight words
          </Text>
          <Text accessibilityLiveRegion="polite" className="text-sm text-muted">
            {first
              ? 'Now tap the last word (or the same word again for just one).'
              : 'Tap the first word, then the last word. Tap a highlight to remove it.'}
          </Text>
        </View>
      </View>

      <ScrollView contentContainerClassName="w-full max-w-3xl self-center gap-5 px-5 py-4">
        {noteParts(note).map((part) => (
          <View key={part.key} className="gap-1.5">
            {part.label ? <Text className="text-sm font-bold text-primary">{part.label}</Text> : null}
            <PartWords
              text={part.text.slice(part.from)}
              picked={first?.key === part.key ? first.start : null}
              onTap={(word) => tap(part, word)}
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
  onTap: (word: HighlightWord) => void;
}) {
  const colors = useColors();
  const size = useReadingSize();
  const lines = useMemo(() => highlightLines(text), [text]);
  const body = `${scaledText('text-lg', size)} leading-loose text-ink`;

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
                  <Text
                    onPress={() => onTap(word)}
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
          </Text>
        ),
      )}
    </View>
  );
}
