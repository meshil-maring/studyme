import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { AiGate } from '@/components/ai/ai-parts';
import { ImportProgress } from '@/components/handwriting-import/import-progress';
import { ImportReview } from '@/components/handwriting-import/import-review';
import { ImportSetup } from '@/components/handwriting-import/import-setup';
import { Button, EmptyState, useColors } from '@/components/ui';
import type { PickedCopy } from '@/data/handwriting-import';
import { isWorking } from '@/lib/handwriting-import';
import { AiRequestError } from '@/services/ai-api';
import { importApi, type HandwritingImport } from '@/services/handwriting-import-api';

/** How often an import being read is asked about: quickly at first, then less often. */
const pollEvery = (checks: number) => (checks < 5 ? 1500 : 3000);

const importKey = (id: string | null) => ['handwriting-import', id] as const;

/**
 * Importing handwritten notes: photos (taken now or picked) and PDFs of handwritten pages become a
 * typed note. The student puts the pages in order and picks how the note is made; the server reads
 * them with AI in the background. Then they check what it read (uncertain words highlighted, next to
 * the page), fix what needs fixing and save it in a folder with its tabs, like any note.
 * URL: /handwriting-import[?folderId=…][&importId=…] (importId: pick up an import started before)
 */
export default function HandwritingImportScreen() {
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Import handwritten notes' }} />
      <AiGate>
        <Importer />
      </AiGate>
    </View>
  );
}

function Importer() {
  const colors = useColors();
  const client = useQueryClient();
  const params = useLocalSearchParams<{ folderId?: string; importId?: string }>();
  const [following, setFollowing] = useState<string | null>(params.importId ?? null);
  // Where the files picked on this device are, to show them and keep them with the note.
  const [picked, setPicked] = useState<ReadonlyMap<string, PickedCopy>>(new Map());
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // Bumped to start again with an empty page list.
  const [round, setRound] = useState(0);

  const job = useQuery({
    queryKey: importKey(following),
    queryFn: () => importApi.get(following!),
    enabled: following !== null,
    refetchInterval: (query) => (isWorking(query.state.data ?? null) ? pollEvery(query.state.dataUpdateCount) : false),
    retry: (failures, error) => !(error instanceof AiRequestError && error.status === 404) && failures < 2,
  });

  // Once the import has been read, the AI credits left today have changed. And whenever it moves on,
  // the imports shown above the notes (components/handwriting-import/imports-banner.tsx) say so.
  const status = job.data?.status;
  useEffect(() => {
    if (status === 'ready' || status === 'failed') void client.invalidateQueries({ queryKey: ['ai-status'] });
    if (status) void client.invalidateQueries({ queryKey: ['handwriting-imports'] });
  }, [client, status]);

  function started(view: HandwritingImport) {
    client.setQueryData(importKey(view.id), view);
    setFollowing(view.id);
    void client.invalidateQueries({ queryKey: ['handwriting-imports'] });
  }

  async function act(work: () => Promise<HandwritingImport>) {
    setBusy(true);
    setActionError(null);
    try {
      const view = await work();
      client.setQueryData(importKey(view.id), view);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  /** Back to choosing pages, throwing this import away. */
  async function startOver(id: string) {
    setBusy(true);
    await importApi.discard(id).catch(() => {});
    setBusy(false);
    setActionError(null);
    setPicked(new Map());
    setFollowing(null);
    setRound((r) => r + 1);
    void client.invalidateQueries({ queryKey: ['handwriting-imports'] });
  }

  if (following === null) {
    return (
      <ImportSetup
        key={round}
        folderId={params.folderId ?? null}
        onPicked={(fileId, copy) => setPicked((all) => new Map(all).set(fileId, copy))}
        onRemoved={(fileId) =>
          setPicked((all) => {
            const rest = new Map(all);
            rest.delete(fileId);
            return rest;
          })
        }
        onStarted={started}
        onOpen={setFollowing}
      />
    );
  }

  const view = job.data;
  if (!view) {
    if (job.isError) {
      const gone = job.error instanceof AiRequestError && job.error.status === 404;
      return (
        <EmptyState
          icon={gone ? 'document-outline' : 'cloud-offline-outline'}
          title={gone ? 'This import is gone' : "Can't reach StudyMeAI"}
          text={gone ? 'Unsaved imports are kept for a week. Start a new one.' : 'Check your internet connection and try again.'}
          action={
            gone ? (
              <Button label="Start a new import" icon="add" onPress={() => setFollowing(null)} />
            ) : (
              <Button label="Try again" icon="refresh" variant="secondary" onPress={() => void job.refetch()} />
            )
          }
        />
      );
    }
    return <ActivityIndicator className="flex-1" color={colors.primary} />;
  }

  if (view.status === 'saved') {
    return (
      <EmptyState
        icon="checkmark-done-outline"
        title="Saved as a note"
        text="This import is in your notes already."
        action={
          view.noteId ? (
            <Button label="Open the note" icon="document-text-outline" onPress={() => router.replace({ pathname: '/note/[id]', params: { id: view.noteId! } })} />
          ) : undefined
        }
      />
    );
  }

  if (view.status === 'draft') {
    // Started on another visit, but its pages were never sent to be read.
    return (
      <EmptyState
        icon="images-outline"
        title="This import wasn't started"
        text="Choose its pages again to import them."
        action={<Button label="Choose pages" icon="images-outline" disabled={busy} onPress={() => void startOver(view.id)} />}
      />
    );
  }

  if (view.status === 'ready' && view.result) {
    return (
      <ImportReview
        job={view}
        result={view.result}
        picked={picked}
        onSaved={(noteId) => {
          void client.invalidateQueries({ queryKey: ['handwriting-imports'] });
          router.replace({ pathname: '/note/[id]', params: { id: noteId } });
        }}
        onDiscarded={() => {
          void client.invalidateQueries({ queryKey: ['handwriting-imports'] });
          router.back();
        }}
      />
    );
  }

  return (
    <ImportProgress
      job={view}
      busy={busy}
      error={actionError}
      onCancel={() => void act(() => importApi.cancel(view.id))}
      onRetry={() => void act(() => importApi.retry(view.id))}
      onStartOver={() => void startOver(view.id)}
    />
  );
}
