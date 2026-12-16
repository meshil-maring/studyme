// Text with its maths typeset, in place of <Text> for anything a card, quiz or answer says: LaTeX
// ($…$, $$…$$) and maths written as plain text ("μᵣ = Σ(x − x̄)ʳ / n", "2H₂ + O₂ → 2H₂O", see
// lib/plain-math.ts) are shown like a textbook's, on the phone (pictures) and the web (KaTeX).
import { Fragment, useState } from 'react';
import { Platform, StyleSheet, Text, type TextProps } from 'react-native';
import { Uniwind } from 'uniwind';

import { InlineFormula } from '@/components/ui/formula';
import { type Colors, useColors } from '@/components/ui/theme';
import { hasInlineMath, latexToText, splitInlineMath } from '@/lib/math-text';
import { typesetPlainMathCached } from '@/lib/plain-math';

/** A text's lines, its maths typeset ($…$); a blank line between steps of working is dropped. */
function mathLines(text: string, plainMath: boolean): string[] | null {
  const typeset = plainMath ? typesetPlainMathCached(text) : text;
  return hasInlineMath(typeset) ? typeset.replace(/\n{2,}/g, '\n').split('\n') : null;
}

const spokenLine = (line: string) => splitInlineMath(line).map((piece) => ('math' in piece ? latexToText(piece.math) : piece.text)).join('');

/** On phones a fixed line height (leading-6…) would cut a formula taller than the line: lines grow instead. */
const LEADING = /(?:^|\s)leading-\S+/g;
const fitLines = (className: string) => (Platform.OS === 'web' ? className : className.replace(LEADING, ' '));

/** The class names for a <Text> that holds InlineMath: without a fixed line height if it has maths. */
export function mathLineClass(className: string, ...texts: string[]): string {
  return texts.some((text) => mathLines(text, true)) ? fitLines(className) : className;
}

const SIZE_NAMES = ['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl'] as const;
/** The text sizes in src/global.css on a phone, in px, in case they can't be read. */
const PHONE_SIZES: Record<string, number> = { xs: 9, sm: 10, base: 12, lg: 14, xl: 16, '2xl': 18, '3xl': 22, '4xl': 26 };
let textSizes: Record<string, number> | null = null;

/** A size from the stylesheet: a number of px (phones), or "0.75rem" (the web). */
function pixels(value: unknown): number | null {
  if (typeof value === 'number' && value > 0) return value;
  const rem = typeof value === 'string' ? /^([\d.]+)(rem|px)$/.exec(value.trim()) : null;
  return rem ? Number(rem[1]) * (rem[2] === 'rem' ? 16 : 1) : null;
}

/** The px size of the text a class name gives (text-base…), as the app has it (larger on tablets). */
export function fontSizeOf(className: string): number {
  if (!textSizes) {
    const values = Uniwind.getCSSVariable(SIZE_NAMES.map((name) => `--text-${name}`)) as unknown[];
    textSizes = Object.fromEntries(SIZE_NAMES.map((name, i) => [name, pixels(values?.[i]) ?? PHONE_SIZES[name]]));
  }
  const name = /(?:^|\s)text-(xs|sm|base|lg|xl|2xl|3xl|4xl)(?=\s|$)/.exec(className)?.[1] ?? 'base';
  return textSizes[name];
}

const NOT_COLOURS = new Set(['left', 'right', 'center', 'justify', 'start', 'end', ...SIZE_NAMES]);

/** The colour of the text a class name gives (text-ink, text-white/75…), for its formulas. */
export function inkOf(className: string, colors: Colors): string {
  for (const [, name, alpha] of className.matchAll(/(?:^|\s)text-([a-z][a-z0-9-]*)(?:\/(\d+))?(?=\s|$)/g)) {
    if (NOT_COLOURS.has(name)) continue;
    if (name === 'white') return alpha ? `rgba(255,255,255,${Number(alpha) / 100})` : '#ffffff';
    if (name === 'black') return '#000000';
    const key = name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase()) as keyof Colors;
    const value = colors[key];
    if (typeof value === 'string') return value;
  }
  return colors.ink;
}

/**
 * The formula a line is all of ($$…$$, or $…$ with nothing else on the line, as a quiz option often
 * is): it is shown displayed, at full size, like a textbook's.
 */
export function aloneOnLine(line: string): string | null {
  const pieces = splitInlineMath(line).filter((piece) => 'math' in piece || piece.text.trim());
  return pieces.length === 1 && 'math' in pieces[0] ? pieces[0].math : null;
}

export type MathTextProps = Omit<TextProps, 'children'> & {
  children: string;
  className?: string;
  /** Typeset maths written as plain text too (x̄ = Σx / n). Default: yes. */
  plainMath?: boolean;
  /** The formulas' colour, when the text's isn't a class (text-ink…) or in its style. */
  color?: string;
};

/**
 * Text, with its formulas typeset; it takes the same props as <Text>. A formula that is a whole
 * line is shown displayed (full-size fractions), made smaller if it is too wide for the line. In a
 * preview of a line or two, formulas are readable text instead, so the line can end in "…".
 */
export function MathText({ children, className = '', style, numberOfLines, plainMath = true, color, onLayout, ...rest }: MathTextProps) {
  const colors = useColors();
  const [width, setWidth] = useState(0);
  const lines = mathLines(children, plainMath);
  if (!lines) {
    return (
      <Text className={className} style={style} numberOfLines={numberOfLines} onLayout={onLayout} {...rest}>
        {children}
      </Text>
    );
  }
  const spoken = lines.map(spokenLine).join('\n');
  const native = Platform.OS !== 'web';
  if (native && numberOfLines !== undefined && numberOfLines <= 2) {
    return (
      <Text className={className} style={style} numberOfLines={numberOfLines} onLayout={onLayout} {...rest}>
        {spoken}
      </Text>
    );
  }
  const fontSize = fontSizeOf(className);
  const ink = color ?? (StyleSheet.flatten(style)?.color as string | undefined) ?? inkOf(className, colors);
  return (
    <Text
      className={fitLines(className)}
      style={style}
      numberOfLines={numberOfLines}
      accessibilityLabel={spoken}
      onLayout={(event) => {
        setWidth(event.nativeEvent.layout.width);
        onLayout?.(event);
      }}
      {...rest}
    >
      {lines.map((line, i) => {
        const own = aloneOnLine(line);
        const pieces = own
          ? [<InlineFormula key="own" latex={own} fontSize={fontSize} color={ink} ownLine maxWidth={width} silent />]
          : splitInlineMath(line).map((piece, j) =>
              'math' in piece ? (
                <InlineFormula key={j} latex={piece.math} display={piece.display} fontSize={fontSize} color={ink} silent />
              ) : (
                piece.text
              ),
            );
        return (
          <Fragment key={i}>
            {i > 0 ? '\n' : null}
            {pieces}
          </Fragment>
        );
      })}
    </Text>
  );
}

/**
 * A text's pieces with its maths typeset, for inside a <Text> of the size and colour given by
 * `className` (give that <Text> mathLineClass(className, text) as its class names).
 */
export function InlineMath({ text, className = '', color }: { text: string; className?: string; color?: string }) {
  const colors = useColors();
  const lines = mathLines(text, true);
  if (!lines) return text;
  const fontSize = fontSizeOf(className);
  const ink = color ?? inkOf(className, colors);
  return lines.map((line, i) => (
    <Fragment key={i}>
      {i > 0 ? '\n' : null}
      {splitInlineMath(line).map((piece, j) =>
        'math' in piece ? <InlineFormula key={j} latex={piece.math} display={piece.display} fontSize={fontSize} color={ink} /> : piece.text,
      )}
    </Fragment>
  ));
}
