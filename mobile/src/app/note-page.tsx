import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { InkCanvas, useFullScreen, useInkEditor, useInkSheets } from '@/components/notes/handwriting';
import { InkToolbar, InkTray } from '@/components/notes/ink-toolbar';
import { useNativeInk } from '@/components/notes/native-ink-canvas';
import { useHideStudyPill } from '@/components/study/study-pill';
import { usePageScroll } from '@/components/notes/ink-zoom';
import { textbookBody } from '@/components/notes/textbook-note';
import { Icon, IconButton, useColors } from '@/components/ui';
import { getNote } from '@/data/notes';
import { getNotePage, isOriginalPage, saveNotePage } from '@/data/note-pages';
import type { Note } from '@/data/types';
import { confirm } from '@/lib/confirm';
import { emptyInk, serializeSheets, type Ink } from '@/lib/ink';
import { buildTextbook, notePages, parseChapterTitle } from '@/lib/textbook';

/** Writing is saved this long after the pen stops. */
const SAVE_AFTER_MS = 700;

/**
 * A handwriting page for one heading or question of a note (tap "1 Learning objectives" in the
 * textbook view). URL: /note-page?noteId=…&page=…&title=… Saves as you write; Previous / Next
 * go to the pages of the headings and questions around it. The page a typed-out note's own handwriting
 * is kept on has Delete in its header, for when the typed text is all that's needed.
 */
export default function NotePageScreen() {
  // Out of the way of the pen.
  useHideStudyPill();
  const insets = useSafeAreaInsets();
  const db = useSQLiteContext();
  const { noteId, page, title } = useLocalSearchParams<{ noteId: string; page: string; title?: string }>();
  // Android's native page where the build has it (see native-ink-canvas.tsx).
  const editor = useNativeInk(useInkEditor());
  const { ref: scrollRef, onScroll, pageScroll } = usePageScroll();
  const sheets = useInkSheets(editor);
  const loadSheets = sheets.load;
  const fullScreen = useFullScreen();
  const full = fullScreen.on;
  const [note, setNote] = useState<Note | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saved, setSaved] = useState(true);

  // What was last saved, and what is on the page now, so leaving the screen can save the rest.
  const lastSaved = useRef('');
  const latest = useRef<{ sheets: Ink[]; title: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [n, saved] = await Promise.all([getNote(db, noteId), getNotePage(db, noteId, page)]);
      if (cancelled) return;
      const start = saved ?? [emptyInk()];
      loadSheets(start);
      lastSaved.current = serializeSheets(start);
      setNote(n);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [db, noteId, page, loadSheets]);

  // The note's headings and questions, in order, for Previous / Next.
  const siblings = useMemo(() => {
    if (!note) return [];
    return notePages(buildTextbook(textbookBody(note), { chapter: parseChapterTitle(note.title).number }));
  }, [note]);
  const index = siblings.findIndex((s) => s.page === page);
  const here = index >= 0 ? siblings[index] : null;
  const heading = here?.title ?? title ?? 'Notes';
  const previous = index > 0 ? siblings[index - 1] : null;
  const next = index >= 0 && index < siblings.length - 1 ? siblings[index + 1] : null;

  // Save a moment after each change, and whatever is left when leaving.
  const all = sheets.all;
  const text = serializeSheets(all);
  useEffect(() => {
    if (!loaded) return;
    latest.current = { sheets: all, title: heading };
    if (text === lastSaved.current) return;
    setSaved(false);
    const timer = setTimeout(() => {
      lastSaved.current = text;
      void saveNotePage(db, noteId, page, heading, all).then(() => setSaved(true));
    }, SAVE_AFTER_MS);
    return () => clearTimeout(timer);
    // `all` changes whenever `text` does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, loaded, db, noteId, page, heading]);

  // On blur, not only on unmount: going back focuses the note (which reads the writing)
  // before this screen is unmounted.
  useFocusEffect(
    useCallback(
      () => () => {
        const now = latest.current;
        if (!now) return;
        const text = serializeSheets(now.sheets);
        if (text === lastSaved.current) return;
        lastSaved.current = text;
        void saveNotePage(db, noteId, page, now.title, now.sheets).then(() => setSaved(true));
      },
      [db, noteId, page],
    ),
  );

  async function deleteOriginal() {
    const sure = await confirm(
      'Delete this handwriting?',
      `"${heading}" will be taken off this note for good. What's typed in the note stays.`,
    );
    if (!sure) return;
    // Emptied on the screen too, so leaving it doesn't save the writing again.
    loadSheets([emptyInk()]);
    await saveNotePage(db, noteId, page, heading, [emptyInk()]);
    router.back();
  }

  const go = (to: { page: string; title: string }) =>
    router.replace({ pathname: '/note-page', params: { noteId, page: to.page, title: to.title } });

  const headingBlock = (
    <View className="gap-0.5 px-1">
      {note ? (
        <Text className="text-xs font-bold uppercase tracking-wider text-muted" numberOfLines={1}>
          {note.title}
        </Text>
      ) : null}
      <Text accessibilityRole="header" className="text-xl font-extrabold text-ink" numberOfLines={3}>
        {heading}
      </Text>
    </View>
  );
  const savedLine = (
    <Text className="text-center text-xs text-muted" accessibilityLiveRegion="polite">
      {saved ? 'Saved' : 'Saving…'}
    </Text>
  );
  const trayBottom = full || !(previous || next) ? Math.max(insets.bottom, 8) + 8 : 12;

  return (
    <View className="flex-1 bg-page" style={full ? { paddingTop: insets.top } : undefined}>
      {/* Full screen: just the tools and the page, without the header, titles or Previous / Next. */}
      <Stack.Screen
        options={{
          title: heading,
          headerShown: !full,
          headerRight: () =>
            loaded && isOriginalPage(page) ? (
              <IconButton icon="trash-outline" label="Delete this handwriting" tone="danger" onPress={() => void deleteOriginal()} />
            ) : null,
        }}
      />
      {full ? <StatusBar hidden /> : null}
      {loaded && editor.native ? (
        // Android's native page fills the space under the tools, and moves and zooms itself.
        <View className="flex-1">
          <View className={full ? 'gap-1 px-2 py-1' : 'w-full max-w-3xl gap-2 self-center px-4 pb-1 pt-1'}>
            {full ? null : (
              <View className="flex-row items-end gap-2">
                <View className="flex-1">{headingBlock}</View>
                {savedLine}
              </View>
            )}
            <InkToolbar editor={editor} sheets={sheets} fullScreen={fullScreen} onBack={full ? fullScreen.exit : undefined} />
          </View>
          <InkCanvas editor={editor} pageScroll={pageScroll} />
          <InkTray editor={editor} bottom={trayBottom} />
        </View>
      ) : loaded ? (
        // The page's area: the pens' tray sits over its bottom.
        <View className="flex-1">
          <ScrollView
            ref={scrollRef}
            onScroll={onScroll}
            scrollEventThrottle={16}
            // Taps on buttons (the box being typed in, the toolbar) work while the keyboard is up.
            keyboardShouldPersistTaps="handled"
            className="flex-1"
            // Room under the page for the pens' tray.
            contentContainerClassName={full ? 'w-full gap-2 px-2 pb-28' : 'w-full max-w-3xl self-center gap-3 px-4 pb-28 pt-1'}
            // While writing, touches on the page draw instead of scrolling; the hand tool scrolls.
            scrollEnabled={editor.fingersScroll}
            stickyHeaderIndices={[full ? 0 : 1]}
          >
            {full ? null : headingBlock}
            <View className="bg-page py-1">
              <InkToolbar editor={editor} sheets={sheets} fullScreen={fullScreen} onBack={full ? fullScreen.exit : undefined} />
            </View>
            <InkCanvas editor={editor} pageScroll={pageScroll} />
            {savedLine}
          </ScrollView>
          <InkTray editor={editor} bottom={trayBottom} />
        </View>
      ) : null}

      {!full && (previous || next) ? (
        <View className="border-t border-line bg-card px-4 pt-2" style={{ paddingBottom: Math.max(insets.bottom, 8) }}>
          <View className="w-full max-w-3xl flex-row items-center gap-2 self-center">
            <PageStep label="Previous" target={previous} onPress={go} />
            <Text className="text-xs font-semibold text-muted">
              {index + 1} / {siblings.length}
            </Text>
            <PageStep label="Next" target={next} onPress={go} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

function PageStep({
  label,
  target,
  onPress,
}: {
  label: 'Previous' | 'Next';
  target: { page: string; title: string } | null;
  onPress: (to: { page: string; title: string }) => void;
}) {
  const colors = useColors();
  const forward = label === 'Next';
  return (
    <Pressable
      onPress={target ? () => onPress(target) : undefined}
      disabled={!target}
      accessibilityRole="button"
      accessibilityLabel={target ? `${label}: ${target.title}` : `No ${label.toLowerCase()} heading`}
      accessibilityState={{ disabled: !target }}
      className={`min-h-11 flex-1 flex-row items-center gap-1 rounded-xl px-2 active:bg-surface ${target ? '' : 'opacity-30'}`}
    >
      {forward ? null : <Icon name="chevron-back" size={22} color={colors.primary} />}
      <View className={`flex-1 ${forward ? 'items-end' : ''}`}>
        <Text className="text-xs font-bold uppercase tracking-wider text-muted">{label}</Text>
        <Text className={`text-sm font-semibold text-ink ${forward ? 'text-right' : ''}`} numberOfLines={1}>
          {target?.title ?? '—'}
        </Text>
      </View>
      {forward ? <Icon name="chevron-forward" size={22} color={colors.primary} /> : null}
    </Pressable>
  );
}
