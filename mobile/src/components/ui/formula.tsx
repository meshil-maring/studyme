// Formulas on Android and iOS, typeset like KaTeX on the web: each is an SVG picture drawn from
// KaTeX's own layout and font outlines (lib/math-svg.ts), shown with expo-image like a diagram.
// The website shows KaTeX's HTML instead (formula.web.tsx); both files take the same props.
import { Image } from 'expo-image';
import { memo, useState } from 'react';
import { ScrollView, Text, View, useWindowDimensions } from 'react-native';

import { mathPictures, mathPictureSvg, type MathPicture } from '@/lib/math-svg';
import { latexToText } from '@/lib/math-text';
import { utf8ToBase64 } from '@/lib/svg';

export type FormulaProps = {
  latex: string;
  /** The size of the text around it, in px (the system's text size setting is added here). */
  fontSize: number;
  /** Its colour: the text's. */
  color: string;
};

export type InlineFormulaProps = FormulaProps & {
  /** Displayed style: full-size fractions and sums ($$…$$). */
  display?: boolean;
  /** Alone on its line: one picture, made smaller if it is wider than `maxWidth`. */
  ownLine?: boolean;
  maxWidth?: number;
  /** Not read out by itself: the text it is in has the whole text, formulas too, as its label. */
  silent?: boolean;
};

/** Never smaller than this to fit, so it stays readable (wider ones scroll or are cut). */
const MIN_FIT = 0.6;

const uriOf = (picture: MathPicture, color: string) => `data:image/svg+xml;base64,${utf8ToBase64(mathPictureSvg(picture, color))}`;

/** What can't be typeset (a mistake in the LaTeX) is shown as readable text. */
function Unreadable({ latex }: { latex: string }) {
  return <Text style={{ fontStyle: 'italic' }}>{latexToText(latex)}</Text>;
}

/**
 * A formula in a line of text: put it inside a <Text>. Its pictures sit on the line's baseline (a
 * picture in text sits on it, so each is moved down by its depth), and the line can wrap between
 * them, where KaTeX would break it (after = or +).
 */
export const InlineFormula = memo(function InlineFormula({
  latex,
  fontSize,
  color,
  display = false,
  ownLine = false,
  maxWidth = 0,
  silent = false,
}: InlineFormulaProps) {
  const { fontScale } = useWindowDimensions();
  if (!latex.trim()) return null;
  const em = fontSize * fontScale;
  const label = silent ? undefined : latexToText(latex);
  if (ownLine) {
    const picture = mathPictures(latex, true)?.[0];
    if (!picture) return <Unreadable latex={latex} />;
    const fit = maxWidth > 0 && picture.width * em > maxWidth ? Math.max(MIN_FIT, maxWidth / (picture.width * em)) : 1;
    // Alone on its line, it needn't line up with any text: it sits on the line, like a picture.
    return (
      <Image
        source={{ uri: uriOf(picture, color) }}
        contentFit="fill"
        cachePolicy="memory"
        accessibilityLabel={label}
        style={{ width: picture.width * em * fit, height: picture.height * em * fit }}
      />
    );
  }
  const pictures = mathPictures(display ? `\\displaystyle ${latex}` : latex, false);
  if (!pictures) return <Unreadable latex={latex} />;
  return pictures.map((picture, i) => (
    <Image
      key={i}
      source={{ uri: uriOf(picture, color) }}
      contentFit="fill"
      cachePolicy="memory"
      accessibilityLabel={i === 0 ? label : undefined}
      style={{ width: picture.width * em, height: picture.height * em, transform: [{ translateY: picture.descent * em }] }}
    />
  ));
});

/** A formula on its own (a note's $$…$$ line): centred, and scrolling sideways if it is too wide. */
export const BlockFormula = memo(function BlockFormula({ latex, fontSize, color }: FormulaProps) {
  const { fontScale } = useWindowDimensions();
  const [space, setSpace] = useState(0);
  if (!latex.trim()) return null;
  const picture = mathPictures(latex, true)?.[0];
  const label = latexToText(latex);
  if (!picture) {
    return (
      <Text testID="math-block" style={{ fontSize: fontSize * fontScale, color, fontStyle: 'italic', textAlign: 'center' }}>
        {label}
      </Text>
    );
  }
  const em = fontSize * fontScale;
  // A little too wide: a little smaller. Much too wide: it scrolls.
  const fit = space > 0 && picture.width * em > space ? Math.max(0.8, space / (picture.width * em)) : 1;
  return (
    <View testID="math-block" className="my-1" accessible accessibilityLabel={label} onLayout={(e) => setSpace(e.nativeEvent.layout.width)}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
        <Image
          source={{ uri: uriOf(picture, color) }}
          contentFit="fill"
          cachePolicy="memory"
          style={{ width: picture.width * em * fit, height: picture.height * em * fit }}
        />
      </ScrollView>
    </View>
  );
});
