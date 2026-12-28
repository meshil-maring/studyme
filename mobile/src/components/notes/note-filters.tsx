import { useSQLiteContext } from 'expo-sqlite';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { TagChip } from '@/components/tags/tag-chip';
import { useColors, type IconName } from '@/components/ui';
import { FilterButton, FilterChip } from '@/components/ui/filter-sheet';
import type { NoteFilters } from '@/data/notes';
import { listTags } from '@/data/tags';
import type { TagWithCount } from '@/data/types';
import { STUDY_MARKS } from '@/lib/study-marks';

/** The note filters, and whether to list only folders or only notes. */
export type Filters = NoteFilters & { show: 'all' | 'folders' | 'notes' };

export const NO_FILTERS: Filters = { show: 'all', favoritesOnly: false, aiOnly: false, styles: [], marks: [], tagIds: [] };

const SHOW_FILTERS: { show: Exclude<Filters['show'], 'all'>; label: string; icon: IconName }[] = [
  { show: 'folders', label: 'Folders only', icon: 'folder-outline' },
  { show: 'notes', label: 'Notes only', icon: 'documents-outline' },
];

const STYLE_FILTERS: { style: NoteFilters['styles'][number]; label: string; icon: IconName }[] = [
  { style: 'plain', label: 'Plain', icon: 'document-text-outline' },
  { style: 'cornell', label: 'Cornell', icon: 'list-outline' },
  { style: 'handwritten', label: 'Handwritten', icon: 'brush-outline' },
];

/** The list with the value added, or taken out if it was there. */
function toggled<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export function countFilters(filters: Filters): number {
  return (
    Number(filters.show !== 'all') +
    Number(filters.favoritesOnly) +
    Number(filters.aiOnly) +
    filters.styles.length +
    filters.marks.length +
    filters.tagIds.length
  );
}

/** The filter button beside the search button: folders or notes, favourites, AI-written, marks, note type and tags. */
export function NoteFilterButton({ filters, onChange }: { filters: Filters; onChange: (next: Filters) => void }) {
  const colors = useColors();
  const db = useSQLiteContext();
  const [tags, setTags] = useState<TagWithCount[]>([]);

  return (
    <FilterButton
      title="Filter notes"
      compact
      active={countFilters(filters)}
      onClear={() => onChange(NO_FILTERS)}
      // Read when the sheet opens, so new tags are there.
      onOpen={() => listTags(db).then(setTags)}
    >
      <View className="gap-2">
        <Text className="text-sm font-bold text-muted">Show</Text>
        <View className="flex-row flex-wrap gap-2">
          {SHOW_FILTERS.map(({ show, label, icon }) => (
            <FilterChip
              key={show}
              label={label}
              icon={icon}
              color={colors.primary}
              on={filters.show === show}
              onPress={() => {
                if (filters.show === show) onChange({ ...filters, show: 'all' });
                // Folders have no author, marks, type or tags, so those filters are turned off.
                else if (show === 'folders') onChange({ ...NO_FILTERS, show, favoritesOnly: filters.favoritesOnly });
                else onChange({ ...filters, show });
              }}
            />
          ))}
        </View>
      </View>
      <View className="flex-row flex-wrap gap-2">
        <FilterChip
          label="Favourites"
          icon={filters.favoritesOnly ? 'star' : 'star-outline'}
          color={colors.warning}
          on={filters.favoritesOnly}
          onPress={() => onChange({ ...filters, favoritesOnly: !filters.favoritesOnly })}
        />
        {filters.show === 'folders' ? null : (
          <FilterChip
            label="Written by AI"
            icon="sparkles-outline"
            color={colors.cta}
            on={filters.aiOnly}
            onPress={() => onChange({ ...filters, aiOnly: !filters.aiOnly })}
          />
        )}
      </View>
      {filters.show === 'folders' ? null : (
        <>
          <View className="gap-2">
            <Text className="text-sm font-bold text-muted">Marked as</Text>
            <View className="flex-row flex-wrap gap-2">
              {STUDY_MARKS.map(({ key, label, icon, color }) => (
                <FilterChip
                  key={key}
                  label={label}
                  icon={icon}
                  color={color}
                  on={filters.marks.includes(key)}
                  onPress={() => onChange({ ...filters, marks: toggled(filters.marks, key) })}
                />
              ))}
            </View>
          </View>
          <View className="gap-2">
            <Text className="text-sm font-bold text-muted">Type</Text>
            <View className="flex-row flex-wrap gap-2">
              {STYLE_FILTERS.map(({ style, label, icon }) => (
                <FilterChip
                  key={style}
                  label={label}
                  icon={icon}
                  color={colors.primary}
                  on={filters.styles.includes(style)}
                  onPress={() => onChange({ ...filters, styles: toggled(filters.styles, style) })}
                />
              ))}
            </View>
          </View>
          {tags.length > 0 ? (
            <View className="gap-2">
              <Text className="text-sm font-bold text-muted">Tags</Text>
              <View className="flex-row flex-wrap gap-2">
                {tags.map((tag) => (
                  <TagChip
                    key={tag.id}
                    tag={tag}
                    size="md"
                    selected={filters.tagIds.includes(tag.id)}
                    onPress={() => onChange({ ...filters, tagIds: toggled(filters.tagIds, tag.id) })}
                  />
                ))}
              </View>
            </View>
          ) : null}
        </>
      )}
    </FilterButton>
  );
}
