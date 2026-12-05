// Copied from mobile/src/lib/math-html.ts by scripts/copy-app-files.ts. Don't change it here: change
// the app's file, then run npm run share:copy.
// Formulas typeset as MathML, for pages made outside the app's screens: a note shared as a PDF,
// and the page a shared link opens (the server renders it with a copy of this file, see
// backend/src/share/app/). MathML needs no fonts or stylesheet: browsers and phones' web views
// draw it themselves, so a PDF made offline and a page that loads nothing else both show the maths.
//
// Safety: as in the textbook reader (components/textbook/math.tsx), KaTeX builds the markup from
// the LaTeX and escapes all text in it; with trust off, commands that could add links, classes,
// styles or pictures (\href, \url, \htmlClass, \includegraphics…) are refused.
import katex from 'katex';
import 'katex/contrib/mhchem'; // \ce{H2O} and \pu{…} for chemistry

/** Shorthands common in course notes; the textbook reader uses the same ones. */
export const MATH_MACROS: Record<string, string> = {
  '\\R': '\\mathbb{R}',
  '\\N': '\\mathbb{N}',
  '\\Z': '\\mathbb{Z}',
  '\\Q': '\\mathbb{Q}',
  '\\C': '\\mathbb{C}',
  '\\dd': '\\mathrm{d}',
  '\\abs': '\\left\\lvert #1 \\right\\rvert',
  '\\norm': '\\left\\lVert #1 \\right\\rVert',
};

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * A formula as MathML. `display` sets it on its own line, centred. One that can't be typeset
 * shows its LaTeX as written, marked as code, so nothing is lost.
 */
export function mathToHtml(latex: string, display: boolean): string {
  try {
    return katex.renderToString(latex, {
      displayMode: display,
      output: 'mathml',
      throwOnError: true,
      trust: false,
      strict: 'ignore',
      maxSize: 40,
      maxExpand: 500,
      // Copied for every formula, so a \def in one can't leak into the next.
      macros: { ...MATH_MACROS },
    });
  } catch {
    return `<code class="math-error">${latex.replace(/[&<>"']/g, (ch) => ESCAPES[ch])}</code>`;
  }
}
