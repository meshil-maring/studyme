// Maths that an AI app (or the student) wrote as plain text — "Mean = Σfx / Σf",
// "(1×2) + (2×3) = 8" — turned into LaTeX, so the textbook reader typesets it like the maths in
// notes: stacked fractions, proper symbols, and a step that is all maths on a line of its own.
// Text that already has maths in it ($…$, \[…\]) is left as it is, apart from "a/b" in that
// maths, which becomes a stacked fraction too. Nothing here touches React.

/** Symbols as LaTeX. */
const SYMBOLS: [RegExp, string][] = [
  [/Σ|∑/g, '\\sum '],
  [/×/g, '\\times '],
  [/÷/g, '\\div '],
  [/±/g, '\\pm '],
  [/≤/g, '\\le '],
  [/≥/g, '\\ge '],
  [/≠/g, '\\ne '],
  [/≈/g, '\\approx '],
  [/√/g, '\\sqrt '],
  [/π/g, '\\pi '],
  [/μ/g, '\\mu '],
  [/σ/g, '\\sigma '],
  [/x̄/g, '\\bar{x}'],
  [/²/g, '^{2}'],
  [/³/g, '^{3}'],
  [/−|–/g, '-'],
];

const OPERATOR = /^(=|\+|-|−|–|×|\*|\/|÷|±|≤|≥|<|>|≠|≈)$/;
/** A token that can be part of a formula: numbers, short variables, symbols, brackets. */
const MATHISH = /^[\dΣ∑σμπ√x̄²³×÷±≤≥≠≈+\-−–*/=^().,a-zA-Z_]+$/;
const WORD = /^[A-Za-z]{3,}$/;
/** Short words that are text, not variables. */
const TEXT_WORDS = new Set(['is', 'in', 'of', 'to', 'by', 'or', 'an', 'as', 'at', 'if', 'on', 'so', 'be', 'we', 'it', 'no', 'do', 'up', 'i.e', 'e.g']);

const stripBold = (token: string) => token.replace(/\*\*/g, '');

/** Whether a token can be in a formula: a number, a symbol or a short name (fx, Σf, x₁). */
function mathish(token: string): boolean {
  const t = stripBold(token).replace(/[,;:]$/, '');
  if (!t || !MATHISH.test(t) || TEXT_WORDS.has(t.toLowerCase())) return false;
  // Words are text ("with", "the"), unless they are glued to maths: "(n+1)", "Σfx", "2x".
  const letters = t.replace(/[^A-Za-z]/g, '');
  return letters.length <= 2 || /[\dΣ∑()=+×/^]/.test(t);
}

/** Splits "A / B" style fractions into \frac{A}{B}, where A and B are a bracket or a term. */
function fractions(latex: string): string {
  const term = String.raw`(\((?:[^()]|\([^()]*\))*\)|(?:\\[a-z]+\s*)*[A-Za-z0-9.]+(?:\^\{[^}]*\})?)`;
  const re = new RegExp(`${term}\\s*/\\s*${term}`);
  let out = latex;
  for (let guard = 0; guard < 20; guard++) {
    const m = re.exec(out);
    if (!m) break;
    const unwrap = (s: string) => (s.startsWith('(') && s.endsWith(')') ? s.slice(1, -1) : s).trim();
    out = out.slice(0, m.index) + `\\frac{${unwrap(m[1])}}{${unwrap(m[2])}}` + out.slice(m.index + m[0].length);
  }
  return out;
}

/** A run of plain-text maths as LaTeX. */
export function toLatex(plain: string): string {
  let s = stripBold(plain).trim();
  // Words in a formula ("Mean = …") are set upright.
  s = s.replace(/\b[A-Za-z]{3,}\b/g, (w) => `\\text{${w}}`);
  for (const [from, to] of SYMBOLS) s = s.replace(from, to);
  s = s.replace(/\*/g, '\\times ');
  s = fractions(s);
  return s.replace(/\s+/g, ' ').replace(/ ([,)}])/g, '$1').trim();
}

/** Already has maths, code or a block fence: leave it. */
const HAS_MATH = /\$|\\\(|\\\[|`|^\s*:::/;

/** One sentence: its formulas as LaTeX, inline; a sentence that is all formula, on its own line. */
function sentence(text: string): { text: string; display: boolean } {
  const tokens = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let i = 0;
  let converted = false;
  while (i < tokens.length) {
    // A run of maths tokens; a word straight before "=" belongs to it ("Mean = …").
    let j = i;
    while (j < tokens.length && (mathish(tokens[j]) || (WORD.test(tokens[j]) && tokens[j + 1] === '='))) j++;
    const run = tokens.slice(i, j);
    const hasOperator = run.some((t) => OPERATOR.test(t) || /[=×÷Σ∑/^]/.test(stripBold(t)));
    const hasValue = run.some((t) => /[\dA-Za-zΣ∑]/.test(t));
    if (run.length > 0 && hasOperator && hasValue && !(run.length === 1 && /^[a-z]+\/[a-z]+$/i.test(run[0]))) {
      // The full stop or comma after the formula stays outside it.
      let last = run[run.length - 1];
      const end = /[.,;:]$/.exec(stripBold(last))?.[0] ?? '';
      if (end) {
        last = last.replace(/[.,;:](\*\*)?$/, '$1');
        run[run.length - 1] = last;
      }
      out.push(`$${toLatex(run.join(' '))}$${end}`);
      converted = true;
      i = j;
    } else {
      out.push(...(run.length > 0 ? run : [tokens[i]]));
      i = run.length > 0 ? j : i + 1;
    }
  }
  const joined = out.join(' ');
  // All one formula (perhaps with its full stop): shown on its own line.
  const whole = converted && out.length === 1 ? /^\$(.*)\$[.,;:]?$/.exec(joined) : null;
  return whole ? { text: `$$${whole[1]}$$`, display: true } : { text: joined, display: false };
}

/** Sentences of a line: split after ". " but not inside numbers ("2.3"). */
const sentences = (line: string) => line.split(/(?<=[.!?](?:\*\*)?)\s+(?=\S)/);

/**
 * Plain text with its maths typeset: formulas become $…$, a step that is all formula is shown on
 * its own line ($$…$$), and "a/b" in maths that was already there becomes \frac{a}{b}.
 */
export function typesetPlainMath(text: string): string {
  const lines: string[] = [];
  let inCode = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) inCode = !inCode;
    if (inCode || /^\s*```/.test(line)) {
      lines.push(line);
      continue;
    }
    if (HAS_MATH.test(line)) {
      lines.push(fractionsInMath(line));
      continue;
    }
    // A list marker or heading at the start stays text.
    const lead = /^(\s*(?:[-*+]|\d+[.)]|#{1,6})\s+)?/.exec(line)?.[0] ?? '';
    const body = line.slice(lead.length);
    if (!/[=×÷Σ∑/]/.test(body)) {
      lines.push(line);
      continue;
    }
    // Text sentences go together; a formula on its own line is set apart, like a worked step.
    const parts = sentences(body).map(sentence);
    if (!parts.some((p) => p.display)) {
      lines.push(lead + parts.map((p) => p.text).join(' '));
      continue;
    }
    let pending: string[] = [];
    let first = true;
    const flush = () => {
      if (pending.length) lines.push((first ? lead : '') + pending.join(' '), '');
      if (pending.length) first = false;
      pending = [];
    };
    for (const p of parts) {
      if (!p.display) pending.push(p.text);
      else {
        flush();
        lines.push(p.text, '');
        first = false;
      }
    }
    flush();
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
  }
  return lines.join('\n');
}

/** "a/b" inside $…$ or $$…$$ as \frac{a}{b}. */
function fractionsInMath(line: string): string {
  return line.replace(/(\${1,2})([^$]+)\1/g, (all, fence: string, math: string) =>
    math.includes('/') && !/\\frac/.test(math) ? `${fence}${fractions(math)}${fence}` : all,
  );
}
