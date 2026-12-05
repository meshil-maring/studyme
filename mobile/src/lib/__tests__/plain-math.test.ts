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
});
