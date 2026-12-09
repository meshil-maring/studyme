import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState, type ReactNode, type Ref } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, Switch, Text, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiUsageLine } from '@/components/ai/ai-parts';
import { openImageSource } from '@/components/notes/note-images';
import { Button, Icon, type IconName, useColors } from '@/components/ui';
import { ImageViewer } from '@/components/ui/image-viewer';
import { getFolderPath } from '@/data/folders';
import { openFile } from '@/lib/attachment-files';
import { importProgress, stepsFor, type StepId } from '@/lib/handwriting-import';
import { filesApi } from '@/services/files-api';
import type { ImportMode } from '@/services/handwriting-import-api';

// Parts of the handwritten notes import (app/handwriting-import.tsx).

const TOP_LEVEL = 'Notes (top level)';

/** The screen: what scrolls, and the buttons along the bottom with the AI credits left today. */
export function ImportFrame({
  children,
  footer,
  wide = false,
  scrollRef,
}: {
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  scrollRef?: Ref<ScrollViewInstance>;
}) {
  const insets = useSafeAreaInsets();
  const width = wide ? 'max-w-6xl' : 'max-w-2xl';
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView
        ref={scrollRef}
        className="flex-1"
        contentContainerClassName={`w-full ${width} self-center gap-3 px-4 pb-8 pt-2`}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl gap-2 self-center">
          {footer}
          <AiUsageLine />
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

/** A small button beside the main one along the bottom: an icon over a short word, e.g. Edit. */
export function FooterAction({
  icon,
  label,
  accessibilityLabel,
  active = false,
  disabled = false,
  onPress,
}: {
  icon: IconName;
  label: string;
  accessibilityLabel: string;
  /** Shown as on, e.g. Refine once the AI version is the one saved. */
  active?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, selected: active }}
      className={`min-w-16 items-center justify-center gap-0.5 rounded-2xl border px-2.5 ${
        active ? 'border-primary bg-primary-soft' : 'border-line bg-card active:bg-surface'
      }`}
    >
      <Icon name={icon} size={20} color={disabled ? colors.faint : colors.primary} />
      <Text className={`text-xs font-semibold ${disabled ? 'text-muted' : active ? 'text-primary' : 'text-ink'}`}>{label}</Text>
    </Pressable>
  );
}

/** A heading over a part of the screen. */
export function PartTitle({ children }: { children: ReactNode }) {
  return <Text className="mt-2 px-1 text-lg font-extrabold text-ink">{children}</Text>;
}

/** A choice that is on or off, e.g. "Quiz tab". */
export function OptionRow({
  label,
  hint,
  value,
  onChange,
  disabled,
}: {
  label: string;
  hint: string;
  value: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}) {
  const colors = useColors();
  return (
    <View className="flex-row items-center gap-3 py-1.5">
      <View className="flex-1">
        <Text className={`text-base font-semibold ${disabled ? 'text-muted' : 'text-ink'}`}>{label}</Text>
        <Text className="text-xs text-muted">{hint}</Text>
      </View>
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        trackColor={{ true: colors.primary }}
      />
    </View>
  );
}

/** "Save in: Biology › Cells", with Change. A folder no longer on this device shows as the top level. */
export function SaveInRow({ folderId, onChange }: { folderId: string | null; onChange: () => void }) {
  const colors = useColors();
  const db = useSQLiteContext();
  const [label, setLabel] = useState(TOP_LEVEL);
  useEffect(() => {
    let live = true;
    void getFolderPath(db, folderId).then((path) => {
      if (live) setLabel(path.length ? path.map((f) => f.name).join(' › ') : TOP_LEVEL);
    });
    return () => {
      live = false;
    };
  }, [db, folderId]);
  return (
    <View className="gap-1.5">
      <Text className="px-1 text-sm font-bold text-ink">Save in</Text>
      <Pressable
        onPress={onChange}
        accessibilityRole="button"
        accessibilityLabel={`Folder: ${label}. Change`}
        className="flex-row items-center gap-3 rounded-xl border border-line bg-card px-3 py-3 active:bg-surface"
      >
        <Icon name="folder-outline" size={20} color={colors.primary} />
        <Text className="flex-1 text-base text-ink" numberOfLines={1}>
          {label}
        </Text>
        <Text className="text-sm font-semibold text-primary">Change</Text>
      </Pressable>
    </View>
  );
}

/** What the import is doing: each step, ticked off as it is done, and a bar for how far along it is. */
export function ImportSteps({
  mode,
  step,
  progress,
  detail,
}: {
  mode: ImportMode;
  step: StepId;
  progress?: number;
  /** Under the step being done, e.g. "Page 3 of 8". */
  detail?: string;
}) {
  const colors = useColors();
  const steps = stepsFor(mode);
  const at = steps.findIndex((s) => s.id === step);
  const percent = Math.round((progress ?? importProgress(null)) * 100);
  return (
    <View className="gap-4 rounded-3xl border border-line bg-card p-5">
      <View
        accessibilityRole="progressbar"
        accessibilityLabel="Import progress"
        accessibilityValue={{ min: 0, max: 100, now: percent }}
        className="h-2.5 overflow-hidden rounded-full bg-surface"
      >
        <View className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
      </View>
      <View className="gap-3">
        {steps.map((s, i) => {
          const done = step === 'done' || i < at;
          const current = !done && i === at;
          return (
            <View key={s.id} className="flex-row items-center gap-3">
              <View className="h-6 w-6 items-center justify-center">
                {done ? (
                  <Icon name="checkmark-circle" size={22} color={colors.calm} />
                ) : current ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <Icon name="ellipse-outline" size={20} color={colors.faint} />
                )}
              </View>
              <View className="flex-1">
                <Text className={`text-base ${current ? 'font-bold text-ink' : done ? 'text-ink' : 'text-muted'}`}>{s.label}</Text>
                {current && detail ? <Text className="text-sm text-muted">{detail}</Text> : null}
              </View>
            </View>
          );
        })}
      </View>
    </View>
  );
}

/** Links to the account's files (pages, drawings, reference pictures) while the screen shows them. */
export function useFileUrls(keys: string[]): Record<string, string> {
  const wanted = [...new Set(keys)].sort();
  const urls = useQuery({
    queryKey: ['handwriting-import-files', wanted],
    queryFn: () => filesApi.downloadUrls(wanted),
    enabled: wanted.length > 0,
    // Download links last an hour or more; fetch new ones well before that.
    staleTime: 20 * 60_000,
  });
  return urls.data ?? {};
}

/** A picture of a page or a drawing: tap it to see it full screen. `uri` is null while its link loads. */
export function Picture({
  uri,
  label,
  ratio,
  caption,
  sourceUrl,
}: {
  uri: string | null;
  label: string;
  /** Width / height, when known. */
  ratio?: number | null;
  caption?: string;
  sourceUrl?: string | null;
}) {
  const colors = useColors();
  const [open, setOpen] = useState<number | null>(null);
  const [loaded, setLoaded] = useState<number | null>(null);
  const shape = ratio ?? loaded ?? 3 / 4;
  return (
    <View className="gap-1.5">
      {uri ? (
        <Pressable
          onPress={() => setOpen(0)}
          accessibilityRole="imagebutton"
          accessibilityLabel={`${label}. Tap to see it full screen`}
          className="w-full overflow-hidden rounded-xl border border-line bg-white"
        >
          <Image
            source={{ uri }}
            contentFit="contain"
            style={{ width: '100%', aspectRatio: shape }}
            onLoad={(e) => {
              if (e.source.width > 0 && e.source.height > 0) setLoaded(e.source.width / e.source.height);
            }}
            accessibilityLabel={label}
          />
        </Pressable>
      ) : (
        <View className="w-full items-center justify-center rounded-xl border border-line bg-surface" style={{ aspectRatio: shape }}>
          <ActivityIndicator color={colors.primary} />
        </View>
      )}
      {caption ? <Text className="px-1 text-xs leading-4 text-muted">{caption}</Text> : null}
      {sourceUrl ? (
        <Pressable onPress={() => openImageSource(sourceUrl)} accessibilityRole="link" className="px-1">
          <Text className="text-xs font-semibold text-primary">Where this picture is from</Text>
        </Pressable>
      ) : null}
      {uri ? (
        <ImageViewer
          images={[{ key: label, uri, name: label, caption: caption ?? null, altText: label }]}
          index={open}
          onIndexChange={setOpen}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </View>
  );
}

/** A page of a PDF: which page of which file, with a way to open the PDF (pages of a PDF have no picture here). */
export function PdfPageCard({
  name,
  pdfPage,
  local,
  url,
}: {
  name: string;
  pdfPage: number | null;
  /** This device's copy, when it was picked here. */
  local?: string;
  /** A download link, otherwise. */
  url?: string;
}) {
  const colors = useColors();
  const open = () => {
    if (local) void openFile(local, 'application/pdf', name).catch(() => {});
    else if (url) void Linking.openURL(url).catch(() => {});
  };
  return (
    <View className="items-center gap-3 rounded-xl border border-line bg-card px-4 py-6">
      <Icon name="document-text-outline" size={40} color={colors.primary} />
      <Text className="text-center text-base font-semibold text-ink">{pdfPage ? `Page ${pdfPage} of ${name}` : name}</Text>
      {local || url ? <Button label="Open the PDF" icon="open-outline" variant="secondary" onPress={open} /> : null}
    </View>
  );
}
