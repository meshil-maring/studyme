import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';

import { AiErrorBox, AiField, AiOption } from '@/components/ai/ai-parts';
import { useUpdateAiUsage } from '@/components/ai/ai-usage';
import { ImportFrame, ImportSteps, OptionRow, PartTitle, SaveInRow } from '@/components/handwriting-import/import-parts';
import { FolderPicker } from '@/components/notes/folder-picker';
import { Button, Icon, type IconName, useColors } from '@/components/ui';
import { ImageViewer } from '@/components/ui/image-viewer';
import type { PickedCopy } from '@/data/handwriting-import';
import { CameraBlockedError, openFile, pickImages, pickPdfs, putFile, readFileBlob, takePhoto, type PickedFile } from '@/lib/attachment-files';
import { confirm } from '@/lib/confirm';
import {
  DEFAULT_MODE,
  DEFAULT_OPTIONS,
  expandPdf,
  IMPORT_MODES,
  IMPORT_OPTIONS,
  importStatusLabel,
  movePage,
  optionLocked,
  pageKey,
  uploadType,
  type ImportPageItem,
  type OptionKey,
} from '@/lib/handwriting-import';
import { useOptionalAccount } from '@/providers/account-context';
import { AiRequestError } from '@/services/ai-api';
import { importApi, importsKey, type HandwritingImport, type ImportMode, type ImportOptions, type TokenEstimate } from '@/services/handwriting-import-api';

// Choosing the pages of a handwritten notes import and how it is made (app/handwriting-import.tsx).
// Each file is uploaded as soon as it is picked, so the import can start at once.

const PARALLEL_UPLOADS = 3;

const MODE_ICONS: Record<ImportMode, IconName> = {
  exact: 'create-outline',
  structured: 'list-outline',
  clean: 'sparkles-outline',
  exam: 'school-outline',
};

type Upload = {
  id: string;
  name: string;
  kind: 'image' | 'pdf';
  uri: string;
  mimeType: string | null;
  status: 'uploading' | 'ready' | 'failed';
  error: string | null;
};

/** What the screen keeps between taps (not shown): changed only in event handlers and uploads. */
type Session = {
  /** The import on the server, made with the first file. */
  draft: { id: string; made: Promise<void> } | null;
  started: boolean;
  mounted: boolean;
  /** The latest pages and uploads, for work that finishes after a tap. */
  pages: ImportPageItem[];
  uploads: Record<string, Upload>;
  /** Uploads waiting or under way. */
  inFlight: Map<string, Promise<void>>;
  slots: number;
  queued: (() => void)[];
  /** Import was tapped while files were still uploading. */
  waiting: boolean;
};

const newSession = (): Session => ({
  draft: null,
  started: false,
  mounted: true,
  pages: [],
  uploads: {},
  inFlight: new Map(),
  slots: PARALLEL_UPLOADS,
  queued: [],
  waiting: false,
});

const failedUpload = (e: unknown) =>
  e instanceof AiRequestError ? e.message : 'Could not upload this file. Check your internet connection and try again.';

const pagesLabel = (count: number) => (count === 1 ? '1 page' : `${count} pages`);
const tokenRange = ({ low, high }: TokenEstimate) => (low === high ? `${low}` : `${low}–${high}`);

export function ImportSetup({
  folderId: firstFolder,
  onPicked,
  onRemoved,
  onStarted,
  onOpen,
}: {
  folderId: string | null;
  /** A file was picked on this device: where it is, to show it and keep it with the note. */
  onPicked: (fileId: string, copy: PickedCopy) => void;
  onRemoved: (fileId: string) => void;
  onStarted: (job: HandwritingImport) => void;
  /** Open an import started before. */
  onOpen: (importId: string) => void;
}) {
  const colors = useColors();
  const updateUsage = useUpdateAiUsage();
  const service = useQuery({ queryKey: ['handwriting-service'], queryFn: importApi.service, staleTime: 5 * 60_000 });
  const maxPages = service.data?.limits.maxPages ?? 20;
  const maxFiles = service.data?.limits.maxFiles ?? 20;
  const webDiagrams = service.data?.limits.webDiagrams ?? true;

  const [uploads, setUploads] = useState<Record<string, Upload>>({});
  const [pages, setPages] = useState<ImportPageItem[]>([]);
  const [mode, setMode] = useState<ImportMode>(DEFAULT_MODE);
  const [options, setOptions] = useState<ImportOptions>(DEFAULT_OPTIONS);
  const [title, setTitle] = useState('');
  const [folderId, setFolderId] = useState(firstFolder);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const session = useRef<Session>(newSession());

  // Leaving before the import starts throws it away, with the files sent so far.
  useEffect(() => {
    const s = session.current;
    s.mounted = true;
    return () => {
      s.mounted = false;
      s.waiting = false;
      const draft = s.draft;
      if (draft && !s.started) void draft.made.then(() => importApi.discard(draft.id)).catch(() => {});
    };
  }, []);

  const count = pages.length;
  const estimate = useQuery({
    queryKey: ['handwriting-estimate', count, mode, options],
    queryFn: () => importApi.estimate({ pages: count, mode, options }),
    enabled: count > 0 && count <= maxPages,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  function changePages(change: (all: ImportPageItem[]) => ImportPageItem[]) {
    const s = session.current;
    s.pages = change(s.pages);
    setPages(s.pages);
  }

  function changeUploads(change: (all: Record<string, Upload>) => Record<string, Upload>) {
    const s = session.current;
    s.uploads = change(s.uploads);
    setUploads(s.uploads);
  }

  const updateUpload = (id: string, change: Partial<Upload>) =>
    changeUploads((all) => (all[id] ? { ...all, [id]: { ...all[id], ...change } } : all));

  /** The import on the server, made the first time a file needs it. */
  function draftId(): Promise<string> {
    const s = session.current;
    if (!s.draft) {
      const id = randomUUID();
      const made = importApi.create({ id, folderId }).then(() => undefined);
      const draft = { id, made };
      s.draft = draft;
      // So the next file tries again.
      made.catch(() => {
        if (s.draft === draft) s.draft = null;
      });
    }
    const { id, made } = s.draft;
    return made.then(() => id);
  }

  /** Runs `work` when one of the upload slots is free. */
  async function inSlot(work: () => Promise<void>) {
    const s = session.current;
    if (s.slots > 0) s.slots -= 1;
    else await new Promise<void>((resolve) => s.queued.push(resolve));
    try {
      await work();
    } finally {
      const next = s.queued.shift();
      if (next) next();
      else s.slots += 1;
    }
  }

  /** Uploads one file and has the server check it; a PDF then shows each of its pages. */
  async function send(item: Upload) {
    const s = session.current;
    try {
      const importId = await draftId();
      const type = uploadType(item);
      const { size } = await readFileBlob(item.uri);
      const { upload } = await importApi.addFile(importId, { id: item.id, name: item.name, size, mimeType: type });
      await putFile(upload.url, item.uri, type);
      const { file } = await importApi.completeFile(importId, item.id);
      if (!s.uploads[item.id]) {
        // Removed while it was uploading.
        void importApi.removeFile(importId, item.id).catch(() => {});
        return;
      }
      updateUpload(item.id, { status: 'ready', error: null });
      if (item.kind === 'pdf') changePages((all) => expandPdf(all, item.id, Math.max(1, file.pageCount ?? 1)));
    } catch (e) {
      updateUpload(item.id, { status: 'failed', error: failedUpload(e) });
    }
  }

  function queue(items: Upload[]) {
    const s = session.current;
    for (const item of items) {
      const sending: Promise<void> = inSlot(() => send(item)).finally(() => {
        if (s.inFlight.get(item.id) === sending) s.inFlight.delete(item.id);
      });
      s.inFlight.set(item.id, sending);
    }
  }

  function add(files: PickedFile[]) {
    const s = session.current;
    const room = maxFiles - Object.keys(s.uploads).length;
    if (room <= 0) {
      setError(`One import can have up to ${maxFiles} files.`);
      return;
    }
    if (files.length > room) setError(`Only ${room} more ${room === 1 ? 'file' : 'files'} could be added: one import can have up to ${maxFiles}.`);
    const items = files.slice(0, room).map(
      (file): Upload => ({
        id: randomUUID(),
        name: file.name,
        kind: file.kind === 'pdf' ? 'pdf' : 'image',
        uri: file.uri,
        mimeType: file.mimeType,
        status: 'uploading',
        error: null,
      }),
    );
    changeUploads((all) => ({ ...all, ...Object.fromEntries(items.map((item) => [item.id, item])) }));
    changePages((all) => [...all, ...items.map((item) => ({ key: pageKey(item.id, null), fileId: item.id, pdfPage: null }))]);
    for (const item of items) onPicked(item.id, { uri: item.uri, name: item.name, mimeType: uploadType(item) });
    queue(items);
  }

  async function pick(how: 'camera' | 'photos' | 'pdfs') {
    setError(null);
    try {
      const room = maxFiles - Object.keys(session.current.uploads).length;
      let files: PickedFile[] = [];
      if (how === 'camera') {
        const photo = await takePhoto();
        if (photo) files = [photo];
      } else if (how === 'photos') files = await pickImages(room);
      else files = await pickPdfs();
      if (files.length > 0) add(files);
    } catch (e) {
      setError(e instanceof CameraBlockedError ? e.message : 'Could not open that. Please try again.');
    }
  }

  /** Takes a file off the import once none of its pages are left. */
  function dropFile(fileId: string) {
    const s = session.current;
    const upload = s.uploads[fileId];
    changeUploads((all) => {
      const rest = { ...all };
      delete rest[fileId];
      return rest;
    });
    onRemoved(fileId);
    // One still uploading is taken off when it finishes (send).
    if (upload && upload.status !== 'uploading' && s.draft) {
      const { id, made } = s.draft;
      void made.then(() => importApi.removeFile(id, fileId)).catch(() => {});
    }
  }

  function removeAt(index: number) {
    const s = session.current;
    const page = s.pages[index];
    if (!page) return;
    changePages((all) => all.filter((_, i) => i !== index));
    if (!s.pages.some((p) => p.fileId === page.fileId)) dropFile(page.fileId);
  }

  function keepFirst(max: number) {
    const s = session.current;
    changePages((all) => all.slice(0, max));
    for (const fileId of Object.keys(s.uploads)) if (!s.pages.some((p) => p.fileId === fileId)) dropFile(fileId);
  }

  function retryUpload(fileId: string) {
    const upload = session.current.uploads[fileId];
    if (!upload || upload.status !== 'failed') return;
    updateUpload(fileId, { status: 'uploading', error: null });
    queue([session.current.uploads[fileId]]);
  }

  async function start() {
    const s = session.current;
    setStarting(true);
    try {
      const importId = await draftId();
      const job = await importApi.start(importId, {
        pages: s.pages.map((p) => (p.pdfPage === null ? { fileId: p.fileId } : { fileId: p.fileId, pdfPage: p.pdfPage })),
        mode,
        options,
        title: title.trim() || undefined,
        folderId,
      });
      s.started = true;
      onStarted(job);
    } catch (e) {
      if (e instanceof AiRequestError) updateUsage(e.usage);
      if (!s.mounted) return;
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
      setStarting(false);
    }
  }

  /** Starts the import, once every file is uploaded. */
  async function importNow() {
    const s = session.current;
    if (starting || s.waiting) return;
    setError(null);
    if (s.inFlight.size > 0) {
      s.waiting = true;
      setWaiting(true);
      while (s.inFlight.size > 0 && s.waiting) await Promise.all([...s.inFlight.values()]);
      if (!s.waiting) return; // stopped waiting, or left the screen
      s.waiting = false;
      setWaiting(false);
    }
    if (Object.values(s.uploads).some((u) => u.status === 'failed')) {
      setError("Some files couldn't be uploaded. Try them again, or remove them.");
      return;
    }
    if (s.pages.length === 0) return;
    await start();
  }

  function stopWaiting() {
    session.current.waiting = false;
    setWaiting(false);
  }

  const list = Object.values(uploads);
  const uploading = list.filter((u) => u.status === 'uploading').length;
  const failed = list.filter((u) => u.status === 'failed').length;
  const tooMany = count > maxPages;
  const left = estimate.data?.usage.left;
  const needs = estimate.data?.estimate.low;
  const short = left !== undefined && needs !== undefined && left < needs;
  // The photos (one page each), for looking at them full screen; a PDF opens in the phone's viewer.
  const photos = pages
    .filter((p) => uploads[p.fileId]?.kind === 'image')
    .map((p) => ({ key: p.fileId, uri: uploads[p.fileId].uri, name: uploads[p.fileId].name }));

  function view(page: ImportPageItem) {
    const upload = uploads[page.fileId];
    if (!upload) return;
    if (upload.kind === 'pdf') void openFile(upload.uri, 'application/pdf', upload.name).catch(() => {});
    else setViewing(photos.findIndex((p) => p.key === page.fileId));
  }

  if (waiting) {
    const done = list.length - uploading;
    return (
      <ImportFrame footer={<Button label="Cancel" icon="close" variant="secondary" onPress={stopWaiting} />}>
        <ImportSteps
          mode={mode}
          step="uploading"
          progress={list.length ? (0.05 * done) / list.length : 0}
          detail={`${done} of ${list.length} ${list.length === 1 ? 'file' : 'files'} uploaded`}
        />
      </ImportFrame>
    );
  }

  const footer = (
    <Button
      label={starting ? 'Starting…' : count === 0 ? 'Add pages to import' : `Import ${pagesLabel(count)}`}
      icon="sparkles"
      variant="cta"
      disabled={count === 0 || tooMany || short || failed > 0 || starting}
      onPress={() => void importNow()}
    />
  );

  return (
    <ImportFrame footer={footer}>
      {count === 0 ? <RecentImports onOpen={onOpen} /> : null}
      <View className="flex-row items-start gap-3 rounded-2xl bg-calm-soft p-4">
        <Icon name="camera-outline" size={22} color={colors.calm} />
        <Text className="flex-1 text-sm leading-5 text-ink">
          Take photos of your handwritten pages, or choose photos and PDFs. The AI types them into a note, and you check it
          before it is saved.
        </Text>
      </View>

      <PartTitle>{count === 0 ? 'Your pages' : `Your pages (${count})`}</PartTitle>
      {pages.map((page, i) => (
        <PageRow
          key={page.key}
          number={i + 1}
          count={count}
          page={page}
          upload={uploads[page.fileId]}
          onMove={(by) => changePages((all) => movePage(all, i, by))}
          onRemove={() => removeAt(i)}
          onRetry={() => retryUpload(page.fileId)}
          onView={() => view(page)}
        />
      ))}
      <AddPages more={count > 0} onPick={(how) => void pick(how)} />
      {count > 0 ? (
        <Text className="px-1 text-xs text-muted">
          Use the arrows to put the pages in order. Up to {maxPages} pages at a time: JPG, PNG or WEBP photos and PDFs.
        </Text>
      ) : null}
      {tooMany ? (
        <View className="gap-3 rounded-2xl border border-alert/40 bg-alert/10 p-4">
          <Text className="text-sm leading-5 text-ink">
            That&apos;s {count} pages. Up to {maxPages} can be read at a time: remove {count - maxPages}, or import the rest after this.
          </Text>
          <Button label={`Keep the first ${maxPages}`} icon="cut-outline" variant="secondary" onPress={() => keepFirst(maxPages)} />
        </View>
      ) : null}

      {count > 0 ? (
        <>
          <PartTitle>How should it be typed?</PartTitle>
          {IMPORT_MODES.map((option) => (
            <AiOption
              key={option.mode}
              icon={MODE_ICONS[option.mode]}
              label={option.label}
              hint={option.hint}
              selected={mode === option.mode}
              onPress={() => setMode(option.mode)}
            />
          ))}

          <PartTitle>Also make</PartTitle>
          <View className="rounded-3xl border border-line bg-card px-4 py-2">
            {IMPORT_OPTIONS.map((option) => {
              const locked = optionLocked(option.key, mode);
              return (
                <OptionRow
                  key={option.key}
                  label={option.label}
                  hint={optionHint(option.key, option.hint, { locked, webDiagrams })}
                  value={locked || options[option.key]}
                  disabled={locked}
                  onChange={(on) => setOptions((all) => ({ ...all, [option.key]: on }))}
                />
              );
            })}
          </View>

          <AiField label="Title (optional)" value={title} onChange={setTitle} placeholder="The AI suggests one" maxLength={200} />
          <SaveInRow folderId={folderId} onChange={() => setPickingFolder(true)} />
          {estimate.data ? (
            <Text className={`px-2 text-center text-sm leading-5 ${short ? 'text-alert' : 'text-muted'}`}>
              {short
                ? `This needs about ${estimate.data.estimate.low} AI credits and you have ${left} left today. Import fewer pages, or try again tomorrow.`
                : `This uses about ${tokenRange(estimate.data.estimate)} AI credits.`}
            </Text>
          ) : null}
        </>
      ) : null}
      {error ? <AiErrorBox message={error} /> : null}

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
      <ImageViewer images={photos} index={viewing} onIndexChange={setViewing} onClose={() => setViewing(null)} />
    </ImportFrame>
  );
}

function optionHint(key: OptionKey, hint: string, { locked, webDiagrams }: { locked: boolean; webDiagrams: boolean }): string {
  if (locked) return 'Always in exam-ready notes';
  if (key === 'diagrams' && !webDiagrams) return 'Your drawings, cut from the page, or redrawn by AI';
  return hint;
}

/** Take a photo, choose photos, choose PDFs. */
function AddPages({ more, onPick }: { more: boolean; onPick: (how: 'camera' | 'photos' | 'pdfs') => void }) {
  const colors = useColors();
  const ways: { how: 'camera' | 'photos' | 'pdfs'; icon: IconName; label: string }[] = [
    // On a computer, the camera is the file picker.
    ...(Platform.OS === 'web' ? [] : [{ how: 'camera' as const, icon: 'camera-outline' as const, label: more ? 'Take another photo' : 'Take a photo' }]),
    { how: 'photos', icon: 'images-outline', label: 'Choose photos' },
    { how: 'pdfs', icon: 'document-attach-outline', label: 'Choose PDFs' },
  ];
  return (
    <View className="flex-row gap-2">
      {ways.map((way) => (
        <Pressable
          key={way.how}
          onPress={() => onPick(way.how)}
          accessibilityRole="button"
          accessibilityLabel={way.label}
          className="flex-1 items-center gap-1.5 rounded-2xl border border-dashed border-primary bg-primary-soft px-2 py-4 active:opacity-80"
        >
          <Icon name={way.icon} size={26} color={colors.primary} />
          <Text className="text-center text-sm font-semibold text-primary">{way.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** One page in the list: its picture, where it is from, whether it is uploaded, and buttons to move or remove it. */
function PageRow({
  number,
  count,
  page,
  upload,
  onMove,
  onRemove,
  onRetry,
  onView,
}: {
  number: number;
  count: number;
  page: ImportPageItem;
  upload: Upload | undefined;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  onRetry: () => void;
  onView: () => void;
}) {
  const colors = useColors();
  const name = upload?.name ?? 'Page';
  const pdf = upload?.kind === 'pdf';
  const from = pdf ? (page.pdfPage ? `${name} · page ${page.pdfPage}` : `${name} · counting its pages…`) : name;
  return (
    <View className="flex-row items-center gap-2 rounded-2xl border border-line bg-card p-2.5">
      <Pressable
        onPress={onView}
        accessibilityRole="imagebutton"
        accessibilityLabel={`See page ${number}`}
        className="h-18 w-14 items-center justify-center overflow-hidden rounded-lg border border-line bg-surface"
      >
        {upload && !pdf ? (
          <Image source={{ uri: upload.uri }} contentFit="cover" style={{ width: '100%', height: '100%' }} />
        ) : (
          <Icon name="document-text-outline" size={26} color={colors.primary} />
        )}
      </Pressable>
      <View className="flex-1 gap-0.5">
        <Text className="text-base font-semibold text-ink">Page {number}</Text>
        <Text className="text-xs text-muted" numberOfLines={1}>
          {from}
        </Text>
        {upload?.status === 'uploading' ? (
          <View className="flex-row items-center gap-1.5">
            <ActivityIndicator size="small" color={colors.primary} />
            <Text className="text-xs text-muted">Uploading…</Text>
          </View>
        ) : null}
        {upload?.status === 'failed' ? (
          <View className="items-start gap-0.5">
            <Text className="text-xs text-alert">{upload.error}</Text>
            <Pressable onPress={onRetry} accessibilityRole="button" accessibilityLabel={`Upload page ${number} again`} hitSlop={6}>
              <Text className="text-xs font-semibold text-primary">Try again</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
      <SmallButton icon="arrow-up" label={`Move page ${number} up`} disabled={number === 1} onPress={() => onMove(-1)} />
      <SmallButton icon="arrow-down" label={`Move page ${number} down`} disabled={number === count} onPress={() => onMove(1)} />
      <SmallButton icon="close" label={`Remove page ${number}`} onPress={onRemove} />
    </View>
  );
}

function SmallButton({ icon, label, onPress, disabled }: { icon: IconName; label: string; onPress: () => void; disabled?: boolean }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      className="h-10 w-10 items-center justify-center rounded-full active:bg-surface"
    >
      <Icon name={icon} size={20} color={disabled ? colors.line : colors.muted} />
    </Pressable>
  );
}

/** Imports started before and not saved yet: still being read, ready to check, or stopped. */
function RecentImports({ onOpen }: { onOpen: (importId: string) => void }) {
  const colors = useColors();
  const client = useQueryClient();
  const userId = useOptionalAccount()?.user?.id ?? null;
  const recent = useQuery({ queryKey: importsKey(userId), queryFn: importApi.list });
  const shown = (recent.data?.imports ?? []).filter((job) => job.status !== 'draft' && job.status !== 'saved');
  if (shown.length === 0) return null;

  async function remove(importId: string) {
    const sure = await confirm('Remove this import?', 'What the AI read from these pages is thrown away. Your notes stay as they are.', 'Remove');
    if (!sure) return;
    await importApi.discard(importId).catch(() => {});
    void client.invalidateQueries({ queryKey: ['handwriting-imports'] });
  }

  return (
    <View className="gap-2">
      <PartTitle>Pick up where you left off</PartTitle>
      {shown.map((job) => {
        const title = job.title || 'Handwritten notes';
        const status = importStatusLabel(job);
        const icon: IconName =
          job.status === 'ready' ? 'checkmark-done-outline' : job.status === 'failed' || job.status === 'cancelled' ? 'alert-circle-outline' : 'hourglass-outline';
        return (
          <View key={job.id} className="flex-row items-center gap-2 rounded-2xl border border-line bg-card p-3">
            <Pressable
              onPress={() => onOpen(job.id)}
              accessibilityRole="button"
              accessibilityLabel={`${title}: ${status}. Open`}
              className="flex-1 flex-row items-center gap-3"
            >
              <View className="h-10 w-10 items-center justify-center rounded-xl bg-primary-soft">
                <Icon name={icon} size={20} color={colors.primary} />
              </View>
              <View className="flex-1">
                <Text className="text-base font-semibold text-ink" numberOfLines={1}>
                  {title}
                </Text>
                <Text className="text-sm text-muted">{`${status} · ${pagesLabel(job.pageCount)}`}</Text>
              </View>
            </Pressable>
            <SmallButton icon="trash-outline" label={`Remove ${title}`} onPress={() => void remove(job.id)} />
          </View>
        );
      })}
    </View>
  );
}
