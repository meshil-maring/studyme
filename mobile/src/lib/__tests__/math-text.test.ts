import { hasInlineMath, latexToText, mendLatex, mendLatexDeep, splitInlineMath } from '@/lib/math-text';

describe('splitInlineMath', () => {
  it('finds $…$ and \\(…\\) formulas in a line', () => {
    expect(splitInlineMath('Since $x^2 + y^2 = z^2$ and \\(a>0\\).')).toEqual([
      { text: 'Since ' },
      { math: 'x^2 + y^2 = z^2' },
      { text: ' and ' },
      { math: 'a>0' },
      { text: '.' },
    ]);
  });

  it('leaves prices alone (Pandoc rules: no space inside the $, no digit after the closing one)', () => {
    expect(hasInlineMath('It costs $5 and $10.')).toBe(false);
    expect(hasInlineMath('Between $ 5 and 6 $')).toBe(false);
    expect(splitInlineMath('Pay $5, then $x$ more')).toEqual([{ text: 'Pay $5, then ' }, { math: 'x' }, { text: ' more' }]);
  });

  it('reads \\$ as a dollar sign', () => {
    expect(splitInlineMath('A \\$20 note')).toEqual([{ text: 'A $20 note' }]);
    expect(splitInlineMath('$\\$5 + x$')).toEqual([{ math: '\\$5 + x' }]);
  });

  it('reads $$…$$ inside a line as a formula in display style', () => {
    expect(splitInlineMath('so $$\\sum_{k=1}^n k$$ grows')).toEqual([
      { text: 'so ' },
      { math: '\\sum_{k=1}^n k', display: true },
      { text: ' grows' },
    ]);
  });

  it('keeps an unclosed $ as text', () => {
    expect(splitInlineMath('half $x')).toEqual([{ text: 'half $x' }]);
  });
});

describe('latexToText', () => {
  it('reads fractions, roots, powers and Greek letters', () => {
    expect(latexToText('x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}')).toBe('x=(-b±√(b²-4ac))/(2a)');
    expect(latexToText('\\alpha + \\beta = \\pi')).toBe('α + β = π');
    expect(latexToText('a_1')).toBe('a₁');
    expect(latexToText('e^{i\\pi}')).toBe('e^(iπ)');
  });

  it('reads integrals, sums, limits and sets', () => {
    expect(latexToText('\\int_a^b f(x)\\,dx')).toBe('∫ₐ^b f(x) dx'.replace('ₐ', '_a'));
    expect(latexToText('\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1')).toBe('lim_(x → 0) (sin x)/x = 1');
    expect(latexToText('x \\in \\mathbb{R}')).toBe('x ∈ ℝ');
  });

  it('keeps text and drops layout commands', () => {
    expect(latexToText('\\boxed{x=2\\quad\\text{or}\\quad x=\\frac12}')).toBe('x=2 or x=1/2');
    expect(latexToText('\\left( x \\right)')).toBe('( x )');
  });

  it('reads a formula whose commands JSON read as escapes', () => {
    expect(latexToText(misread(String.raw`\bar{X}=(\Sigma fm)/N`))).toBe('X̄=(Σ fm)/N');
    expect(latexToText(misread(String.raw`\frac{a}{b} \times \theta`))).toBe('a/b × θ');
    expect(latexToText(misread(String.raw`\lim_{x \to 0}`))).toBe('lim_(x → 0)');
    // A displayed equation over lines: "\neq" is mended, a line starting "u =" stays one.
    expect(latexToText(misread(String.raw`a \neq b\nu = 1`))).toBe('a ≠ b u = 1');
  });
});

/**
 * Text as JSON reads it when an AI app wrote its LaTeX with single backslashes: "\b", "\f", "\n",
 * "\r" and "\t" become a backspace, form feed, line break, return and tab; "\Sigma" stays (the
 * app's JSON reader doubles a backslash that can't start an escape).
 */
const misread = (text: string) => JSON.parse(`"${text.replace(/\\(?![bfnrt])/g, '\\\\').replace(/"/g, '\\"')}"`) as string;

describe('mendLatex', () => {
  it('puts back the commands JSON read as escapes', () => {
    // A card back as an AI app's JSON left it: it showed "□arX=(Σfm)/N".
    const card = String.raw`$\bar{X}=(\Sigma fm)/N$, where $m$ = class mid-value, $f$ = frequency, and $N=\Sigma f$.`;
    expect(misread(card)).not.toBe(card);
    expect(mendLatex(misread(card))).toBe(card);
    for (const text of [
      String.raw`$\frac{1}{2} \times \theta + \text{km}$ and $\rho\left(x\right)$`,
      String.raw`$\beta \to \infty$, $\tau = \tan x$`,
      String.raw`\begin{align} \bar{x} &= \frac{\sum x}{n} \end{align}`,
      String.raw`$a \neq b$, $\nu \ne 0$ and $\nabla f$`,
      String.raw`$$\lim_{x \to 0} \frac{\sin x}{x} = 1$$`,
    ]) {
      expect(mendLatex(misread(text))).toBe(text);
    }
  });

  it('puts back a line break or tab before a short name only inside a formula', () => {
    // A displayed equation over several lines, or on one.
    expect(mendLatex(misread(String.raw`$$\n\lim_{x \to 0} x\neq 1\n$$`))).toBe('$$\n\\lim_{x \\to 0} x\\neq 1\n$$');
    expect(mendLatex(misread(String.raw`\[ \lim_{x \to 0} f(x) \]`))).toBe(String.raw`\[ \lim_{x \to 0} f(x) \]`);
    // Places count an emoji as two, as JavaScript does; a long line is no trouble.
    expect(mendLatex(misread(String.raw`😀 $\tau = 2\pi$`))).toBe(String.raw`😀 $\tau = 2\pi$`);
    const long = `${'x'.repeat(200_000)} $a \\to b$`;
    expect(mendLatex(misread(long))).toBe(long);
    // Outside one, they are what they look like.
    for (const text of [
      'Word\tan apple',
      'Go\to the shop',
      'It cost $5\ni think',
      '$v = u + at$\nu is the speed at the start',
      '$$\nu = v - at$$',
      '$$\nu = v - at\n$$',
      '```bash\necho "$a"\nu="$b"\n```',
      'Line one\r\nLine two',
    ]) {
      expect(mendLatex(text)).toBe(text);
    }
  });

  it('leaves text without misread commands as it is, and mends only once', () => {
    for (const text of ['', 'Plain words.', String.raw`$\bar{x}$ is fine`, 'a\n\tb\n- c']) expect(mendLatex(text)).toBe(text);
    const twice = misread(String.raw`$\theta \neq \nu$`);
    expect(mendLatex(mendLatex(twice))).toBe(mendLatex(twice));
  });

  it('mends every text in a value read from JSON', () => {
    const quiz = { questions: [{ question: misread(String.raw`Is $\beta > 0$?`), answer: true, options: [misread(String.raw`$\frac12$`), 'No'] }], n: 2 };
    expect(mendLatexDeep(quiz)).toEqual({ questions: [{ question: String.raw`Is $\beta > 0$?`, answer: true, options: [String.raw`$\frac12$`, 'No'] }], n: 2 });
  });
});
