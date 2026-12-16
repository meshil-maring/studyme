import { MATH_SCALE, mathPictures, mathPictureSvg } from '@/lib/math-svg';

/** The numbers of a picture's viewBox. */
const viewBox = (svg: string) => (/viewBox="([^"]+)"/.exec(svg)?.[1] ?? '').split(' ').map(Number);

describe('formulas drawn as pictures (phones)', () => {
  it('draws a stacked fraction: taller than a line of text, reaching below it', () => {
    const [picture] = mathPictures(String.raw`\mu_r = \frac{\sum (x-\bar{x})^r}{n}`, true) ?? [];

    expect(picture).toBeDefined();
    // KaTeX's formulas are 1.21 times the size of the text around them; a displayed fraction is
    // well over two lines of that tall, and its denominator hangs below the baseline.
    expect(picture.height).toBeGreaterThan(2 * MATH_SCALE);
    expect(picture.descent).toBeGreaterThan(0.5);
    expect(picture.width).toBeGreaterThan(4);
    expect(picture.svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="[^"]+">/);
    // The fraction bar is a filled box; the letters are outlines from KaTeX's fonts.
    expect(picture.svg).toContain('<rect ');
    expect(picture.svg).toContain('<path transform="matrix(');
  });

  it('keeps the picture in proportion with its viewBox', () => {
    const [picture] = mathPictures(String.raw`x = \frac{-b \pm \sqrt{b^2-4ac}}{2a}`, true) ?? [];
    const [, , width, height] = viewBox(picture.svg);

    expect(width / height).toBeCloseTo(picture.width / picture.height, 2);
  });

  it('splits a long formula in a line of text where it can wrap, and keeps a displayed one whole', () => {
    const long = String.raw`a_1 + a_2 + a_3 + a_4 + a_5 + a_6 + a_7 + a_8 + a_9 + a_{10} + a_{11} + a_{12} + a_{13} + a_{14} = S`;

    expect(mathPictures(long, false)?.length).toBeGreaterThan(1);
    expect(mathPictures(long, true)).toHaveLength(1);
  });

  it('typesets chemistry and roots, with their stretchy shapes', () => {
    const [reaction] = mathPictures(String.raw`\ce{2H2 + O2 -> 2H2O}`, true) ?? [];
    const [root] = mathPictures(String.raw`\sqrt{x+1}`, true) ?? [];

    expect(reaction.svg).toContain('<path ');
    // The arrow and the root sign are KaTeX's stretchy SVG shapes, clipped to their boxes.
    expect(root.svg).toContain('<clipPath');
    expect(root.height).toBeGreaterThan(MATH_SCALE);
  });

  it('draws in the colour asked for, and in colours the formula sets', () => {
    const [picture] = mathPictures(String.raw`x + \color{red}{y}`, false) ?? [];
    const svg = mathPictureSvg(picture, '#ffffff');

    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain('fill="red"');
    // Nothing that isn't a colour gets into the picture.
    expect(mathPictureSvg(picture, '"/><script>')).not.toContain('<script>');
  });

  it('gives no picture for LaTeX that is wrong, so the text can be shown instead', () => {
    expect(mathPictures(String.raw`\frac{1}{`, false)).toBeNull();
  });

  it('refuses links, as KaTeX does with trust off: the command is drawn in red', () => {
    const [picture] = mathPictures(String.raw`\href{https://example.com}{x}`, false) ?? [];

    expect(picture.svg).toContain('fill="#cc0000"');
    expect(picture.svg).not.toContain('example.com');
  });

  it('uses the same picture again for the same formula', () => {
    expect(mathPictures('E = mc^2', false)).toBe(mathPictures('E = mc^2', false));
  });
});
