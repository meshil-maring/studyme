import { render, screen } from '@testing-library/react-native';

import { aloneOnLine, MathText } from '@/components/ui/math-text';
import { RichText } from '@/components/ui/rich-text';
import { spokenMath } from '@/lib/plain-math';

// expo-image is a View in tests: a formula's picture is found by its label, the formula as text.

describe('maths on cards and in quizzes', () => {
  it('typesets a formula written as plain text, and reads it out as text', async () => {
    const front = 'μᵣ = Σ(x − x̄)ʳ / n';
    await render(<MathText className="text-base text-ink">{front}</MathText>);

    expect(screen.getAllByLabelText(spokenMath(front)).length).toBeGreaterThan(0);
    // Not as the plain text it was typed as.
    expect(screen.queryByText(front)).toBeNull();
  });

  it('typesets LaTeX between $ signs in a sentence, keeping the words', async () => {
    await render(<MathText className="text-base text-ink">{'Find $\\frac{d}{dx} x^2$ please'}</MathText>);

    expect(screen.getByLabelText('Find d/(dx) x² please')).toBeOnTheScreen();
    expect(screen.getByText(/Find/)).toBeOnTheScreen();
    expect(screen.queryByText(/\\frac/)).toBeNull();
  });

  it('shows a formula that is a whole line full size, but not one in a sentence', () => {
    // A quiz option that is just a formula, as AI quizzes write them: displayed, like $$…$$.
    expect(aloneOnLine('$-\\frac{2}{x^3}$')).toBe('-\\frac{2}{x^3}');
    expect(aloneOnLine('  $$\\frac{1}{2x}$$ ')).toBe('\\frac{1}{2x}');
    expect(aloneOnLine('so $x = \\frac{1}{2}$')).toBeNull();
    expect(aloneOnLine('$a$ $b$')).toBeNull();
    expect(aloneOnLine('It costs $5 and $10')).toBeNull();
  });

  it('shows text without maths as it is', async () => {
    await render(<MathText className="text-base text-ink">{'r-th central moment (frequency data)?'}</MathText>);

    expect(screen.getByText('r-th central moment (frequency data)?')).toBeOnTheScreen();
  });

  it('shows formulas as readable text in a one-line preview, so it can end in "…"', async () => {
    await render(
      <MathText className="text-base text-ink" numberOfLines={1}>
        {'$E = mc^2$ means mass is energy'}
      </MathText>,
    );

    expect(screen.getByText('E = mc² means mass is energy')).toBeOnTheScreen();
  });
});

describe('maths in answers (RichText)', () => {
  it('typesets a displayed formula', async () => {
    await render(<RichText text={'$$\\mu_r = \\frac{\\sum (x-\\bar{x})^r}{n}$$'} />);

    expect(screen.getByTestId('math-block')).toBeOnTheScreen();
  });

  it('typesets maths written as plain text on a card, not in a note', async () => {
    const back = 'x̄ = Σx / n';
    await render(<RichText text={back} plainMath />);
    expect(screen.getByTestId('math-block')).toBeOnTheScreen();
    expect(screen.queryByText(back)).toBeNull();

    await render(<RichText text={back} />);
    expect(screen.getByText(back)).toBeOnTheScreen();
  });

  it('typesets a formula inside a line of text', async () => {
    await render(<RichText text={'Energy: $E = mc^2$, always.'} />);

    expect(screen.getByLabelText('E = mc²')).toBeOnTheScreen();
    expect(screen.getByText(/Energy:/)).toBeOnTheScreen();
  });
});
