import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useState } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, scaled, useColors, type IconName } from '@/components/ui';
import { exportNotes, noteForPage, notesForPage, type ExportPick, type LoadImage } from '@/data/note-export';
import { imageDataUrl, readFileBase64 } from '@/lib/attachment-files';
import { confirm } from '@/lib/confirm';
import { notesDocumentHtml, noteToText, type HtmlNote } from '@/lib/note-html';
import { fileNameFor, NOTES_EXTENSION, NOTES_MIME_TYPE, serializeNotesFile } from '@/lib/studyme-file';
import { useOptionalAccount } from '@/providers/account-context';
import { copyText, shareLink, sharePdf, shareText, shareTextFile } from '@/services/note-share';
import { createShareLink, getShareLink, NoteNotSyncedError, shareLinkKey, stopShareLink, type ShareLink } from '@/services/shares-api';

/** One note (a link, a PDF, a file or text), or folders and notes picked in a list (a PDF or a file). */
export type ShareTarget =
  | { kind: 'note'; noteId: string; title: string; /** Include what was written by hand for headings. */ handwriting?: boolean }
  | { kind: 'items'; pick: ExportPick; title: string };

type Busy = 'link' | 'copy' | 'share' | 'stop' | 'pdf' | 'file' | 'text';

const loadImage: LoadImage = (image) => imageDataUrl(image.uri, image.mimeType);

/**
 * Sharing notes: a link anyone can open (signed in only, as the note has to be in the account),
 * and copies to send: a PDF, a StudyMe file (it imports back with its tabs) or plain text.
 */
export function ShareSheet({ visible, target, onClose }: { visible: boolean; target: ShareTarget; onClose: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const db = useSQLiteContext();
  const account = useOptionalAccount();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<Busy | null>(null);
  // What happened, shown at the top: done (e.g. "Link copied") or a problem.
  const [notice, setNotice] = useState<{ text: string; problem: boolean } | null>(null);

  const userId = account?.user?.id ?? null;
  const noteId = target.kind === 'note' ? target.noteId : null;
  const linkKey = shareLinkKey(userId, noteId ?? '');
  const link = useQuery({
    queryKey: linkKey,
    queryFn: () => getShareLink(noteId!),
    enabled: visible && userId !== null && noteId !== null,
    retry: 1,
  });

  function close() {
    if (busy === 'pdf' || busy === 'file') return; // finishing: the system's sheet opens next
    setNotice(null);
    onClose();
  }

  /** Runs an action, showing it as busy; a problem is shown in the sheet. Closes the sheet when it says to. */
  async function run(what: Busy, action: () => Promise<string | null | 'close'>) {
    if (busy) return;
    setBusy(what);
    setNotice(null);
    try {
      const done = await action();
      if (done === 'close') {
        setBusy(null);
        onClose();
        return;
      }
      if (done) setNotice({ text: done, problem: false });
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : 'Something went wrong. Try again.', problem: true });
    }
    setBusy(null);
  }

  const pick: ExportPick = target.kind === 'note' ? { folderIds: [], noteIds: [target.noteId] } : target.pick;

  async function pageNotes(): Promise<HtmlNote[]> {
    if (target.kind === 'items') return notesForPage(db, target.pick, { loadImage });
    const note = await noteForPage(db, target.noteId, { loadImage, handwriting: target.handwriting ?? true });
    return note ? [note] : [];
  }

  const makePdf = () =>
    run('pdf', async () => {
      const notes = await pageNotes();
      if (notes.length === 0) throw new Error('There are no notes to put in a PDF.');
      await sharePdf(notesDocumentHtml(notes, { mode: 'print', title: target.title }), fileNameFor(target.title, 'pdf'));
      return 'close';
    });

  const makeFile = () =>
    run('file', async () => {
      const { file, skippedFiles } = await exportNotes(db, pick, (f) => readFileBase64(f.uri));
      if (file.notes.length === 0 && file.folders.length === 0) throw new Error('There is nothing to export here.');
      await shareTextFile(serializeNotesFile(file), fileNameFor(target.title, NOTES_EXTENSION), NOTES_MIME_TYPE);
      if (skippedFiles === 0) return 'close';
      return `Done. ${skippedFiles === 1 ? 'One file was' : `${skippedFiles} files were`} left out: too big, or not downloaded to this device yet.`;
    });

  const sendText = () =>
    run('text', async () => {
      if (target.kind !== 'note') return null;
      const note = await noteForPage(db, target.noteId, { handwriting: false });
      if (!note) throw new Error('This note no longer exists.');
      const how = await shareText(noteToText(note), target.title);
      return how === 'copied' ? 'Copied. Paste it into a message or an email.' : 'close';
    });

  const createLink = () =>
    run('link', async () => {
      if (noteId === null || !account) return null;
      // A new note (or a change) has to reach the account first.
      await account.syncNow().catch(() => undefined);
      let made: ShareLink;
      try {
        made = await createShareLink(noteId);
      } catch (error) {
        if (!(error instanceof NoteNotSyncedError)) throw error;
        await account.syncNow();
        made = await createShareLink(noteId);
      }
      queryClient.setQueryData(linkKey, made);
      // On a phone the system's share sheet opens at once; a browser needs another tap to share.
      if (Platform.OS !== 'web') await shareLink(made.url, target.title);
      return Platform.OS === 'web' ? 'Link ready. Copy it, or share it.' : null;
    });

  const copyLink = (url: string) =>
    run('copy', async () => {
      await copyText(url);
      return 'Link copied.';
    });

  const sendLink = (url: string) =>
    run('share', async () => ((await shareLink(url, target.title)) === 'copied' ? 'Link copied.' : null));

  async function stopLink() {
    if (noteId === null) return;
    const ok = await confirm('Stop sharing?', 'The link will stop working. Anyone who saved a copy keeps it.', 'Stop sharing');
    if (!ok) return;
    await run('stop', async () => {
      await stopShareLink(noteId);
      queryClient.setQueryData(linkKey, null);
      return 'Stopped sharing. The link no longer works.';
    });
  }

  const shared = link.data ?? null;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <Pressable className="flex-1 bg-black/50" onPress={close} accessibilityLabel="Close" />
      <View
        className="max-h-[88%] w-full self-center rounded-t-3xl border-t border-line bg-page px-4 pt-2"
        style={{ maxWidth: scaled(560), paddingBottom: insets.bottom + scaled(12) }}
      >
        <View className="mb-3 h-1 w-10 self-center rounded-full bg-line" />
        <View className="mb-3 px-1">
          <Text className="text-lg font-bold text-ink">Share</Text>
          <Text className="text-sm text-muted" numberOfLines={1}>
            {target.title}
          </Text>
        </View>
        <ScrollView contentContainerClassName="gap-3 pb-1" keyboardShouldPersistTaps="handled">
          {notice ? (
            <View
              accessibilityLiveRegion="polite"
              className={`flex-row items-start gap-2 rounded-2xl px-3 py-2.5 ${notice.problem ? 'bg-alert/10' : 'bg-primary-soft'}`}
            >
              <Icon
                name={notice.problem ? 'alert-circle-outline' : 'checkmark-circle-outline'}
                size={20}
                color={notice.problem ? colors.alert : colors.primary}
              />
              <Text className={`flex-1 text-sm font-medium ${notice.problem ? 'text-alert' : 'text-ink'}`}>{notice.text}</Text>
            </View>
          ) : null}

          {target.kind === 'note' ? (
            <View className="gap-1.5">
              <Text className="px-1 text-xs font-bold uppercase tracking-wide text-muted">Link</Text>
              {!userId ? (
                <Group>
                  <Row
                    icon="link-outline"
                    tint={colors.primary}
                    label="Share a link"
                    hint="Sign in to share links to your notes"
                    onPress={() => {
                      close();
                      router.push('/account');
                    }}
                  />
                </Group>
              ) : link.isLoading ? (
                <Group>
                  <Row icon="link-outline" tint={colors.primary} label="Share a link" hint="Checking…" busy />
                </Group>
              ) : shared ? (
                <>
                  <View className="gap-2.5 rounded-2xl bg-surface p-3">
                    <View className="flex-row items-center gap-2">
                      <Icon name="globe-outline" size={18} color={colors.calm} />
                      <Text className="flex-1 text-sm font-semibold text-ink">Shared: anyone with the link can read it</Text>
                    </View>
                    <Text selectable numberOfLines={1} className="rounded-xl bg-card px-3 py-2 text-sm text-muted">
                      {shared.url}
                    </Text>
                    <View className="flex-row gap-2">
                      <SmallButton icon="copy-outline" label="Copy link" busy={busy === 'copy'} disabled={busy !== null} onPress={() => copyLink(shared.url)} />
                      <SmallButton
                        icon={Platform.OS === 'ios' ? 'share-outline' : 'share-social-outline'}
                        label="Share link"
                        busy={busy === 'share'}
                        disabled={busy !== null}
                        onPress={() => sendLink(shared.url)}
                      />
                    </View>
                    <Text className="text-xs text-muted">
                      The page shows this note and its tabs as they are now, and lets people save a copy in StudyMeAI.
                    </Text>
                  </View>
                  <Group>
                    <Row
                      icon="close-circle-outline"
                      tint={colors.alert}
                      danger
                      label="Stop sharing"
                      hint="The link stops working"
                      busy={busy === 'stop'}
                      disabled={busy !== null}
                      onPress={() => void stopLink()}
                    />
                  </Group>
                </>
              ) : (
                <Group>
                  <Row
                    icon="link-outline"
                    tint={colors.primary}
                    label="Share a link"
                    hint="Anyone with the link can read this note and its tabs, and save a copy"
                    busy={busy === 'link'}
                    disabled={busy !== null}
                    onPress={createLink}
                  />
                </Group>
              )}
            </View>
          ) : null}

          <View className="gap-1.5">
            <Text className="px-1 text-xs font-bold uppercase tracking-wide text-muted">Send a copy</Text>
            <Group>
              <Row
                icon="document-text-outline"
                tint={colors.alert}
                label={Platform.OS === 'web' ? 'Print or save as PDF' : 'PDF'}
                hint={target.kind === 'note' ? 'The note with its tabs, ready to print' : 'Every note in what you picked, ready to print'}
                busy={busy === 'pdf'}
                disabled={busy !== null}
                onPress={makePdf}
              />
              <Row
                icon="archive-outline"
                tint={colors.calm}
                label="StudyMe file"
                hint="With tabs, pictures and handwriting, to import into StudyMeAI"
                busy={busy === 'file'}
                disabled={busy !== null}
                onPress={makeFile}
              />
              {target.kind === 'note' ? (
                <Row
                  icon="chatbubble-ellipses-outline"
                  tint={colors.cta}
                  label="Text"
                  hint="Paste it into a message or an email"
                  busy={busy === 'text'}
                  disabled={busy !== null}
                  onPress={sendText}
                />
              ) : null}
            </Group>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

function Group({ children }: { children: React.ReactNode }) {
  return <View className="overflow-hidden rounded-2xl bg-surface">{children}</View>;
}

function Row({
  icon,
  tint,
  label,
  hint,
  danger = false,
  busy = false,
  disabled = false,
  onPress,
}: {
  icon: IconName;
  tint: string;
  label: string;
  hint: string;
  danger?: boolean;
  busy?: boolean;
  disabled?: boolean;
  onPress?: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy || !onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: disabled || busy, busy }}
      className={`flex-row items-center gap-3 px-3 py-2.5 active:bg-line ${disabled && !busy ? 'opacity-50' : ''}`}
    >
      <View className="items-center justify-center rounded-xl" style={{ width: scaled(36), height: scaled(36), backgroundColor: `${tint}22` }}>
        <Icon name={icon} size={20} color={tint} />
      </View>
      <View className="flex-1">
        <Text className={`text-base font-semibold ${danger ? 'text-alert' : 'text-ink'}`}>{label}</Text>
        <Text className="text-sm text-muted">{hint}</Text>
      </View>
      {busy ? <ActivityIndicator color={colors.primary} /> : null}
    </Pressable>
  );
}

function SmallButton({
  icon,
  label,
  busy,
  disabled,
  onPress,
}: {
  icon: IconName;
  label: string;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      className={`min-h-11 flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-primary px-3 active:bg-primary-dark ${
        disabled && !busy ? 'opacity-60' : ''
      }`}
    >
      {busy ? <ActivityIndicator color={colors.white} /> : <Icon name={icon} size={18} color={colors.white} />}
      <Text className="text-sm font-bold text-white">{label}</Text>
    </Pressable>
  );
}
