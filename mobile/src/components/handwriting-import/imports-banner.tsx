import { QueryClientContext, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useContext, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

import { Icon, useColors } from '@/components/ui';
import { currentStep, importProgress, importStatusLabel, isWorking } from '@/lib/handwriting-import';
import { useOptionalAccount } from '@/providers/account-context';
import { importApi, importsKey, type ImportStatus, type ImportSummary } from '@/services/handwriting-import-api';

// Handwritten notes imports that aren't notes yet, shown above the folders and notes
// (components/notes/folder-browser.tsx), so one being read in the background can be found again.

/** Being read, ready to check, or stopped by a problem. A cancelled one is only on the import screen. */
const SHOWN: ReadonlySet<ImportStatus> = new Set(['queued', 'processing', 'ready', 'failed']);

/** Most imports listed here; the rest are on the import screen ("See all"). */
const MOST = 3;

/** How often the list is asked about while an import is being read and the list is on screen. */
const POLL_MS = 5000;

/** The imports shown in a folder: every one at the top level, inside a folder the ones its note goes in. */
export function importsShownIn(imports: readonly ImportSummary[], folderId: string | null): ImportSummary[] {
  return imports.filter((job) => SHOWN.has(job.status) && (folderId === null || job.folderId === folderId));
}

/**
 * Imports of handwritten notes not saved as notes yet: tapping one opens it, to see how far it has got,
 * or to check it and save it. Nothing for a guest, or where there is no query cache (some tests).
 */
export function ImportsInProgress({ folderId }: { folderId: string | null }) {
  const client = useContext(QueryClientContext);
  const userId = useOptionalAccount()?.user?.id ?? null;
  if (!client || !userId) return null;
  return <ImportCards userId={userId} folderId={folderId} />;
}

function ImportCards({ userId, folderId }: { userId: string; folderId: string | null }) {
  const client = useQueryClient();
  // Asked about again while on screen only: the Notes tab stays open behind other screens.
  const [focused, setFocused] = useState(false);
  const list = useQuery({
    queryKey: importsKey(userId),
    queryFn: importApi.list,
    staleTime: 15_000,
    retry: false,
    refetchInterval: (query) => (focused && (query.state.data?.imports ?? []).some((job) => isWorking(job)) ? POLL_MS : false),
  });

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      // Back on the list: an import may have been read meanwhile.
      void client.refetchQueries({ queryKey: importsKey(userId), stale: true, type: 'active' });
      return () => setFocused(false);
    }, [client, userId]),
  );

  const shown = importsShownIn(list.data?.imports ?? [], folderId);
  if (shown.length === 0) return null;
  return (
    <View className="gap-2">
      {shown.slice(0, MOST).map((job) => (
        <ImportCard key={job.id} job={job} />
      ))}
      {shown.length > MOST ? (
        <Pressable
          onPress={() => router.push('/handwriting-import')}
          accessibilityRole="button"
          className="self-start rounded-full px-2 py-1 active:bg-surface"
        >
          <Text className="text-sm font-semibold text-primary">{`See all ${shown.length} imports`}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** "Recognizing handwriting · page 2 of 5", "Ready to check · 5 pages", "Stopped". */
function statusLine(job: ImportSummary): string {
  const pages = `${job.pageCount} ${job.pageCount === 1 ? 'page' : 'pages'}`;
  if (job.status === 'ready') return `Ready to check · ${pages}. Tap to check it and save it.`;
  if (job.status === 'failed') return `${importStatusLabel(job)} · Tap to see why and try again.`;
  const reading = currentStep(job) === 'reading' && job.pageCount > 0;
  return `${importStatusLabel(job)} · ${reading ? `page ${Math.min(job.pagesDone + 1, job.pageCount)} of ${job.pageCount}` : pages}`;
}

function ImportCard({ job }: { job: ImportSummary }) {
  const colors = useColors();
  const working = isWorking(job);
  const stopped = job.status === 'failed';
  const title = job.title || 'Handwritten notes';
  const line = statusLine(job);
  const percent = Math.round(importProgress(job) * 100);
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/handwriting-import', params: { importId: job.id } })}
      accessibilityRole="button"
      accessibilityLabel={`Handwritten notes import, ${title}. ${line}`}
      accessibilityLiveRegion="polite"
      className={`gap-2 rounded-2xl border px-3 py-2.5 active:opacity-80 ${
        stopped ? 'border-alert/40 bg-alert/10' : 'border-primary/30 bg-primary-soft'
      }`}
    >
      <View className="flex-row items-center gap-3">
        {working ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <Icon
            name={stopped ? 'alert-circle-outline' : 'checkmark-done-outline'}
            size={20}
            color={stopped ? colors.alert : colors.primary}
          />
        )}
        <View className="flex-1">
          <Text className="text-sm font-semibold text-ink" numberOfLines={1}>
            {title}
          </Text>
          <Text className="text-xs text-muted">{line}</Text>
        </View>
        <Icon name="chevron-forward" size={18} color={colors.muted} />
      </View>
      {working ? (
        // Only to look at: the card is one button, and its label says how far it has got.
        <View className="h-1.5 overflow-hidden rounded-full bg-card">
          <View className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
        </View>
      ) : null}
    </Pressable>
  );
}
