import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { plural, scaled, useColors } from '@/components/ui';
import type { DayActivity } from '@/data/activity';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import { addDays, dayKey, MONTHS, WEEKDAYS } from '@/lib/dates';
import { goalLevel, goalsOn, UNDER_GOAL, type GoalChange } from '@/lib/goals';

// Like GitHub's contribution graph: one column per week (Sunday at the top), one square per day.
// A day that reached its daily goal is filled, darker the longer the study, so the filled squares
// are exactly the streak days; a day with some study under the goal is only outlined in yellow.
const CELL = scaled(20); // square size
const GAP = scaled(5);
const DAY_LABEL_WIDTH = scaled(46);
const MONTH_LABEL_HEIGHT = scaled(26);
const DAY_LABELS: Record<number, string> = { 1: 'Mon', 3: 'Wed', 5: 'Fri' };


/**
 * How much was studied, whatever the goal (the statistics' volume grid): 0 = no study, 1–4 = cards
 * reviewed that day, or minutes studied (whichever shows more, so a long session on a few hard
 * cards still counts). The streak grids use goalLevel instead.
 */
export function activityLevel(cards: number, seconds = 0): number {
  const minutes = seconds / 60;
  if (cards <= 0 && seconds <= 0) return 0;
  if (cards >= 20 || minutes >= 60) return 4;
  if (cards >= 10 || minutes >= 30) return 3;
  if (cards >= 5 || minutes >= 10) return 2;
  return 1;
}

/** "Tue, Nov 24", or "Today" / "Yesterday". */
export function dayTitle(day: Date, today: Date): string {
  const key = dayKey(day);
  if (key === dayKey(today)) return 'Today';
  if (key === dayKey(addDays(today, -1))) return 'Yesterday';
  return `${WEEKDAYS[day.getDay()]}, ${MONTHS[day.getMonth()]} ${day.getDate()}`;
}

/** One day's study in words, e.g. "1 h 05 min · 12 cards". */
export function describeDay(activity: Pick<DayActivity, 'cards' | 'seconds'> | undefined): string {
  const cards = activity?.cards ?? 0;
  const seconds = activity?.seconds ?? 0;
  if (cards <= 0 && seconds <= 0) return 'No study';
  const parts: string[] = [];
  if (seconds > 0) parts.push(formatStudyTotal(seconds));
  if (cards > 0) parts.push(plural(cards, 'card'));
  return parts.join(' · ');
}

/**
 * One day's study and where it stood against its daily goal: "1 h 05 min · goal met",
 * "24 min · 14 cards · 6 min short of goal", or "10 min · 20 min to go" today, which isn't over.
 */
export function describeGoalDay(
  activity: Pick<DayActivity, 'cards' | 'seconds'> | undefined,
  goalMinutes: number,
  isToday: boolean,
): string {
  const study = describeDay(activity);
  if (goalLevel(activity, goalMinutes) === 0) return study;
  const missing = goalMinutes * 60 - (activity?.seconds ?? 0);
  if (missing <= 0) return `${study} · goal met`;
  return `${study} · ${Math.ceil(missing / 60)} min ${isToday ? 'to go' : 'short of goal'}`;
}

type Props = {
  /** Study per day, keyed "YYYY-MM-DD". */
  activity: ReadonlyMap<string, DayActivity>;
  /** The daily goal over time: each day is judged against the goal it had. */
  goals: GoalChange[];
  /** Days a streak freeze covered, ringed with a dashed line. */
  frozen?: ReadonlySet<string>;
  today: Date;
  /** Show this many weeks (scrolling sideways if they don't fit), instead of as many as fit. */
  showWeeks?: number;
};

export function ActivityHeatmap({ activity, goals, frozen, today, showWeeks }: Props) {
  const colors = useColors();
  const [width, setWidth] = useState(0);
  const [selected, setSelected] = useState<string | null>(null); // tapped day, "YYYY-MM-DD"

  // As many whole weeks as fit; the last column is the current week.
  const weeks = showWeeks ?? Math.max(1, Math.floor((width - DAY_LABEL_WIDTH + GAP) / (CELL + GAP)));
  const firstDay = addDays(today, -today.getDay() - (weeks - 1) * 7); // a Sunday
  const columns = Array.from({ length: weeks }, (_, week) =>
    Array.from({ length: 7 }, (_, weekday) => addDays(firstDay, week * 7 + weekday)),
  );

  // Month name above the first week that starts in a new month (skip if too close to the last one).
  const monthLabels: { week: number; label: string }[] = [];
  columns.forEach((days, week) => {
    const month = days[0].getMonth();
    const previous = monthLabels[monthLabels.length - 1];
    const isNewMonth = week === 0 ? days[0].getDate() <= 7 : columns[week - 1][0].getMonth() !== month;
    if (isNewMonth && (!previous || week - previous.week >= 3)) {
      monthLabels.push({ week, label: MONTHS[month] });
    }
  });

  const todayKey = dayKey(today);
  let studiedDays = 0;
  let shownDays = 0;
  let shownSeconds = 0;
  for (const days of columns) {
    for (const day of days) {
      if (day > today) continue;
      shownDays += 1;
      const entry = activity.get(dayKey(day));
      if (entry) {
        studiedDays += 1;
        shownSeconds += entry.seconds;
      }
    }
  }

  // The tapped day (today until you tap one).
  const selectedKey = selected ?? todayKey;
  const [y, m, d] = selectedKey.split('-').map(Number);
  const selectedDay = new Date(y, m - 1, d);
  const dayText = (key: string) =>
    frozen?.has(key)
      ? 'Streak freeze used'
      : describeGoalDay(activity.get(key), goalsOn(goals, key).dailyMinutes, key === todayKey);

  return (
    <View testID="activity-heatmap" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 ? (
        <View>
          <Grid scroll={showWeeks !== undefined}>
          {/* Month labels */}
          <View style={{ height: MONTH_LABEL_HEIGHT }}>
            {monthLabels.map(({ week, label }) => (
              <Text
                key={`${week}-${label}`}
                className="absolute text-xs text-muted"
                style={{ left: DAY_LABEL_WIDTH + week * (CELL + GAP) }}
              >
                {label}
              </Text>
            ))}
          </View>

          <View className="flex-row">
            {/* Mon / Wed / Fri */}
            <View style={{ width: DAY_LABEL_WIDTH }}>
              {Array.from({ length: 7 }, (_, weekday) => (
                <View key={weekday} style={{ height: CELL, marginBottom: GAP }} className="justify-center">
                  <Text className="text-xs text-muted">{DAY_LABELS[weekday] ?? ''}</Text>
                </View>
              ))}
            </View>

            {/* Squares */}
            {columns.map((days, week) => (
              <View key={week} style={{ marginRight: week < weeks - 1 ? GAP : 0 }}>
                {days.map((day) => {
                  const key = dayKey(day);
                  const future = day > today && key !== todayKey;
                  const level = goalLevel(activity.get(key), goalsOn(goals, key).dailyMinutes);
                  const under = level === UNDER_GOAL;
                  const isSelected = key === selectedKey;
                  const isFrozen = frozen?.has(key) ?? false;
                  // One ring at a time: the tapped day, a freeze, under the goal, then today.
                  const ring = isSelected
                    ? { width: 2.5, color: colors.primary }
                    : isFrozen
                      ? { width: 1.5, color: colors.primary }
                      : under
                        ? { width: 1.5, color: colors.heatShort }
                        : key === todayKey
                          ? { width: 1.5, color: colors.ink }
                          : null;
                  return (
                    <Pressable
                      key={key}
                      disabled={future}
                      onPress={() => setSelected(key)}
                      hitSlop={GAP / 2}
                      accessibilityRole="button"
                      accessibilityState={{ selected: isSelected }}
                      accessibilityLabel={`${dayTitle(day, today)}: ${dayText(key)}`}
                      style={{
                        width: CELL,
                        height: CELL,
                        marginBottom: GAP,
                        borderRadius: scaled(5),
                        backgroundColor: future ? 'transparent' : colors.heat[under ? 0 : level],
                        borderWidth: ring?.width ?? 0,
                        borderStyle: isFrozen && !isSelected ? 'dashed' : 'solid',
                        borderColor: ring?.color ?? 'transparent',
                      }}
                    />
                  );
                })}
              </View>
            ))}
          </View>

          </Grid>

          {/* The tapped day */}
          <View
            accessibilityLiveRegion="polite"
            className="mt-1 flex-row items-center justify-between rounded-2xl bg-card px-3 py-2"
          >
            <Text className="text-sm font-semibold text-ink">{dayTitle(selectedDay, today)}</Text>
            <Text className="ml-3 shrink text-right text-sm text-ink">{dayText(selectedKey)}</Text>
          </View>

          {/* Summary and legend (the legend moves under the summary when they don't fit side by side) */}
          <View className="mt-3 flex-row flex-wrap items-center justify-between gap-y-2">
            <Text
              className="text-xs text-muted"
              accessibilityLabel={`Studied on ${plural(studiedDays, 'day')} of the last ${plural(shownDays, 'day')}`}
            >
              {studiedDays} of {plural(shownDays, 'day')}
              {shownSeconds > 0 ? ` · ${formatStudyTotal(shownSeconds)}` : ''}
            </Text>
            <View
              accessible
              accessibilityLabel="Outlined: studied, but under the daily goal. Filled: goal met, darker the longer you studied."
              className="flex-row items-center"
              style={{ gap: GAP }}
            >
              <Text className="text-xs text-muted">Under goal</Text>
              <View
                style={{
                  width: CELL,
                  height: CELL,
                  borderRadius: scaled(5),
                  backgroundColor: colors.heat[0],
                  borderWidth: 1.5,
                  borderColor: colors.heatShort,
                }}
              />
              <Text className="ml-2 text-xs text-muted">Goal met</Text>
              {[2, 3, 4].map((level) => (
                <View
                  key={level}
                  style={{ width: CELL, height: CELL, borderRadius: scaled(5), backgroundColor: colors.heat[level] }}
                />
              ))}
              <Text className="text-xs text-muted">More</Text>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** The squares, in a sideways scroll that starts at the newest end when asked. */
function Grid({ scroll, children }: { scroll: boolean; children: ReactNode }) {
  const ref = useRef<ComponentRef<typeof ScrollView>>(null);
  if (!scroll) return <View>{children}</View>;
  return (
    <ScrollView ref={ref} horizontal onContentSizeChange={() => ref.current?.scrollToEnd({ animated: false })}>
      <View>{children}</View>
    </ScrollView>
  );
}
