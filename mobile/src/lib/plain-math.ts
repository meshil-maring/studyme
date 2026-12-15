// Maths that an AI app (or the student) wrote as plain text — "Mean = Σfx / Σf",
// "(1×2) + (2×3) = 8" — turned into LaTeX, so the textbook reader typesets it like the maths in
// notes: stacked fractions, proper symbols, and a step that is all maths on a line of its own.
// Text that already has maths in it ($…$, \[…\]) is left as it is, apart from "a/b" in that
// maths, which becomes a stacked fraction too. Nothing here touches React.

import { mendLatex } from '@/lib/math-text';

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

/** Functions of maths with names as long as words: "sin(x) / cos(x)" is a formula. */
const MATH_FUNCTIONS = new Set(
  'sin cos tan cot sec csc cosec sinh cosh tanh arcsin arccos arctan asin acos atan log exp lim max min gcd lcm hcf det dim deg arg mod var cov sgn sqrt Var Cov Corr'.split(' '),
);

/** Whether a token calls a function of code, not of maths: "Display()", "Insert(index,n)". */
const callsCode = (token: string) =>
  /\w\(\)/.test(token) || [...token.matchAll(/([A-Za-z_]{3,})\(/g)].some(([, name]) => !MATH_FUNCTIONS.has(name));

/** Which tokens are calls of code functions, up to their closing bracket ("Insert(index, n)"). */
function codeTokens(tokens: string[]): boolean[] {
  let open = 0;
  return tokens.map((token) => {
    if (open === 0 && !callsCode(token)) return false;
    open = Math.max(0, open + token.split('(').length - token.split(')').length);
    return true;
  });
}

/** Words with a slash between them: "push/pop,", "read/write/execute". */
const SLASHED_WORDS = /^\(?(?=.*[a-z]{3})[a-z]+(?:\/[a-z]+)+\)?[.,;:]*$/i;

/** Whether a token can be in a formula: a number, a symbol or a short name (fx, Σf, x₁). */
function mathish(token: string): boolean {
  const t = stripBold(token).replace(/[,;:]$/, '');
  if (!t || !MATHISH.test(t) || TEXT_WORDS.has(t.toLowerCase())) return false;
  // Words are text ("with", "the"), unless they are glued to maths: "(n+1)", "Σfx", "2x".
  const letters = t.replace(/[^A-Za-z]/g, '');
  return letters.length <= 2 || /[\dΣ∑()=+×/^]/.test(t);
}

// What can be over or under a fraction line, as pieces of a pattern. Commands are listed by name, so
// one is never cut in half (\text{min} into \text and {min}).
const GROUP = String.raw`\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}`;
const PAREN = String.raw`\((?!\s*\))(?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)`;
const GREEK =
  'alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|phi|varphi|chi|psi|omega|Gamma|Theta|Lambda|Sigma|Phi|Psi|Omega|hbar|ell|infty';
/** They take what follows them: \sin x, \Delta y, \sqrt 2. */
const FUNCTIONS =
  'sin|cos|tan|cot|sec|csc|sinh|cosh|tanh|arcsin|arccos|arctan|log|ln|lg|exp|det|gcd|dim|deg|arg|ker|Delta|partial|nabla|sqrt';
const WORDS = String.raw`\\(?:text|mathrm|mathbf|operatorname)${GROUP}`;
/** Indices, powers, primes and factorials: x_{i}^2, f', n!. */
const SCRIPTS = String.raw`(?:[_^](?:${GROUP}|\\[A-Za-z]+|[A-Za-z0-9])|[!'])*`;
const NAME = String.raw`(?:[A-Za-z]+(?![A-Za-z])|\\(?:sqrt|bar|hat|vec|overline)${GROUP}|\\(?:${GREEK})(?![A-Za-z]|\s+[A-Za-z0-9(])|${WORDS})`;
const NUMBER = String.raw`\d+(?:\.\d+)?`;
const APPLIED = String.raw`(?:(?:\\(?:${FUNCTIONS})(?![A-Za-z{[])${SCRIPTS}|\\(?:mathrm|text)\{d\})\s*)+(?:${PAREN}|(?:${NUMBER})?${NAME}|${NUMBER})${SCRIPTS}`;
const SUM = String.raw`\\sum(?![A-Za-z])(?:\s*[A-Za-z]+(?![A-Za-z])${SCRIPTS})+`;
const OVER = String.raw`(?:${SUM}|${APPLIED}|${PAREN}${SCRIPTS}|(?:${NUMBER})?${NAME}${SCRIPTS}(?:${PAREN}${SCRIPTS})?|${NUMBER}${SCRIPTS})`;
// Under the line only what is surely there: "1/2mv^2" and "a/b(c+d)" can be read two ways.
const UNDER_NAME = String.raw`(?:${SUM}|${APPLIED}|${PAREN}${SCRIPTS}|${NAME}${SCRIPTS}(?:\([^()+-]+\)${SCRIPTS})?)(?![\w({[^!']|\\(?:${GREEK}|${FUNCTIONS}|sum|bar|hat|vec|overline|text|mathrm)(?![A-Za-z]))`;
const UNDER_NUMBER = String.raw`${NUMBER}${SCRIPTS}(?![\w^!]|[.,]\d)`;
/** A term starts here: not in the middle of one, nor under another slash (a/b/c, 12/10/2026). */
const START = String.raw`(?<!\/\s*)(?:(?<![\^_])(?=\\)|(?<![\w)\]}^.!'|\\]|\d,)(?=[^\\]))`;
/** Commands whose braces hold words or names, not maths: \text{km/h}. */
const VERBATIM = String.raw`\\(?:text\w*|math(?:rm|bf|it|sf|tt)|operatorname|mbox|ce|pu|unit|tag|label|begin|end|color)\*?${GROUP}`;
const FRACTION = new RegExp(`${START}(${OVER})\\s*/\\s*(${UNDER_NAME}|${UNDER_NUMBER})(?!\\s*/)|${VERBATIM}`, 'g');
const ONLY_PAREN = new RegExp(`^${PAREN}$`);
const ONLY_WORDS = new RegExp(`^${WORDS}${SCRIPTS}$`);

/**
 * "a/b" in LaTeX as \frac{a}{b}, where it is clear what is over what. Anywhere else the slash
 * stays, which is always right. Units and choices of words (\text{km}/\text{h}) keep theirs too.
 */
function fractions(latex: string): string {
  return latex.replace(FRACTION, (all: string, over?: string, under?: string) => {
    if (!over || !under || (ONLY_WORDS.test(over) && ONLY_WORDS.test(under))) return all;
    const part = (term: string) => fractions((ONLY_PAREN.test(term) ? term.slice(1, -1) : term).trim());
    return `\\frac{${part(over)}}{${part(under)}}`;
  });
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
  const code = codeTokens(tokens);
  const out: string[] = [];
  let i = 0;
  let converted = false;
  while (i < tokens.length) {
    // A run of maths tokens; a word straight before "=" belongs to it ("Mean = …").
    let j = i;
    while (j < tokens.length && !code[j] && (mathish(tokens[j]) || (WORD.test(tokens[j]) && tokens[j + 1] === '='))) j++;
    const run = tokens.slice(i, j);
    const hasOperator = run.some((t) => OPERATOR.test(t) || /[=×÷Σ∑/^]/.test(stripBold(t)));
    const hasValue = run.some((t) => /[\dA-Za-zΣ∑]/.test(t));
    if (run.length > 0 && hasOperator && hasValue && !(run.length === 1 && /^[a-z]+\/[a-z]+$/i.test(run[0])) && !run.every((t) => SLASHED_WORDS.test(stripBold(t)))) {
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
  for (const line of mendLatex(text).split('\n')) {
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

/**
 * An earlier version cut commands in half ("Max()/min()" became \text{Max}\frac{}{\text}{min}()),
 * and a tab highlighted or edited in the reader was saved that way. No right formula looks like
 * that, so it is put back as it was.
 */
const CUT_FRACTION = new RegExp(String.raw`\\frac(${GROUP})\{(\\[A-Za-z]+)\}(?=\{)`, 'g');

/** "a/b" inside $…$ or $$…$$ as \frac{a}{b}. */
function fractionsInMath(line: string): string {
  return line.replace(/(\${1,2})([^$]+)\1/g, (all, fence: string, written: string) => {
    const math = written.replace(CUT_FRACTION, (_, over: string, command: string) => `(${over.slice(1, -1)})/${command}`);
    if (math !== written && math.includes('()')) {
      // It was a list of code functions, not a formula: text again.
      const words = math.replace(/\\text\{([^{}]*)\}/g, '$1');
      if (!words.includes('\\')) return words;
    }
    return math.includes('/') && !/\\frac/.test(math) ? `${fence}${fractions(math)}${fence}` : `${fence}${math}${fence}`;
  });
}
