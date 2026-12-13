// Pieces the statistics screens are made of.
import { router, Stack } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';

import { Glyph, StatTile, type DashboardIcon } from '@/components/stats/dashboard-parts';
import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { StatsLook } from '@/components/stats/stats-look';
import { Button, EmptyState, scaled, useColors } from '@/components/ui';
import { headerOptions } from '@/lib/header-options';
import { useAppText } from '@/providers/app-text';
import type { StudyData } from '@/data/analytics';

type ScreenProps = {
  data: StudyData | null;
  failed: boolean;
  reload: () => void;
  /** Shown when nothing has been studied yet; leave out to show the screen anyway. */
  emptyText?: string;
  children: (data: StudyData) => ReactNode;
};

/** A scrolling statistics screen in the Stats look, with its loading, error and nothing-yet states. */
export function StatsScreen(props: ScreenProps) {
  const base = useColors();
  const colors = useDashboardColors();
  const appText = useAppText();
  return (
    <StatsLook>
      {/* The bar at the top matches the page. */}
      <Stack.Screen
        options={{
          ...headerOptions({ ...base, page: colors.page, ink: colors.ink }, appText),
          contentStyle: { backgroundColor: colors.page },
        }}
      />
      <StatsBody {...props} />
    </StatsLook>
  );
}

function StatsBody({ data, failed, reload, emptyText, children }: ScreenProps) {
  const colors = useColors();
  if (failed) {
    return (
      <View className="flex-1 bg-page">
        <EmptyState
          icon="alert-circle-outline"
          title="Couldn't load your stats"
          text="Your study history is safe. Try again."
          action={<Button label="Try again" onPress={reload} />}
        />
      </View>
    );
  }
  if (data === null) {
    return (
      <View className="flex-1 items-center justify-center bg-page">
        <ActivityIndicator color={colors.primary} accessibilityLabel="Loading" />
      </View>
    );
  }
  if (emptyText && data.activity.size === 0) {
    return (
      <View className="flex-1 bg-page">
        <EmptyState
          icon="flame-outline"
          title="No study yet"
          text={emptyText}
          action={<Button label="Go to flashcards" onPress={() => router.navigate('/flashcards')} />}
        />
      </View>
    );
  }
  return (
    <ScrollView className="flex-1 bg-page" contentContainerClassName="px-5 pb-10 pt-3">
      <View className="mx-auto w-full max-w-xl">{children(data)}</View>
    </ScrollView>
  );
}

export function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <View className="mt-5">
      <Text className="mb-2 text-lg font-extrabold text-ink">{title}</Text>
      <View className="gap-3 rounded-2xl border border-line bg-surface p-3">
        {children}
        {note ? <Text className="text-xs text-muted">{note}</Text> : null}
      </View>
    </View>
  );
}

/** Tiles two to a row. */
export function Tiles({ children }: { children: ReactNode }) {
  return <View className="flex-row flex-wrap gap-2.5">{children}</View>;
}

/** The same number tile as on the Stats screen. */
export function Tile(props: { icon: DashboardIcon; label: string; value: string; highlight?: boolean }) {
  return <StatTile {...props} />;
}

/** A label with its value on the right. The value never takes more than 60%, so the label always has room. */
export function Row({ label, detail, value, onPress }: { label: string; detail?: string; value?: string; onPress?: () => void }) {
  const colors = useColors();
  const body = (
    <>
      <View className="flex-1">
        <Text className="text-base font-bold text-ink">{label}</Text>
        {detail ? <Text className="text-xs text-muted">{detail}</Text> : null}
      </View>
      {value ? <Text className="max-w-[60%] text-right text-sm text-ink">{value}</Text> : null}
      {onPress ? <Glyph name="chevron-right" size={30} color={colors.ink} /> : null}
    </>
  );
  return onPress ? (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={6} className="flex-row items-center gap-3">
      {body}
    </Pressable>
  ) : (
    <View className="flex-row items-center justify-between gap-3">{body}</View>
  );
}

/** A label and value over a bar filled that far (0–100). */
export function Meter({ label, value, percent, accessibilityLabel }: { label: string; value: string; percent: number; accessibilityLabel?: string }) {
  return (
    <View accessible accessibilityLabel={accessibilityLabel ?? `${label}: ${value}`}>
      <View className="mb-1.5 flex-row justify-between gap-3">
        <Text className="flex-1 text-sm font-bold text-ink" numberOfLines={1}>
          {label}
        </Text>
        <Text className="text-sm text-ink">{value}</Text>
      </View>
      <View className="h-2.5 overflow-hidden rounded-full bg-line">
        <View className="h-2.5 rounded-full bg-primary" style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
      </View>
    </View>
  );
}

/** A row of choices, one picked. */
export function Choices<T extends string>({ options, value, onChange }: { options: readonly { key: T; label: string }[]; value: T; onChange: (key: T) => void }) {
  return (
    <View className="flex-row flex-wrap gap-2">
      {options.map((option) => (
        <Pressable
          key={option.key}
          onPress={() => onChange(option.key)}
          accessibilityRole="button"
          accessibilityState={{ selected: value === option.key }}
          hitSlop={6}
          className={`rounded-xl border px-4 py-2 ${value === option.key ? 'border-primary bg-primary' : 'border-line bg-surface'}`}
        >
          <Text className={`text-sm font-semibold ${value === option.key ? 'text-white' : 'text-ink'}`}>{option.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Previous / next around the name of what is shown, e.g. a month. */
export function Pager({ label, onPrevious, onNext }: { label: string; onPrevious?: () => void; onNext?: () => void }) {
  return (
    <View className="flex-row items-center justify-between">
      <PagerButton icon="chevron-left" label="Earlier" onPress={onPrevious} />
      <Text accessibilityLiveRegion="polite" className="text-base font-bold text-ink">
        {label}
      </Text>
      <PagerButton icon="chevron-right" label="Later" onPress={onNext} />
    </View>
  );
}

function PagerButton({ icon, label, onPress }: { icon: DashboardIcon; label: string; onPress?: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !onPress }}
      hitSlop={10}
      className="h-10 w-10 items-center justify-center rounded-xl border border-line bg-card"
    >
      <Glyph name={icon} size={30} color={onPress ? colors.ink : colors.faint} />
    </Pressable>
  );
}

/**
 * A number changed with − and +. `name` is what screen readers call it when `label` alone could be
 * mistaken for another on the screen (several "Hour"s).
 */
export function Stepper({
  label,
  name = label,
  value,
  text,
  step,
  min,
  max,
  onChange,
}: {
  label: string;
  name?: string;
  value: number;
  text: string;
  step: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <View className="flex-row items-center justify-between gap-3">
      <Text className="flex-1 text-sm font-semibold text-ink">{label}</Text>
      <PagerLike sign="−" label={`Less: ${name}`} disabled={value <= min} onPress={() => onChange(Math.max(min, value - step))} />
      <Text className="w-20 text-center text-sm text-ink">{text}</Text>
      <PagerLike sign="+" label={`More: ${name}`} disabled={value >= max} onPress={() => onChange(Math.min(max, value + step))} />
    </View>
  );
}

function PagerLike({ sign, label, disabled, onPress }: { sign: string; label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      hitSlop={10}
      className="h-10 w-10 items-center justify-center rounded-xl border border-line bg-card"
    >
      <Text className={`text-lg font-bold ${disabled ? 'text-muted' : 'text-ink'}`}>{sign}</Text>
    </Pressable>
  );
}

const PLOT_HEIGHT = scaled(120);

export type Bar = { key: string; label: string; value: number; text: string };

/** One series of bars. Tap a bar to read it; the last one with something is read at first. */
export function BarChart({ bars }: { bars: Bar[] }) {
  const [picked, setPicked] = useState<string | null>(null);
  const max = Math.max(0, ...bars.map((b) => b.value));
  const lastWithValue = [...bars].reverse().find((b) => b.value > 0) ?? bars[bars.length - 1];
  const selected = bars.find((b) => b.key === picked) ?? lastWithValue;
  if (!selected) return null;
  return (
    <View>
      <View accessibilityLiveRegion="polite" className="mb-3 flex-row items-center justify-between gap-3 rounded-2xl bg-card px-3 py-2">
        <Text className="text-sm font-semibold text-ink">{selected.label}</Text>
        <Text className="text-sm text-ink">{selected.text}</Text>
      </View>
      <View className="flex-row border-b border-line" style={{ height: PLOT_HEIGHT }}>
        {bars.map((bar) => (
          <Pressable
            key={bar.key}
            onPress={() => setPicked(bar.key)}
            accessibilityRole="button"
            accessibilityState={{ selected: bar.key === selected.key }}
            accessibilityLabel={`${bar.label}: ${bar.text}`}
            className="flex-1 items-center justify-end"
          >
            <View
              className={`w-2/3 rounded-t ${bar.key === selected.key ? 'bg-primary' : 'bg-calm'}`}
              style={{ height: bar.value > 0 ? Math.max(3, (bar.value / max) * PLOT_HEIGHT) : 0 }}
            />
          </Pressable>
        ))}
      </View>
      <View className="mt-1 flex-row justify-between">
        <Text className="text-xs text-muted">{bars[0].label}</Text>
        <Text className="text-xs text-muted">{bars[bars.length - 1].label}</Text>
      </View>
    </View>
  );
}
