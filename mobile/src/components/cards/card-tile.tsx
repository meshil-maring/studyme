import { Pressable, Text, View } from 'react-native';

import { Icon, RatingBadge, ratingColors, useColors } from '@/components/ui';
import { MathText } from '@/components/ui/math-text';
import { RichText, useNoteFont } from '@/components/ui/rich-text';
import { Tick } from '@/components/ui/select-mode';
import type { Card } from '@/data/types';
import { ratingOf } from '@/lib/revision';

/**
 * A card in the grid or compact view. Tap it to see the answer; its other actions are
 * behind ⋮. In select mode (picked is given) a tap ticks it instead.
 */
export function CardTile({
  card,
  number,
  view,
  shown,
  picked,
  onToggleAnswer,
  onTogglePicked,
  onStartSelecting,
  onMenu,
}: {
  card: Card;
  number: number;
  view: 'grid' | 'compact';
  shown: boolean;
  picked?: boolean;
  onToggleAnswer: () => void;
  onTogglePicked: () => void;
  onStartSelecting: () => void;
  onMenu: () => void;
}) {
  const colors = useColors();
  const font = useNoteFont();
  const selecting = picked !== undefined;
  const grid = view === 'grid';
  const rating = ratingOf(card);
  const star = card.favoritedAt !== null ? <Icon name="star" size={16} color={colors.warning} /> : null;
  const menu = selecting ? null : (
    <Pressable
      onPress={onMenu}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={`More for ${card.front}`}
      className="h-10 w-10 items-center justify-center rounded-full active:bg-surface"
    >
      <Icon name="ellipsis-vertical" size={20} color={colors.muted} />
    </Pressable>
  );

  return (
    <View
      className={`overflow-hidden rounded-2xl border bg-card ${picked ? 'border-2 border-primary' : 'border-line'} ${
        grid ? 'flex-1' : 'flex-1 flex-row items-start'
      }`}
    >
      {/* Coloured edge: how this card felt last time (grey = new). */}
      <View className="absolute bottom-0 left-0 top-0 w-1.5" style={{ backgroundColor: ratingColors[rating] }} />
      <Pressable
        onPress={selecting ? onTogglePicked : onToggleAnswer}
        onLongPress={selecting ? undefined : onStartSelecting}
        delayLongPress={350}
        accessibilityRole={selecting ? 'checkbox' : 'button'}
        accessibilityState={selecting ? { checked: picked } : { expanded: shown }}
        accessibilityLabel={card.front}
        accessibilityHint={selecting ? undefined : 'Tap to show or hide the answer, press and hold to select'}
        className={grid ? 'flex-1 gap-2 p-3 pl-4' : 'flex-1 flex-row items-center gap-3 py-2.5 pl-4 pr-1'}
      >
        {grid ? (
          <>
            <View className="flex-row items-center gap-2">
              {selecting ? (
                <View className="-m-2">
                  <Tick picked={picked} />
                </View>
              ) : (
                <Text className="text-xs font-extrabold text-primary">{number}</Text>
              )}
              <RatingBadge rating={rating} />
              {star}
            </View>
            {shown && !selecting ? (
              <View className="min-h-20 rounded-xl bg-primary-soft p-2">
                <RichText text={card.back} plainMath />
              </View>
            ) : (
              <MathText className="min-h-20 text-base font-medium leading-6 text-ink" style={font} numberOfLines={5}>
                {card.front}
              </MathText>
            )}
          </>
        ) : (
          <>
            {selecting ? <Tick picked={picked} /> : <Text className="w-6 text-xs font-extrabold text-primary">{number}</Text>}
            <View className="flex-1 gap-2">
              <MathText className="text-base font-medium text-ink" style={font} numberOfLines={shown ? undefined : 1}>
                {card.front}
              </MathText>
              {shown && !selecting ? (
                <View className="rounded-xl bg-primary-soft p-2">
                  <RichText text={card.back} plainMath />
                </View>
              ) : null}
            </View>
            {star}
          </>
        )}
      </Pressable>
      {grid && menu ? <View className="items-end px-1 pb-1">{menu}</View> : menu}
    </View>
  );
}
