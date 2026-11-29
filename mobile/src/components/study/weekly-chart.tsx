import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { plural, scaled } from '@/components/ui';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import type { Week } from '@/lib/study-stats';

const PLOT_HEIGHT = scaled(140);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const MEASURES = [
  { key: 'seconds', label: 'Time' },
  { key: 'cards', label: 'Cards' },
] as const;

type Measure = (typeof MEASURES)[number]['key'];

const shortDate = (date: Date) => `${MONTHS[date.getMonth()]} ${date.getDate()}`;
const format = (measure: Measure, value: number) =>
  measure === 'seconds' ? formatStudyTotal(value) : plural(value, 'card');

/** One bar per week, of study time or cards reviewed. Tap a bar to read it. */
export function WeeklyChart({ weeks }: { weeks: Week[] }) {
  const [measure, setMeasure] = useState<Measure>('seconds');
  const [selected, setSelected] = useState(weeks.length - 1); // this week until you tap one

  const max = Math.max(...weeks.map((week) => week[measure]));
  const week = weeks[selected];
  const title = (index: number) => (index === weeks.length - 1 ? 'This week' : `Week of ${shortDate(weeks[index].start)}`);

  return (
    <View>
      <View className="mb-3 flex-row gap-2">
        {MEASURES.map(({ key, label }) => (
          <Pressable
            key={key}
            onPress={() => setMeasure(key)}
            accessibilityRole="button"
            accessibilityState={{ selected: measure === key }}
            className={`rounded-full px-4 py-1.5 ${measure === key ? 'bg-primary' : 'bg-card'}`}
          >
            <Text className={`text-sm font-semibold ${measure === key ? 'text-white' : 'text-ink'}`}>{label}</Text>
          </Pressable>
        ))}
      </View>

      {/* The tapped week */}
      <View accessibilityLiveRegion="polite" className="mb-3 flex-row items-center justify-between rounded-2xl bg-card px-3 py-2">
        <Text className="text-sm font-semibold text-ink">{title(selected)}</Text>
        <Text className="text-sm text-ink">
          {format(measure, week[measure])} · {plural(week.days, 'day')}
        </Text>
      </View>

      <Text className="mb-1 text-xs text-muted">{max > 0 ? `Most: ${format(measure, max)}` : 'Nothing yet'}</Text>
      <View className="flex-row border-b border-line" style={{ height: PLOT_HEIGHT }}>
        {weeks.map((w, i) => (
          // The whole column can be tapped, so short bars are as easy to hit as tall ones.
          <Pressable
            key={w.start.getTime()}
            onPress={() => setSelected(i)}
            accessibilityRole="button"
            accessibilityState={{ selected: i === selected }}
            accessibilityLabel={`${title(i)}: ${format(measure, w[measure])}`}
            className="flex-1 items-center justify-end"
          >
            <View
              className={`w-1/2 rounded-t ${i === selected ? 'bg-primary' : 'bg-calm'}`}
              // A week with a little study still shows a sliver.
              style={{ height: w[measure] > 0 ? Math.max(3, (w[measure] / max) * PLOT_HEIGHT) : 0 }}
            />
          </Pressable>
        ))}
      </View>
      <View className="mt-1 flex-row justify-between">
        <Text className="text-xs text-muted">{shortDate(weeks[0].start)}</Text>
        <Text className="text-xs text-muted">This week</Text>
      </View>
    </View>
  );
}
