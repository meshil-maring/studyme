import katex from 'katex';

import { toLatex, typesetPlainMath } from '@/lib/plain-math';

describe('maths written as plain text', () => {
  it('stacks fractions and sets words upright', () => {
    expect(toLatex('Mean = (5 + 10 + 15) / 3')).toBe(String.raw`\text{Mean} = \frac{5 + 10 + 15}{3}`);
    expect(toLatex('Σfx / Σf')).toBe(String.raw`\frac{\sum fx}{\sum f}`);
  });

  it('puts a step that is all maths on its own line', () => {
    expect(typesetPlainMath('Mean = (5 + 10 + 15) / 3 = 30 / 3 = **10**.')).toBe(
      String.raw`$$\text{Mean} = \frac{5 + 10 + 15}{3} = \frac{30}{3} = 10$$`,
    );
  });

  it('splits a worked answer into its steps', () => {
    expect(
      typesetPlainMath('Use Mean = Σfx / Σf. Σfx = (1×2) + (2×3) + (3×5) = 23. Σf = 2 + 3 + 5 = 10. Mean = 23 / 10 = **2.3**.'),
    ).toBe(
      [
        String.raw`Use $\text{Mean} = \frac{\sum fx}{\sum f}$.`,
        '',
        String.raw`$$\sum fx = (1\times 2) + (2\times 3) + (3\times 5) = 23$$`,
        '',
        String.raw`$$\sum f = 2 + 3 + 5 = 10$$`,
        '',
        String.raw`$$\text{Mean} = \frac{23}{10} = 2.3$$`,
      ].join('\n'),
    );
  });

  it('typesets formulas inside a sentence and leaves the words', () => {
    expect(typesetPlainMath('Values are x = 1, 2, 3 with frequencies f = 2, 3, 5. Find the mean.')).toBe(
      'Values are $x = 1, 2, 3$ with frequencies $f = 2, 3, 5$. Find the mean.',
    );
    expect(typesetPlainMath('Mode = 3L - 2M is the empirical relation.')).toBe(
      String.raw`$\text{Mode} = 3L - 2M$ is the empirical relation.`,
    );
  });

  it('leaves plain sentences, lists of numbers and code alone', () => {
    for (const text of [
      'Find the mean of 5, 10 and 15.',
      'The median is less affected by extreme values.',
      '```\nx = a / b\n```',
      'Read it on and/or off.',
    ]) {
      expect(typesetPlainMath(text)).toBe(text);
    }
  });

  it('stacks a/b in maths that is already LaTeX', () => {
    expect(typesetPlainMath(String.raw`$$\bar{x}=(\sum x)/n$$`)).toBe(String.raw`$$\bar{x}=\frac{\sum x}{n}$$`);
    expect(typesetPlainMath(String.raw`$\frac{a}{b}$ stays`)).toBe(String.raw`$\frac{a}{b}$ stays`);
  });

  it('leaves the functions and words of code as text', () => {
    for (const text of [
      '- Key operations are Display(), Add/Append(n), Insert(index,n), Delete(index), Search(n), Get(index), set(index,n), Max()/min(), Reverse(), and Shift()/Rotate().',
      'Insert(index, n), Shift/Rotate and Get(i) are O(1).',
      'Call malloc(n*sizeof(int)) and free(p).',
      'Use push/pop, insert/delete.',
    ]) {
      expect(typesetPlainMath(text)).toBe(text);
    }
    expect(typesetPlainMath('sin(x)/cos(x) = tan(x)')).toBe(String.raw`$$\frac{\text{sin}(x)}{\text{cos}(x)} = \text{tan}(x)$$`);
  });

  it.each([
    [String.raw`1/\sqrt{2}`, String.raw`\frac{1}{\sqrt{2}}`],
    [String.raw`x^2/2`, String.raw`\frac{x^2}{2}`],
    [String.raw`x_i/n`, String.raw`\frac{x_i}{n}`],
    [String.raw`x^{2}/y_{1}`, String.raw`\frac{x^{2}}{y_{1}}`],
    [String.raw`f(x)/g(x)`, String.raw`\frac{f(x)}{g(x)}`],
    [String.raw`n!/k!`, String.raw`\frac{n!}{k!}`],
    [String.raw`n(n+1)/2`, String.raw`\frac{n(n+1)}{2}`],
    [String.raw`e^{x/2}`, String.raw`e^{\frac{x}{2}}`],
    [String.raw`\Delta y/\Delta x`, String.raw`\frac{\Delta y}{\Delta x}`],
    [String.raw`\mathrm{d}y/\mathrm{d}x`, String.raw`\frac{\mathrm{d}y}{\mathrm{d}x}`],
    [String.raw`\sum f_i x_i/\sum f_i`, String.raw`\frac{\sum f_i x_i}{\sum f_i}`],
    [String.raw`\sum_{n=1}^{\infty} 1/n^2`, String.raw`\sum_{n=1}^{\infty} \frac{1}{n^2}`],
    [String.raw`\sqrt{x/2}/3`, String.raw`\frac{\sqrt{\frac{x}{2}}}{3}`],
    [String.raw`4/3\pi r^3`, String.raw`\frac{4}{3}\pi r^3`],
  ])('stacks the whole of each side: %s', (written, stacked) => {
    expect(typesetPlainMath(`$${written}$`)).toBe(`$${stacked}$`);
    expect(() => katex.renderToString(stacked, { throwOnError: true })).not.toThrow();
  });

  it.each([
    'a/b/c',
    '12/10/2026',
    'a/b(c+d)',
    '1/2mv^2',
    String.raw`V/\pi r^2`,
    String.raw`\left(a+b\right)/2`,
    String.raw`\text{km/h}`,
    String.raw`5\,\text{km}/\text{h}`,
    String.raw`\text{Max}()/\text{min}()`,
  ])('keeps the slash where the sides are not clear, and in units and words: %s', (written) => {
    expect(typesetPlainMath(`$${written}$`)).toBe(`$${written}$`);
  });

  it('puts right what an earlier version saved with commands cut in half', () => {
    expect(typesetPlainMath(String.raw`Use $\text{Add}/\text{Append}(n), \text{Max}\frac{}{\text}{min}()$, and $\text{Shift}\frac{}{\text}{Rotate}()$.`)).toBe(
      'Use Add/Append(n), Max()/min(), and Shift()/Rotate().',
    );
    expect(typesetPlainMath(String.raw`$\frac{1}{\sqrt}{2}$`)).toBe(String.raw`$\frac{1}{\sqrt{2}}$`);
    expect(typesetPlainMath(String.raw`$\text{sin}\frac{x}{\text}{cos}(x)$`)).toBe(String.raw`$\frac{\text{sin}(x)}{\text{cos}(x)}$`);
  });
});
