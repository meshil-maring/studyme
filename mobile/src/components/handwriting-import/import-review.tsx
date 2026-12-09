import { useSQLiteContext } from 'expo-sqlite';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, useWindowDimensions, View, type ScrollViewInstance, type TextStyle } from 'react-native';

import { AiErrorBox, AiField, Chips } from '@/components/ai/ai-parts';
import {
  FooterAction,
  ImportFrame,
  OptionRow,
  PartTitle,
  PdfPageCard,
  Picture,
  SaveInRow,
  useFileUrls,
} from '@/components/handwriting-import/import-parts';
import { RefineSheet, type Refined } from '@/components/handwriting-import/import-refine';
import { FolderPicker } from '@/components/notes/folder-picker';
import { openImageSource } from '@/components/notes/note-images';
import { Button, Icon, type IconName, useColors } from '@/components/ui';
import { NoteImageProvider, RichText } from '@/components/ui/rich-text';
import { getFolder } from '@/data/folders';
import { copyImportFiles, saveImportedNote, type PickedCopy } from '@/data/handwriting-import';
import { keepFile } from '@/lib/attachment-files';
import { confirm } from '@/lib/confirm';
import {
  acceptAllGuesses,
  countMarks,
  IMPORT_MODES,
  noteBody,
  noteFiles,
  refinedNoteBody,
  refineSource,
  reviewText,
  settleMark,
  wordsToCheck,
  type CheckWord,
} from '@/lib/handwriting-import';
import { parseQuestions } from '@/lib/note-tabs';
import { useOptionalAccount } from '@/providers/account-context';
import { AiRequestError } from '@/services/ai-api';
import { filesApi } from '@/services/files-api';
import {
  importApi,
  type DiagramResult,
  type HandwritingImport,
  type ImportResult,
  type ResultTab,
  type ReviewItem,
  type ReviewKind,
} from '@/services/handwriting-import-api';

// Checking what the AI read from a handwritten notes import, optionally having AI refine it
// (import-refine.tsx), then saving it as a note (app/handwriting-import.tsx). Nothing is saved until
// the student taps Save.

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

const CHECK_ICONS: Record<ReviewKind, IconName> = {
  uncertain: 'help-circle-outline',
  unreadable: 'eye-off-outline',
  formula: 'calculator-outline',
  missing: 'alert-circle-outline',
  changed: 'swap-horizontal-outline',
  diagram: 'image-outline',
  quality: 'contrast-outline',
};

/** "8 points", "5 questions": how much a tab has. */
function tabHint(tab: ResultTab): string {
  if (tab.kind === 'qa') {
    const n = parseQuestions(tab.body).length;
    return n === 1 ? '1 question and answer' : `${n} questions and answers`;
  }
  if (tab.kind === 'quiz') {
    let n = 0;
    try {
      const quiz = JSON.parse(tab.body) as { questions?: unknown[] };
      n = Array.isArray(quiz.questions) ? quiz.questions.length : 0;
    } catch {
      n = 0;
    }
    return n === 1 ? '1 question to practise with' : `${n} questions to practise with`;
  }
  const n = tab.body.split('\n').filter((line) => /^\s*[-*•]\s+/.test(line)).length;
  return n === 1 ? '1 point' : `${n} points`;
}

/** Where a drawing's picture in the note comes from. */
function drawingSource(d: DiagramResult): string {
  if (d.source === 'web' && d.credit) {
    const by = [d.credit.author && `by ${d.credit.author}`, d.credit.license].filter(Boolean).join(', ');
    return `A matching picture provided by ${d.credit.provider}${by ? ` (${by})` : ''}, next to your drawing.`;
  }
  if (d.source === 'svg') return 'Redrawn by AI from your drawing: check its labels against the page.';
  return d.files.length > 0 ? 'Your drawing, cut from the page.' : 'Described in words: no picture could be made of it.';
}

/** A drawing left out of the note: said in words where it was. */
const describedOnly = (d: DiagramResult): DiagramResult => ({
  ...d,
  markup: `*[Drawing on page ${d.page}${d.description ? `: ${d.description.replace(/[*\]]/g, '')}` : ''}]*`,
  files: [],
});

/** Tells the server the note is saved, so it keeps the files the note uses. A few tries; the note is saved either way. */
async function markSaved(importId: string, noteId: string, keepFiles: string[]) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await importApi.saved(importId, { noteId, keepFiles });
      return;
    } catch (e) {
      if (e instanceof AiRequestError && e.status >= 400 && e.status < 500) return;
      await new Promise((resolve) => setTimeout(resolve, 700 * attempt));
    }
  }
}

export function ImportReview({
  job,
  result,
  picked,
  onSaved,
  onDiscarded,
}: {
  job: HandwritingImport;
  result: ImportResult;
  /** The files picked on this device for this import. */
  picked: ReadonlyMap<string, PickedCopy>;
  onSaved: (noteId: string) => void;
  onDiscarded: () => void;
}) {
  const colors = useColors();
  const db = useSQLiteContext();
  const account = useOptionalAccount();
  const wide = useWindowDimensions().width >= 900;

  const pages = result.pages;
  const [texts, setTexts] = useState(() => pages.map((p) => p.text));
  const [index, setIndex] = useState(0);
  const [shown, setShown] = useState<'typed' | 'page'>('typed');
  const [editing, setEditing] = useState(false);
  const [fixing, setFixing] = useState<{ kind: CheckWord['kind']; index: number; value: string } | null>(null);
  const [title, setTitle] = useState(result.title);
  const [tabs, setTabs] = useState(() => new Set(result.tabs.map((t) => t.kind)));
  const [withSummary, setWithSummary] = useState(Boolean(result.summary));
  const [keepOriginals, setKeepOriginals] = useState(job.options.keepPages);
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const [folderId, setFolderId] = useState(job.folderId);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [refined, setRefined] = useState<Refined | null>(null);
  const [refining, setRefining] = useState(false);
  const [refineOpen, setRefineOpen] = useState(false);
  const [aiEditing, setAiEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);
  // Where the page's text is on the screen, to bring it into view for Edit.
  const pageTop = useRef(0);

  const files = [...result.originals, ...result.diagrams.flatMap((d) => d.files)];
  const urls = useFileUrls(files.filter((f) => !picked.has(f.fileId)).map((f) => f.key));

  if (pages.length === 0) return null;
  const page = pages[Math.min(index, pages.length - 1)];
  const text = texts[index] ?? '';
  const words = wordsToCheck(text);
  const diagrams = result.diagrams.map((d) => (leftOut.has(d.id) ? describedOnly(d) : d));
  const pageChecks = result.checks.filter((c) => c.page === page.number);
  const noteChecks = result.checks.filter((c) => c.page === null);
  const marks = texts.map(countMarks);
  const remaining = marks.reduce((sum, m) => sum + m.unsure + m.unreadable, 0);
  const flagged = pages.map((p, i) => marks[i].unsure + marks[i].unreadable > 0 || result.checks.some((c) => c.page === p.number));
  const file = job.files.find((f) => f.id === page.fileId);
  const local = picked.get(page.fileId)?.uri;
  const modeLabel = IMPORT_MODES.find((m) => m.mode === job.mode)?.label ?? 'Notes';
  const edited = pages.map((p, i) => ({ number: p.number, status: p.status, text: texts[i] ?? '' }));
  // What the AI refines, and the pages it was refined from: changed since, the pages are saved instead.
  const refineFrom = refineSource({ title, pages: edited, diagrams });
  const basis = JSON.stringify(texts);
  const usingAi = refined !== null && refined.use && refined.basis === basis;

  const byId = new Map(files.map((f) => [f.fileId, f]));
  const renderImage = (ref: string) => {
    const f = byId.get(ref);
    if (!f) return null;
    const uri = picked.get(f.fileId)?.uri ?? urls[f.key] ?? null;
    return <Picture uri={uri} label={f.altText || f.caption || 'Picture'} caption={f.caption} sourceUrl={f.sourceUrl} />;
  };

  function go(to: number) {
    if (to < 0 || to >= pages.length) return;
    setIndex(to);
    setEditing(false);
    setFixing(null);
  }

  const changeText = (change: (text: string) => string) => setTexts((all) => all.map((t, i) => (i === index ? change(t) : t)));

  function settle(kind: CheckWord['kind'], at: number, word: string) {
    changeText((t) => settleMark(t, kind, at, word));
    setFixing(null);
  }

  /** Edit beside Save note: edits what is saved, the AI version when it is the one saved, else this page. */
  function edit() {
    if (usingAi) {
      setEditing(false);
      setAiEditing(true);
      setRefineOpen(true);
      return;
    }
    if (editing) {
      setEditing(false);
      return;
    }
    setShown('typed');
    setEditing(true);
    setFixing(null);
    scrollRef.current?.scrollTo({ y: Math.max(0, pageTop.current - 12), animated: true });
  }

  async function save() {
    if (saving || refining) return;
    setSaving(true);
    setError(null);
    try {
      // A folder deleted since the import started: the note goes at the top level.
      const folder = folderId ? await getFolder(db, folderId) : null;
      const summary = withSummary ? result.summary : '';
      const body =
        usingAi && refined
          ? refinedNoteBody({ title, text: refined.text, diagrams, summary })
          : noteBody({ title, pages: edited, diagrams, summary });
      const kept = noteFiles({ diagrams, originals: result.originals }, body, keepOriginals);
      const copies = await copyImportFiles(kept, picked, filesApi, keepFile);
      const noteId = await saveImportedNote(db, {
        folderId: folder?.id ?? null,
        title,
        body,
        tabs: result.tabs.filter((t) => tabs.has(t.kind)),
        files: copies,
      });
      await markSaved(job.id, noteId, kept.map((f) => f.fileId));
      void account?.syncNow().catch(() => {});
      onSaved(noteId);
    } catch {
      setError('Could not save the note. Please try again.');
      setSaving(false);
    }
  }

  async function discard() {
    const sure = await confirm(
      'Discard this import?',
      'What the AI read from these pages is thrown away. Your photos and PDFs stay where they are on your device.',
      'Discard',
    );
    if (!sure) return;
    await importApi.discard(job.id).catch(() => {});
    onDiscarded();
  }

  const original =
    file?.kind === 'pdf' || page.pdfPage !== null ? (
      <PdfPageCard name={file?.name || 'PDF'} pdfPage={page.pdfPage} local={local} url={file?.key ? urls[file.key] : undefined} />
    ) : (
      <Picture uri={local ?? (file?.key ? (urls[file.key] ?? null) : null)} label={`Page ${page.number} as you wrote it`} />
    );

  const typed = editing ? (
    <View className="gap-2">
      <Text className="px-1 text-xs leading-4 text-muted">
        [[?word]] is a word the AI wasn&apos;t sure of, [?] one it couldn&apos;t read, and [[DIAGRAM 2.1]] a drawing. Fix what&apos;s
        wrong: marks you leave stay marked in your note.
      </Text>
      <TextInput
        value={text}
        onChangeText={(value) => changeText(() => value)}
        multiline
        textAlignVertical="top"
        accessibilityLabel={`Text of page ${page.number}`}
        style={NO_WEB_FOCUS_RING}
        className="min-h-64 rounded-xl border border-line bg-card px-3 py-2.5 text-base text-ink"
      />
    </View>
  ) : (
    <View className="rounded-3xl border border-line bg-card p-4">
      {text.trim() ? (
        <NoteImageProvider render={renderImage}>
          <RichText text={reviewText(text, diagrams)} />
        </NoteImageProvider>
      ) : (
        <Text className="text-sm leading-5 text-muted">
          {page.status === 'failed'
            ? "This page couldn't be read. Tap Edit to type it in from the page, or leave it: the note will say it is missing."
            : 'Nothing was found on this page.'}
        </Text>
      )}
    </View>
  );

  // One row along the bottom: Edit and Refine beside Save note, so they take little room.
  const footer = (
    <>
      {remaining > 0 ? (
        <Text className="text-center text-xs text-muted">
          {remaining === 1 ? '1 word' : `${remaining} words`} still marked: saved with [?] to fix later
        </Text>
      ) : null}
      <View className="flex-row gap-2">
        <FooterAction
          icon={editing && !usingAi ? 'checkmark' : 'create-outline'}
          label={editing && !usingAi ? 'Done' : 'Edit'}
          accessibilityLabel={usingAi ? 'Edit the AI version' : editing ? 'Done editing this page' : 'Edit the text of this page'}
          onPress={edit}
        />
        <FooterAction
          icon={usingAi ? 'checkmark-circle' : 'sparkles-outline'}
          label={refining ? 'Refining…' : usingAi ? 'Refined' : 'Refine'}
          accessibilityLabel={refining ? 'Refining with AI' : usingAi ? 'Refined with AI: change it' : 'Refine with AI'}
          active={usingAi || refining}
          disabled={!refineFrom.trim()}
          onPress={() => setRefineOpen(true)}
        />
        <Button
          label={saving ? 'Saving…' : 'Save note'}
          icon="checkmark"
          variant="cta"
          className="flex-1"
          disabled={saving || refining}
          onPress={() => void save()}
        />
      </View>
    </>
  );

  return (
    <ImportFrame footer={footer} wide={wide} scrollRef={scrollRef}>
      <View className="flex-row items-start gap-3 rounded-2xl bg-calm-soft p-4">
        <Icon name="eye-outline" size={22} color={colors.calm} />
        <Text className="flex-1 text-sm leading-5 text-ink">
          Check what the AI read against your pages. Highlighted words are ones it wasn&apos;t sure of or couldn&apos;t read. AI can
          make mistakes, so nothing is saved until you tap Save note.
        </Text>
      </View>
      <Text className="px-1 text-xs text-muted">
        {`${modeLabel} · ${pages.length === 1 ? '1 page' : `${pages.length} pages`} · ${job.tokensUsed} AI ${job.tokensUsed === 1 ? 'credit' : 'credits'} used`}
      </Text>

      <View className="gap-2">
        <View className="flex-row items-center gap-2">
          <NavButton icon="chevron-back" label="Previous page" disabled={index === 0} onPress={() => go(index - 1)} />
          <Text className="flex-1 text-center text-base font-bold text-ink">
            Page {page.number} of {pages.length}
          </Text>
          <NavButton icon="chevron-forward" label="Next page" disabled={index === pages.length - 1} onPress={() => go(index + 1)} />
        </View>
        {pages.length > 1 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2 px-1">
            {pages.map((p, i) => (
              <Pressable
                key={p.number}
                onPress={() => go(i)}
                accessibilityRole="button"
                accessibilityLabel={`Page ${p.number}${flagged[i] ? ', has things to check' : ''}`}
                accessibilityState={{ selected: i === index }}
                className={`h-10 min-w-10 flex-row items-center justify-center gap-1 rounded-full border px-3 ${
                  i === index ? 'border-primary bg-primary' : 'border-line bg-card'
                }`}
              >
                <Text className={`text-sm font-semibold ${i === index ? 'text-white' : 'text-ink'}`}>{p.number}</Text>
                {flagged[i] ? <View className="h-2 w-2 rounded-full bg-warning" /> : null}
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
      </View>

      {wide ? (
        <View className="flex-row items-start gap-4" onLayout={(e) => (pageTop.current = e.nativeEvent.layout.y)}>
          <View className="flex-1 gap-2">
            <Text className="px-1 text-sm font-bold text-muted">As you wrote it</Text>
            {original}
          </View>
          <View className="flex-1 gap-2">
            <Text className="px-1 text-sm font-bold text-muted">Typed</Text>
            {typed}
          </View>
        </View>
      ) : (
        <>
          <Chips
            label="Show"
            options={[
              { value: 'typed', label: 'Typed' },
              { value: 'page', label: 'Original page' },
            ]}
            value={shown}
            onChange={setShown}
          />
          <View onLayout={(e) => (pageTop.current = e.nativeEvent.layout.y)}>{shown === 'typed' ? typed : original}</View>
        </>
      )}

      {words.length > 0 ? (
        <View className="gap-2 rounded-3xl border border-line bg-card p-3">
          <Text className="px-1 text-sm font-bold text-ink">{`Words to check on this page (${words.length})`}</Text>
          {words.map((word) => (
            <WordRow
              key={`${word.kind}-${word.index}`}
              word={word}
              fixing={fixing && fixing.kind === word.kind && fixing.index === word.index ? fixing.value : null}
              onKeep={() => settle(word.kind, word.index, word.guess)}
              onFix={() => setFixing({ kind: word.kind, index: word.index, value: word.guess })}
              onFixChange={(value) => setFixing((f) => (f ? { ...f, value } : f))}
              onFixDone={() => {
                if (fixing?.value.trim()) settle(fixing.kind, fixing.index, fixing.value);
              }}
              onFixCancel={() => setFixing(null)}
            />
          ))}
          {marks[index].unsure > 1 ? (
            <Pressable
              onPress={() => {
                changeText(acceptAllGuesses);
                setFixing(null);
              }}
              accessibilityRole="button"
              className="items-center py-2"
            >
              <Text className="text-sm font-semibold text-primary">I&apos;ve checked them: they all look right</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {pageChecks.length > 0 ? <Checks title="Also check on this page" checks={pageChecks} /> : null}
      {noteChecks.length > 0 ? <Checks title="About the whole note" checks={noteChecks} /> : null}

      {result.diagrams.length > 0 ? (
        <View className="gap-3 rounded-3xl border border-line bg-card p-3">
          <Text className="px-1 text-sm font-bold text-ink">{`Drawings (${result.diagrams.length})`}</Text>
          {result.diagrams.map((d) => (
            <View key={d.id} className="gap-1 px-1">
              <Text className="text-sm font-semibold text-ink">
                Page {d.page}: {d.description || 'a drawing'}
              </Text>
              <Text className="text-xs leading-4 text-muted">{leftOut.has(d.id) ? 'Left out: the note says where it was.' : drawingSource(d)}</Text>
              <View className="flex-row flex-wrap gap-x-4 gap-y-1">
                {d.credit?.url && !leftOut.has(d.id) ? (
                  <Pressable onPress={() => openImageSource(d.credit!.url)} accessibilityRole="link" hitSlop={6}>
                    <Text className="text-xs font-semibold text-primary">{`See it on ${d.credit.provider}`}</Text>
                  </Pressable>
                ) : null}
                {d.files.length > 0 ? (
                  <Pressable
                    onPress={() => setLeftOut((all) => toggled(all, d.id))}
                    accessibilityRole="button"
                    accessibilityLabel={`${leftOut.has(d.id) ? 'Show' : 'Leave out'} the picture of the drawing on page ${d.page}`}
                    hitSlop={6}
                  >
                    <Text className="text-xs font-semibold text-primary">{leftOut.has(d.id) ? 'Show the picture' : 'Leave the picture out'}</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          ))}
        </View>
      ) : null}

      <PartTitle>Your note</PartTitle>
      <AiField label="Title" value={title} onChange={setTitle} maxLength={200} placeholder="Handwritten notes" />
      {result.tabs.length > 0 || result.summary || result.originals.length > 0 ? (
        <View className="rounded-3xl border border-line bg-card px-4 py-2">
          {result.tabs.map((tab) => (
            <OptionRow
              key={tab.kind}
              label={`${tab.title} tab`}
              hint={tabHint(tab)}
              value={tabs.has(tab.kind)}
              onChange={() => setTabs((all) => toggled(all, tab.kind))}
            />
          ))}
          {result.summary ? (
            <OptionRow label="Summary at the end" hint="A few lines to revise from" value={withSummary} onChange={setWithSummary} />
          ) : null}
          {result.originals.length > 0 ? (
            <OptionRow
              label="Keep the original pages"
              hint="Your photos and PDFs, attached to the note"
              value={keepOriginals}
              onChange={setKeepOriginals}
            />
          ) : null}
        </View>
      ) : null}
      {result.extrasNote ? <Text className="px-1 text-xs leading-4 text-muted">{result.extrasNote}</Text> : null}
      <SaveInRow folderId={folderId} onChange={() => setPickingFolder(true)} />
      {error ? <AiErrorBox message={error} /> : null}
      <Pressable onPress={() => void discard()} accessibilityRole="button" className="items-center py-3">
        <Text className="text-sm font-semibold text-alert">Discard this import</Text>
      </Pressable>

      <FolderPicker
        visible={pickingFolder}
        title="Save the note in"
        verb="Save in"
        currentFolderId={folderId}
        movingFolderIds={[]}
        onPick={(id) => {
          setFolderId(id);
          setPickingFolder(false);
        }}
        onClose={() => setPickingFolder(false)}
      />
      <RefineSheet
        visible={refineOpen}
        onClose={() => {
          setRefineOpen(false);
          setAiEditing(false);
        }}
        editing={aiEditing}
        onEditing={setAiEditing}
        title={title}
        source={refineFrom}
        basis={basis}
        refined={refined}
        unchecked={remaining}
        preview={(text) => refinedNoteBody({ title, text, diagrams, summary: '' })}
        renderImage={renderImage}
        onRefined={setRefined}
        onBusy={setRefining}
      />
    </ImportFrame>
  );
}

function toggled<T>(set: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

function NavButton({ icon, label, disabled, onPress }: { icon: IconName; label: string; disabled: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      hitSlop={6}
      className="h-11 w-11 items-center justify-center rounded-full border border-line bg-card active:bg-surface"
    >
      <Icon name={icon} size={22} color={disabled ? colors.line : colors.ink} />
    </Pressable>
  );
}

/** A word to check: where it is, and Looks right / Change it (or Type it, for a word the AI couldn't read). */
function WordRow({
  word,
  fixing,
  onKeep,
  onFix,
  onFixChange,
  onFixDone,
  onFixCancel,
}: {
  word: CheckWord;
  /** What is being typed for it, or null. */
  fixing: string | null;
  onKeep: () => void;
  onFix: () => void;
  onFixChange: (value: string) => void;
  onFixDone: () => void;
  onFixCancel: () => void;
}) {
  const colors = useColors();
  const unsure = word.kind === 'unsure';
  const shown = unsure ? word.guess : '[?]';
  return (
    <View className="gap-2 rounded-2xl bg-surface p-3">
      <View className="flex-row items-start gap-2">
        <Icon name={unsure ? 'help-circle-outline' : 'eye-off-outline'} size={18} color={unsure ? colors.warning : colors.alert} />
        <Text className="flex-1 text-sm leading-5 text-ink">
          {word.before ? `${word.before} ` : ''}
          <Text className="font-bold" style={{ backgroundColor: colors.highlight, color: colors.highlightInk }}>
            {shown}
          </Text>
          {word.after ? ` ${word.after}` : ''}
        </Text>
      </View>
      {fixing !== null ? (
        <View className="gap-2">
          <TextInput
            value={fixing}
            onChangeText={onFixChange}
            autoFocus
            placeholder={unsure ? 'The right word' : 'What it says'}
            placeholderTextColor={colors.faint}
            accessibilityLabel={unsure ? `The right word for ${word.guess}` : 'What the unreadable word says'}
            onSubmitEditing={onFixDone}
            returnKeyType="done"
            style={NO_WEB_FOCUS_RING}
            className="rounded-xl border border-line bg-card px-3 py-2 text-base text-ink"
          />
          <View className="flex-row gap-2">
            <Button label="Use this" icon="checkmark" className="flex-1" disabled={!fixing.trim()} onPress={onFixDone} />
            <Button label="Cancel" variant="secondary" className="flex-1" onPress={onFixCancel} />
          </View>
        </View>
      ) : (
        <View className="flex-row flex-wrap gap-2">
          {unsure ? (
            <WordAction icon="checkmark" label="Looks right" accessibilityLabel={`${word.guess} looks right`} onPress={onKeep} />
          ) : null}
          <WordAction
            icon="create-outline"
            label={unsure ? 'Change it' : 'Type it'}
            accessibilityLabel={unsure ? `Change ${word.guess}` : 'Type the unreadable word'}
            onPress={onFix}
          />
        </View>
      )}
    </View>
  );
}

function WordAction({ icon, label, accessibilityLabel, onPress }: { icon: IconName; label: string; accessibilityLabel: string; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      className="flex-row items-center gap-1.5 rounded-full border border-line bg-card px-3 py-2 active:bg-surface"
    >
      <Icon name={icon} size={16} color={colors.primary} />
      <Text className="text-sm font-semibold text-ink">{label}</Text>
    </Pressable>
  );
}

function Checks({ title, checks }: { title: string; checks: ReviewItem[] }) {
  const colors = useColors();
  return (
    <View className="gap-2 rounded-3xl border border-line bg-card p-3">
      <Text className="px-1 text-sm font-bold text-ink">{title}</Text>
      {checks.map((check, i) => (
        <View key={`${check.kind}-${i}`} className="flex-row items-start gap-2 px-1">
          <Icon name={CHECK_ICONS[check.kind] ?? 'alert-circle-outline'} size={18} color={check.kind === 'missing' ? colors.alert : colors.warning} />
          <Text className="flex-1 text-sm leading-5 text-ink">{check.message}</Text>
        </View>
      ))}
    </View>
  );
}
