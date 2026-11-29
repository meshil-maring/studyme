// The pieces of the Stats screen: number tiles, the activity grid, the weekly bars, the daily
// goal ring, the drop-down and the list of sections.
import Ionicons from '@expo/vector-icons/Ionicons';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { Image } from 'expo-image';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { Modal, Pressable, Text, View, type ViewStyle } from 'react-native';

import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { activityLevel, dayTitle, describeDay } from '@/components/study/activity-heatmap';
import { scaled } from '@/components/ui';
import type { DayActivity } from '@/data/activity';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import { addDays, dayKey, MONTHS, shortDate } from '@/lib/dates';
import { svgDataUri } from '@/lib/svg';

export type DashboardIcon = ComponentProps<typeof MaterialCommunityIcons>['name'];

export function Glyph({ name, size, color }: { name: DashboardIcon; size: number; color: string }) {
  return <MaterialCommunityIcons name={name} size={scaled(size)} color={color} />;
}

export function Panel({ children, style, highlight = false }: { children: ReactNode; style?: ViewStyle; highlight?: boolean }) {
  const colors = useDashboardColors();
  return (
    <View
      className="rounded-2xl p-3"
      style={[
        { borderWidth: 1, borderColor: highlight ? colors.accent : colors.line, backgroundColor: highlight ? colors.accentSoft : colors.card },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function StatTile({ icon, value, label, highlight }: { icon: DashboardIcon; value: string; label: string; highlight?: boolean }) {
  const colors = useDashboardColors();
  return (
    <View accessible accessibilityLabel={`${label}: ${value}`} className="min-w-[45%] flex-1">
      <Panel highlight={highlight}>
        <View className="flex-row items-center gap-3 py-0.5">
          <Glyph name={icon} size={44} color={highlight ? colors.accent : colors.ink} />
          <View className="flex-1">
            <Text className="text-xl font-extrabold" style={{ color: colors.ink }} numberOfLines={1}>
              {value}
            </Text>
            <Text className="text-sm" style={{ color: colors.muted }} numberOfLines={1}>
              {label}
            </Text>
          </View>
        </View>
      </Panel>
    </View>
  );
}

/** A button showing what is picked; tapping it lists the other choices. */
export function Dropdown<T extends string>({
  options,
  value,
  onChange,
  icon,
  label,
}: {
  options: readonly { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
  icon?: DashboardIcon;
  /** What is being chosen, for screen readers. */
  label: string;
}) {
  const colors = useDashboardColors();
  const [open, setOpen] = useState(false);
  const picked = options.find((o) => o.key === value)!;
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${picked.label}`}
        hitSlop={8}
        className="flex-row items-center gap-1.5 rounded-xl px-3 py-2"
        style={{ borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card }}
      >
        {icon ? <Glyph name={icon} size={22} color={colors.ink} /> : null}
        <Text className="text-sm font-semibold" style={{ color: colors.ink }}>
          {picked.label}
        </Text>
        <Glyph name="chevron-down" size={22} color={colors.ink} />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable className="flex-1 items-center justify-center bg-black/60 px-8" onPress={() => setOpen(false)} accessibilityLabel="Close">
          <View className="w-full max-w-xs gap-1 rounded-2xl p-2" style={{ backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line }}>
            {options.map((option) => (
              <Pressable
                key={option.key}
                onPress={() => {
                  onChange(option.key);
                  setOpen(false);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: option.key === value }}
                className="flex-row items-center justify-between rounded-xl px-4 py-3"
              >
                <Text className="text-base font-semibold" style={{ color: option.key === value ? colors.accent : colors.ink }}>
                  {option.label}
                </Text>
                {option.key === value ? <Glyph name="check" size={24} color={colors.accent} /> : null}
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

const DAY_LABEL_WIDTH = scaled(46);
const GAP = 1.5;

/** 0 none, 1 low, 2 medium, 3 high. */
const heatLevel = (entry: DayActivity | undefined) => [0, 1, 2, 2, 3][activityLevel(entry?.cards ?? 0, entry?.seconds ?? 0)];
/** The shade of colors.heat shown for each of those four. */
const HEAT_SHADES = [0, 1, 2, 4];

/** `months` of study as one small square a day, all in view. Tap a square to read the day. */
export function YearGrid({ activity, today, months }: { activity: ReadonlyMap<string, DayActivity>; today: Date; months: number }) {
  const colors = useDashboardColors();
  const [width, setWidth] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);

  const from = new Date(today.getFullYear(), today.getMonth() - months, today.getDate() + 1);
  const first = addDays(from, -from.getDay()); // a Sunday
  const columns: Date[][] = [];
  for (let start = first; start <= today; start = addDays(start, 7)) {
    columns.push(Array.from({ length: 7 }, (_, i) => addDays(start, i)));
  }
  const cell = width > 0 ? Math.min(scaled(26), (width - DAY_LABEL_WIDTH - GAP * (columns.length - 1)) / columns.length) : 0;
  // A month's name over the first week that starts in it, with room between names.
  const names: { week: number; label: string }[] = [];
  columns.forEach((days, week) => {
    const isNew = week > 0 && columns[week - 1][0].getMonth() !== days[0].getMonth();
    if (isNew) names.push({ week, label: MONTHS[days[0].getMonth()] });
  });

  const picked = selected ? columns.flat().find((d) => dayKey(d) === selected) : undefined;

  return (
    <View testID="year-grid" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {cell > 0 ? (
        <>
          <View style={{ height: scaled(26) }}>
            {names.map(({ week, label }) => (
              <Text
                key={week}
                className="absolute text-xs"
                style={{ left: Math.min(DAY_LABEL_WIDTH + week * (cell + GAP), width - scaled(36)), color: colors.muted }}
              >
                {label}
              </Text>
            ))}
          </View>
          <View className="flex-row">
            <View style={{ width: DAY_LABEL_WIDTH }}>
              {['', 'Mon', '', 'Wed', '', 'Fri', ''].map((day, i) => (
                <View key={i} style={{ height: cell, marginBottom: GAP }} className="justify-center">
                  {day ? (
                    <Text className="text-xs" style={{ color: colors.muted, lineHeight: scaled(18) }}>
                      {day}
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
            {columns.map((days, week) => (
              <View key={week} style={{ marginRight: week < columns.length - 1 ? GAP : 0 }}>
                {days.map((day) => {
                  const key = dayKey(day);
                  const shown = day >= from && day <= today;
                  return (
                    <Pressable
                      key={key}
                      disabled={!shown}
                      onPress={() => setSelected(key)}
                      accessibilityRole="button"
                      accessibilityLabel={shown ? `${shortDate(day)}: ${describeDay(activity.get(key))}` : undefined}
                      style={{
                        width: cell,
                        height: cell,
                        marginBottom: GAP,
                        borderRadius: 1.5,
                        backgroundColor: shown ? colors.heat[HEAT_SHADES[heatLevel(activity.get(key))]] : 'transparent',
                        borderWidth: key === selected ? 1 : 0,
                        borderColor: colors.ink,
                      }}
                    />
                  );
                })}
              </View>
            ))}
          </View>
        </>
      ) : null}
      <View className="mt-2 flex-row flex-wrap items-center gap-3">
        {['No study', 'Low', 'Medium', 'High'].map((label, i) => (
          <View key={label} className="flex-row items-center gap-1.5">
            <View className="h-3 w-3" style={{ borderRadius: 2, backgroundColor: colors.heat[HEAT_SHADES[i]] }} />
            <Text className="text-xs" style={{ color: colors.muted }}>
              {label}
            </Text>
          </View>
        ))}
      </View>
      {picked ? (
        <Text accessibilityLiveRegion="polite" className="mt-2 text-xs font-semibold" style={{ color: colors.ink }}>
          {dayTitle(picked, today)}: {describeDay(activity.get(dayKey(picked)))}
        </Text>
      ) : null}
    </View>
  );
}

const PLOT = scaled(150);

/** The top of the bar chart's scale, and how to write it: a round number of hours or minutes. */
export function chartScale(maxSeconds: number) {
  const hours = maxSeconds > 3600;
  const unit = hours ? 3600 : 60;
  const steps = 3;
  const step = Math.max(hours ? 1 : 5, Math.ceil(maxSeconds / unit / steps / (hours ? 1 : 5)) * (hours ? 1 : 5));
  return {
    top: step * steps * unit,
    ticks: Array.from({ length: steps + 1 }, (_, i) => (i === 0 ? '0' : `${step * i}${hours ? 'h' : 'm'}`)).reverse(),
  };
}

/** A bar of study time for each day, against hour or minute lines. */
export function WeekBars({ days }: { days: { key: string; label: string; seconds: number }[] }) {
  const colors = useDashboardColors();
  const { top, ticks } = chartScale(Math.max(0, ...days.map((d) => d.seconds)));
  return (
    <View className="flex-row">
      <View className="justify-between pr-1.5" style={{ height: PLOT + scaled(18), marginTop: -scaled(9) }}>
        {ticks.map((tick) => (
          <Text key={tick} className="text-right text-xs" style={{ color: colors.muted, lineHeight: scaled(18) }}>
            {tick}
          </Text>
        ))}
      </View>
      <View className="flex-1">
        <View style={{ height: PLOT }}>
          {ticks.map((tick, i) => (
            <View key={tick} className="absolute left-0 right-0" style={{ top: (PLOT / (ticks.length - 1)) * i, height: 1, backgroundColor: colors.line }} />
          ))}
          <View className="flex-1 flex-row items-end">
            {days.map((day) => (
              <View key={day.key} accessible accessibilityLabel={`${day.label}: ${formatStudyTotal(day.seconds)}`} className="flex-1 items-center">
                <View
                  className="rounded-t-md"
                  style={{
                    width: '62%',
                    height: day.seconds > 0 ? Math.max(3, (day.seconds / top) * PLOT) : 0,
                    experimental_backgroundImage: `linear-gradient(to bottom, ${colors.accent}, ${colors.accentDeep})`,
                    backgroundColor: colors.accent,
                  }}
                />
              </View>
            ))}
          </View>
        </View>
        <View className="mt-1 flex-row">
          {days.map((day) => (
            <Text key={day.key} className="flex-1 text-center text-xs" style={{ color: colors.ink }} numberOfLines={1}>
              {day.label}
            </Text>
          ))}
        </View>
      </View>
    </View>
  );
}

/** A ring filled `percent` of the way round, with the figure in the middle. */
export function GoalRing({ percent }: { percent: number }) {
  const colors = useDashboardColors();
  const size = scaled(130);
  const filled = Math.min(100, Math.max(0, percent));
  // A circle whose length is 100, so the dash is the percentage itself.
  const arc =
    filled > 0
      ? `<circle cx="21" cy="21" r="15.915" fill="none" stroke="${colors.accent}" stroke-width="4" stroke-linecap="round" stroke-dasharray="${filled} ${100 - filled}" transform="rotate(-90 21 21)"/>`
      : '';
  const uri = svgDataUri(
    `<svg viewBox="0 0 42 42" width="420" height="420"><circle cx="21" cy="21" r="15.915" fill="none" stroke="${colors.track}" stroke-width="4"/>${arc}</svg>`,
  )!;
  return (
    <View style={{ width: size, height: size }} className="items-center justify-center self-center">
      <Image source={{ uri }} style={{ position: 'absolute', width: size, height: size }} />
      <Text className="text-xl font-extrabold" style={{ color: colors.ink }}>
        {percent}%
      </Text>
    </View>
  );
}

/** One row of "Explore". */
export function ExploreRow({
  icon,
  title,
  detail,
  badge,
  onPress,
}: {
  icon: DashboardIcon;
  title: string;
  detail: string;
  badge?: string;
  onPress: () => void;
}) {
  const colors = useDashboardColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      className="flex-row items-center gap-4 rounded-2xl px-4 py-2.5 active:opacity-70"
      style={{ borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card }}
    >
      <Glyph name={icon} size={34} color={colors.ink} />
      <View className="flex-1">
        <View className="flex-row items-center gap-2">
          <Text className="text-base font-bold" style={{ color: colors.ink }}>
            {title}
          </Text>
          {badge ? (
            <View className="rounded-full px-2 py-0.5" style={{ backgroundColor: colors.accent }}>
              <Text className="text-xs font-extrabold" style={{ color: colors.onAccent }}>
                {badge}
              </Text>
            </View>
          ) : null}
        </View>
        <Text className="text-xs" style={{ color: colors.muted }}>
          {detail}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={scaled(22)} color={colors.ink} />
    </Pressable>
  );
}
