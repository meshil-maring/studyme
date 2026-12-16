// Formulas on the website: KaTeX's own HTML, with its stylesheet and fonts from the site
// (/katex/<version>/, copied there on install by scripts/copy-katex.mjs; the browser fetches only
// the fonts a formula uses). The phone app draws the same formulas as pictures (formula.tsx); both
// files take the same props.
//
// Safety: KaTeX builds the markup from the LaTeX and escapes all text in it; with trust off,
// commands that could add links, classes, styles or pictures are refused (see textbook/math.tsx).
import katex from 'katex';
import { memo } from 'react';
import { Text, View } from 'react-native';

import { renderMath } from '@/components/textbook/math';
import { latexToText } from '@/lib/math-text';

import type { FormulaProps, InlineFormulaProps } from './formula';

export type { FormulaProps, InlineFormulaProps } from './formula';

const KATEX_HREF = `/katex/${katex.version}/katex.min.css`;
// A displayed formula's room above and below (KaTeX's own is a whole line), and wide ones scroll.
// One alone on a line of text lines up as the text does (KaTeX centres it), as on the phones.
const FORMULA_CSS =
  '.sm-formula-own .katex-display{margin:0.15em 0;padding:0.15em 0;overflow-x:auto;overflow-y:hidden;text-align:inherit}' +
  '.sm-formula-own .katex-display>.katex{text-align:inherit}' +
  '.sm-formula-block{overflow-x:auto;overflow-y:hidden;padding:0.15em 0}' +
  '.sm-formula-block .katex-display{margin:0}';

/** React puts these in <head> once, however many formulas there are. */
function Styles() {
  return (
    <>
      <link rel="stylesheet" href={KATEX_HREF} precedence="low" />
      <style href="studyme-formula-1" precedence="medium">
        {FORMULA_CSS}
      </style>
    </>
  );
}

function Unreadable({ latex }: { latex: string }) {
  return <Text style={{ fontStyle: 'italic' }}>{latexToText(latex)}</Text>;
}

/** A formula in a line of text: put it inside a <Text>. It takes the text's size and colour. */
export const InlineFormula = memo(function InlineFormula({ latex, display = false, ownLine = false }: InlineFormulaProps) {
  if (!latex.trim()) return null;
  const result = ownLine ? renderMath(latex, true) : renderMath(display ? `\\displaystyle ${latex}` : latex, false);
  if ('error' in result) return <Unreadable latex={latex} />;
  return (
    <>
      <Styles />
      <span className={ownLine ? 'sm-formula-own' : 'sm-formula'} dangerouslySetInnerHTML={{ __html: result.html }} />
    </>
  );
});

/** A formula on its own (a note's $$…$$ line): centred, and scrolling sideways if it is too wide. */
export const BlockFormula = memo(function BlockFormula({ latex, fontSize, color }: FormulaProps) {
  if (!latex.trim()) return null;
  const result = renderMath(latex, true);
  if ('error' in result) {
    return (
      <Text testID="math-block" style={{ fontSize, color, fontStyle: 'italic', textAlign: 'center' }}>
        {latexToText(latex)}
      </Text>
    );
  }
  return (
    <View testID="math-block" className="my-1">
      <Styles />
      <div className="sm-formula-block" style={{ fontSize, color }} dangerouslySetInnerHTML={{ __html: result.html }} />
    </View>
  );
});
