// Maths that an AI app (or the student) wrote as plain text — "Mean = Σfx / Σf",
// "(1×2) + (2×3) = 8", "μᵣ = Σ(x − x̄)ʳ / n", "2H₂ + O₂ → 2H₂O" — turned into LaTeX, so it is
// typeset like the maths in notes: stacked fractions, proper symbols, and a step that is all maths
// on a line of its own. Text that already has maths in it ($…$, \[…\]) is left as it is, apart
// from "a/b" in that maths, which becomes a stacked fraction too. Nothing here touches React.

import { latexToText, mendLatex, splitInlineMath } from '@/lib/math-text';

// Unicode maths, as people (and AI apps) type it: x̄, μᵣ, x², √, →.

/** Subscript characters, and what they stand for. */
const SUBSCRIPTS: Record<string, string> = {
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
  '₊': '+', '₋': '-', '₌': '=', '₍': '(', '₎': ')',
  'ₐ': 'a', 'ₑ': 'e', 'ₒ': 'o', 'ₓ': 'x', 'ₕ': 'h', 'ₖ': 'k', 'ₗ': 'l', 'ₘ': 'm', 'ₙ': 'n', 'ₚ': 'p', 'ₛ': 's', 'ₜ': 't',
  'ᵢ': 'i', 'ⱼ': 'j', 'ᵣ': 'r', 'ᵤ': 'u', 'ᵥ': 'v', 'ᵦ': 'β', 'ᵧ': 'γ', 'ᵨ': 'ρ', 'ᵩ': 'φ', 'ᵪ': 'χ',
};
/** Superscript characters, and what they stand for. */
const SUPERSCRIPTS: Record<string, string> = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
  '⁺': '+', '⁻': '-', '⁼': '=', '⁽': '(', '⁾': ')',
  'ᵃ': 'a', 'ᵇ': 'b', 'ᶜ': 'c', 'ᵈ': 'd', 'ᵉ': 'e', 'ᶠ': 'f', 'ᵍ': 'g', 'ʰ': 'h', 'ⁱ': 'i', 'ʲ': 'j', 'ᵏ': 'k', 'ˡ': 'l', 'ᵐ': 'm',
  'ⁿ': 'n', 'ᵒ': 'o', 'ᵖ': 'p', 'ʳ': 'r', 'ˢ': 's', 'ᵗ': 't', 'ᵘ': 'u', 'ᵛ': 'v', 'ʷ': 'w', 'ˣ': 'x', 'ʸ': 'y', 'ᶻ': 'z',
  'ᴬ': 'A', 'ᴮ': 'B', 'ᴰ': 'D', 'ᴱ': 'E', 'ᴳ': 'G', 'ᴴ': 'H', 'ᴵ': 'I', 'ᴶ': 'J', 'ᴷ': 'K', 'ᴸ': 'L', 'ᴹ': 'M', 'ᴺ': 'N',
  'ᴼ': 'O', 'ᴾ': 'P', 'ᴿ': 'R', 'ᵀ': 'T', 'ᵁ': 'U', 'ⱽ': 'V', 'ᵂ': 'W', 'ᵝ': 'β', 'ᵞ': 'γ', 'ᵟ': 'δ', 'ᶿ': 'θ', 'ᵠ': 'φ', 'ᵡ': 'χ',
};
const SUBSCRIPT_RUN = new RegExp(`[${Object.keys(SUBSCRIPTS).join('')}]+`, 'g');
const SUPERSCRIPT_RUN = new RegExp(`[${Object.keys(SUPERSCRIPTS).join('')}]+`, 'g');

/** Greek letters and signs, as LaTeX commands. Σ and Π are a sum and a product. */
const SYMBOLS: Record<string, string> = {
  α: '\\alpha', β: '\\beta', γ: '\\gamma', δ: '\\delta', ε: '\\varepsilon', ϵ: '\\epsilon', ζ: '\\zeta', η: '\\eta',
  θ: '\\theta', ϑ: '\\vartheta', ι: '\\iota', κ: '\\kappa', λ: '\\lambda', μ: '\\mu', µ: '\\mu', ν: '\\nu', ξ: '\\xi',
  π: '\\pi', ρ: '\\rho', σ: '\\sigma', ς: '\\varsigma', τ: '\\tau', υ: '\\upsilon', φ: '\\varphi', ϕ: '\\phi', χ: '\\chi',
  ψ: '\\psi', ω: '\\omega', Γ: '\\Gamma', Δ: '\\Delta', '∆': '\\Delta', Θ: '\\Theta', Λ: '\\Lambda', Ξ: '\\Xi',
  Υ: '\\Upsilon', Φ: '\\Phi', Ψ: '\\Psi', Ω: '\\Omega', Σ: '\\sum', '∑': '\\sum', Π: '\\prod', '∏': '\\prod',
  '×': '\\times', '÷': '\\div', '±': '\\pm', '∓': '\\mp', '≤': '\\le', '≥': '\\ge', '≠': '\\ne', '≈': '\\approx',
  '≡': '\\equiv', '≅': '\\cong', '∼': '\\sim', '∝': '\\propto', '≪': '\\ll', '≫': '\\gg', '∞': '\\infty',
  '∂': '\\partial', '∇': '\\nabla', '∫': '\\int', '∬': '\\iint', '∮': '\\oint', '·': '\\cdot', '⋅': '\\cdot',
  '→': '\\to', '⟶': '\\longrightarrow', '←': '\\leftarrow', '↔': '\\leftrightarrow', '⇒': '\\Rightarrow',
  '⇔': '\\Leftrightarrow', '⇌': '\\rightleftharpoons', '∈': '\\in', '∉': '\\notin', '⊂': '\\subset',
  '⊆': '\\subseteq', '∪': '\\cup', '∩': '\\cap', '∅': '\\emptyset', '∀': '\\forall', '∃': '\\exists', '¬': '\\neg',
  '∧': '\\land', '∨': '\\lor', '⊥': '\\perp', '∥': '\\parallel', '∠': '\\angle', '△': '\\triangle', 'ℏ': '\\hbar',
  '∴': '\\therefore', '∵': '\\because', '°': '^{\\circ}', '′': "'", '″': "''", '½': '\\frac{1}{2}',
  '¼': '\\frac{1}{4}', '¾': '\\frac{3}{4}', '⅓': '\\frac{1}{3}', '⅔': '\\frac{2}{3}', '−': '-', '–': '-',
};
const SYMBOL = new RegExp(`[${Object.keys(SYMBOLS).join('').replace(/[-\\\]^]/g, '\\$&')}]`, 'g');

/** Accents written as combining marks (x̄, ȳ, p̂, v⃗), once letters are decomposed (NFD). */
const ACCENTS: Record<string, string> = { '̂': 'hat', '̃': 'tilde', '̄': 'bar', '̅': 'bar', '̇': 'dot', '̈': 'ddot', '⃗': 'vec' };
const ACCENTED = /([A-Za-zα-ωΑ-Ω])([̂̃̄̅̇̈⃗])/g;

/** Every character of Unicode maths: what makes a word part of a formula (Gm₁m₂, log[H⁺]). */
const UNICODE_MATH = `${Object.keys(SUBSCRIPTS).join('')}${Object.keys(SUPERSCRIPTS).join('')}${Object.keys(SYMBOLS).join('')}√∛∜̂̃̄̅̇̈⃗`;
const escapeClass = (chars: string) => chars.replace(/[-\\\]^]/g, '\\$&');

/** √(…), √[…], √x and ∛x as \sqrt{…}. */
function roots(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const index = s[i] === '√' ? '' : s[i] === '∛' ? '[3]' : s[i] === '∜' ? '[4]' : null;
    if (index === null) {
      out += s[i];
      continue;
    }
    let j = i + 1;
    while (s[j] === ' ') j++;
    const close = ({ '(': ')', '[': ']', '{': '}' } as Record<string, string>)[s[j]];
    if (close) {
      let depth = 0;
      let k = j;
      for (; k < s.length; k++) {
        if (s[k] === s[j]) depth++;
        else if (s[k] === close && --depth === 0) break;
      }
      if (k < s.length) {
        out += `\\sqrt${index}{${roots(s.slice(j + 1, k))}}`;
        i = k;
        continue;
      }
    }
    // The number or the name (with its subscripts) straight after the sign.
    const what = new RegExp(`^(?:\\d+(?:\\.\\d+)?|[A-Za-zα-ωΑ-Ω][${escapeClass(Object.keys(SUBSCRIPTS).join(''))}]*)`).exec(s.slice(j));
    if (what) {
      out += `\\sqrt${index}{${what[0]}}`;
      i = j + what[0].length - 1;
    } else {
      out += `\\sqrt${index} `;
    }
  }
  return out;
}

/** Unicode maths as LaTeX: x̄ → \bar{x}, μᵣ → \mu_{r}, x⁻¹ → x^{-1}, √(…) → \sqrt{…}, → → \to. */
function unicodeToLatex(text: string): string {
  let s = text.normalize('NFD').replace(ACCENTED, (_, base: string, mark: string) => `\\${ACCENTS[mark]}{${base}}`).normalize('NFC');
  s = roots(s);
  s = s.replace(SUBSCRIPT_RUN, (run) => `_{${[...run].map((c) => SUBSCRIPTS[c]).join('')}}`);
  s = s.replace(SUPERSCRIPT_RUN, (run) => `^{${[...run].map((c) => SUPERSCRIPTS[c]).join('')}}`);
  // Commands are followed by a space, so \sum f isn't read as \sumf (it is tidied up later).
  s = s.replace(SYMBOL, (char) => (SYMBOLS[char].startsWith('\\') && /[a-z]$/i.test(SYMBOLS[char]) ? `${SYMBOLS[char]} ` : SYMBOLS[char]));
  return s;
}

const OPERATOR = /^(=|\+|-|−|–|×|\*|\/|÷|±|∓|≤|≥|<|>|≠|≈|≡|∝|→|⟶|⇒|⇔|↔|⇌|·)$/;
/** A token that can be part of a formula: numbers, short variables, symbols, brackets. */
const MATHISH = new RegExp(`^[\\da-zA-Z_+\\-*/=^().,'|[\\]<>${escapeClass(UNICODE_MATH)}]+$`);
/** What glues a longer word into a formula: "(n+1)", "Σfx", "2x", "Gm₁m₂", "log[H⁺]". */
const GLUE = new RegExp(`[\\d()=+×/^[\\]${escapeClass(UNICODE_MATH.replace(/[α-ωΑ-ΓΕ-Ωϵϑϕµςℏ]/g, ''))}]`);
/** Signs that make a run of tokens a formula. */
const OPERATOR_SIGN = /[=×÷Σ∑∏/^→⟶⇒⇔↔⇌≤≥≠≈≡∝±∓√∛∫∮∂∇]/;
/** Two whole numbers with a slash that are not a fraction: 24/7, 50/50, 2020/21. */
const RATIO = /^\(?(\d+)\/(\d+)\)?[.,;:!?]?$/;
const notAFraction = (token: string) => {
  const ratio = RATIO.exec(token);
  return ratio !== null && (Number(ratio[1]) >= Number(ratio[2]) || ratio[1].length >= 3);
};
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
  // Decomposed, so ȳ is y and a combining bar.
  const t = stripBold(token).replace(/[,;:?!]$/, '').normalize('NFD');
  if (!t || !MATHISH.test(t) || TEXT_WORDS.has(t.toLowerCase())) return false;
  // Words are text ("with", "the"), unless they are glued to maths: "(n+1)", "Σfx", "2x".
  const letters = t.replace(/[^A-Za-z]/g, '');
  if (letters.length <= 2) return true;
  if (!GLUE.test(t)) return false;
  // Brackets alone don't make a word maths ("(population mean)"), unless it is a function: Var(X).
  if (!GLUE.test(t.replace(/[()[\]]/g, ''))) return [...t.matchAll(/[A-Za-z]{3,}/g)].every(([word]) => MATH_FUNCTIONS.has(word));
  return true;
}

/** A short name straight after a sign is a term, even if it is also a word: "v = u + at". */
const isOperand = (token: string, before: string | undefined) =>
  before !== undefined && OPERATOR.test(stripBold(before)) && /^[A-Za-z]{1,2}[,;:?!.]?$/.test(stripBold(token));

// Chemistry: "2H₂ + O₂ → 2H₂O" is typeset with mhchem (\ce), upright, with its arrows.
const ELEMENTS = String.raw`(?:[A-Z][a-z]?[₀-₉]*|\((?:[A-Z][a-z]?[₀-₉]*)+\)[₀-₉]*|\[(?:[A-Z][a-z]?[₀-₉]*|\((?:[A-Z][a-z]?[₀-₉]*)+\)[₀-₉]*)+\][₀-₉]*)`;
/** One species: 2H₂O, Fe³⁺, SO₄²⁻, NaCl(aq), CO₂↑, e⁻. */
const SPECIES = new RegExp(String.raw`^(?:\d*${ELEMENTS}+(?:[⁰¹²³⁴⁵⁶⁷⁸⁹]*[⁺⁻])?(?:\((?:s|l|g|aq)\))?[↑↓]?|e⁻)$`);
const CHEM_SIGN = new Map([['+', '+'], ['→', '->'], ['⟶', '->'], ['⇌', '<=>'], ['⇄', '<=>'], ['↔', '<->'], ['=', '=']]);
const CHEM_ARROW = /^[→⟶⇌⇄↔]$/;

/** A species as mhchem writes it: SO₄²⁻ → SO4^{2-}, CO₂↑ → CO2 ^. */
function species(token: string): string {
  return token
    .replace(/[₀-₉]/g, (c) => SUBSCRIPTS[c])
    .replace(/([⁰¹²³⁴⁵⁶⁷⁸⁹]*[⁺⁻])/g, (charge: string) => `^{${[...charge].map((c) => SUPERSCRIPTS[c]).join('')}}`)
    .replace(/↑$/, ' ^')
    .replace(/↓$/, ' v');
}

/** A reaction starting at token `i` ("2H₂ + O₂ → 2H₂O"): where it ends, and its \ce form. */
function reactionAt(tokens: string[], i: number): { end: number; latex: string; tail: string } | null {
  const parts: string[] = [];
  let arrows = 0;
  let found = i;
  let tail = '';
  for (let j = i; j < tokens.length; j += 2) {
    const token = stripBold(tokens[j]);
    const sign = j + 1 < tokens.length ? stripBold(tokens[j + 1]) : '';
    const end = CHEM_SIGN.has(sign) ? '' : (/[.,;:?!]$/.exec(token)?.[0] ?? '');
    const bare = end ? token.slice(0, -1) : token;
    if (!SPECIES.test(bare)) break;
    // The sign before this species counts only now that a species follows it.
    if (parts.length > 0 && CHEM_ARROW.test(stripBold(tokens[j - 1]))) arrows++;
    if (parts.length > 0) parts.push(CHEM_SIGN.get(stripBold(tokens[j - 1])) ?? '+');
    parts.push(species(bare));
    found = j + 1;
    tail = end;
    if (end || !CHEM_SIGN.has(sign)) break;
  }
  if (arrows === 0) return null;
  return { end: found, latex: `\\ce{${parts.join(' ')}}`, tail };
}

// What can be over or under a fraction line, as pieces of a pattern. Commands are listed by name, so
// one is never cut in half (\text{min} into \text and {min}).
const GROUP = String.raw`\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}`;
const PAREN = String.raw`\((?!\s*\))(?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)`;
const GREEK =
  'alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|varsigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Theta|Lambda|Xi|Sigma|Upsilon|Phi|Psi|Omega|hbar|ell|infty';
/** They take what follows them: \sin x, \Delta y, \sqrt 2. */
const FUNCTIONS =
  'sin|cos|tan|cot|sec|csc|sinh|cosh|tanh|arcsin|arccos|arctan|log|ln|lg|exp|det|gcd|dim|deg|arg|ker|Delta|partial|nabla|sqrt';
const WORDS = String.raw`\\(?:text|mathrm|mathbf|operatorname)${GROUP}`;
/** Indices, powers, primes and factorials: x_{i}^2, f', n!. */
const SCRIPTS = String.raw`(?:[_^](?:${GROUP}|\\[A-Za-z]+|[A-Za-z0-9])|[!'])*`;
const NAME = String.raw`(?:[A-Za-z]+(?![A-Za-z])|\\(?:sqrt|bar|hat|vec|dot|ddot|tilde|overline)${GROUP}|\\(?:${GREEK})(?![A-Za-z]|\s+[A-Za-z0-9(])|${WORDS})`;
const NUMBER = String.raw`\d+(?:\.\d+)?`;
const APPLIED = String.raw`(?:(?:\\(?:${FUNCTIONS})(?![A-Za-z{[])${SCRIPTS}|\\(?:mathrm|text)\{d\})\s*)+(?:${PAREN}|(?:${NUMBER})?${NAME}|${NUMBER})${SCRIPTS}`;
// A sum and what it adds up: \sum fx, \sum (x-\bar{x})^2, \sum f(x-\bar{x})^r.
const SUM = String.raw`\\sum(?![A-Za-z])(?:\s*(?:[A-Za-z]+(?![A-Za-z])|${PAREN})${SCRIPTS})+`;
// Names side by side are a product: Gm_{1}m_{2}.
const OVER = String.raw`(?:${SUM}|${APPLIED}|${PAREN}${SCRIPTS}|(?:${NUMBER})?(?:${NAME}${SCRIPTS})+(?:${PAREN}${SCRIPTS})?|${NUMBER}${SCRIPTS})`;
// Under the line only what is surely there: "1/2mv^2" and "a/b(c+d)" can be read two ways.
const UNDER_NAME = String.raw`(?:${SUM}|${APPLIED}|${PAREN}${SCRIPTS}|${NAME}${SCRIPTS}(?:\([^()+-]+\)${SCRIPTS})?)(?![\w({[^!']|\\(?:${GREEK}|${FUNCTIONS}|sum|bar|hat|vec|dot|ddot|tilde|overline|text|mathrm)(?![A-Za-z]))`;
const UNDER_NUMBER = String.raw`${NUMBER}${SCRIPTS}(?![\w^!]|[.,]\d)`;
/** A term starts here: not in the middle of one, nor under another slash (a/b/c, 12/10/2026). */
const START = String.raw`(?<!\/\s*)(?:(?<![\^_])(?=\\)|(?<![\w)\]}^.!'|\\]|\d,)(?=[^\\]))`;
/** Commands whose braces hold words or names, not maths: \text{km/h}. */
const VERBATIM = String.raw`\\(?:text\w*|math(?:rm|bf|it|sf|tt)|operatorname|mbox|ce|pu|unit|tag|label|begin|end|color)\*?${GROUP}`;
// After a bracket, a number and a name are under the line together: (-b \pm \sqrt{…}) / 2a. (After a
// number they are not: 1/2mv^2 is a half of mv^2.)
const UNDER_PRODUCT = String.raw`${NUMBER}(?:${NAME}${SCRIPTS})+(?![\w({[^!']|\\[A-Za-z])`;
const FRACTION = new RegExp(
  `${START}(?:(${PAREN}${SCRIPTS})\\s*/\\s*(${UNDER_PRODUCT})|(${OVER})\\s*/\\s*(${UNDER_NAME}|${UNDER_NUMBER}))(?!\\s*/)|${VERBATIM}`,
  'g',
);
const ONLY_PAREN = new RegExp(`^${PAREN}$`);
const ONLY_WORDS = new RegExp(`^${WORDS}${SCRIPTS}$`);

/**
 * "a/b" in LaTeX as \frac{a}{b}, where it is clear what is over what. Anywhere else the slash
 * stays, which is always right. Units and choices of words (\text{km}/\text{h}) keep theirs too.
 */
function fractions(latex: string): string {
  return latex.replace(FRACTION, (all: string, bracket?: string, product?: string, term?: string, below?: string) => {
    const over = bracket ?? term;
    const under = product ?? below;
    if (!over || !under || (ONLY_WORDS.test(over) && ONLY_WORDS.test(under))) return all;
    const part = (term: string) => fractions((ONLY_PAREN.test(term) ? term.slice(1, -1) : term).trim());
    return `\\frac{${part(over)}}{${part(under)}}`;
  });
}

/** A run of plain-text maths as LaTeX. */
export function toLatex(plain: string): string {
  let s = stripBold(plain).trim();
  // Words in a formula ("Mean = …") are set upright, and so is pH.
  s = s.replace(/\b[A-Za-z]{3,}\b/g, (w) => `\\text{${w}}`).replace(/\bpH\b/g, '\\text{pH}');
  s = unicodeToLatex(s);
  s = s.replace(/\*/g, '\\times ');
  // \mu _{r} is \mu_{r}: scripts stay with what they belong to.
  s = s.replace(/(\\[A-Za-z]+) +(?=[_^'])/g, '$1');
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
    // A chemical equation: 2H₂ + O₂ → 2H₂O.
    const reaction = code[i] ? null : reactionAt(tokens, i);
    if (reaction) {
      out.push(`$${reaction.latex}$${reaction.tail}`);
      converted = true;
      i = reaction.end;
      continue;
    }
    // A run of maths tokens; a word straight before "=" belongs to it ("Mean = …"), and so does a
    // short name straight after a sign ("u + at").
    let j = i;
    while (
      j < tokens.length &&
      !code[j] &&
      (mathish(tokens[j]) || (WORD.test(tokens[j]) && tokens[j + 1] === '=') || (j > i && isOperand(tokens[j], tokens[j - 1])))
    ) {
      j++;
    }
    const run = tokens.slice(i, j);
    const hasOperator = run.some((t) => OPERATOR.test(stripBold(t)) || (OPERATOR_SIGN.test(stripBold(t)) && !notAFraction(stripBold(t))));
    const hasValue = run.some((t) => /[\dA-Za-zα-ωΑ-ΩΣ∑]/.test(t));
    if (run.length > 0 && hasOperator && hasValue && !(run.length === 1 && /^[a-z]+\/[a-z]+$/i.test(run[0])) && !run.every((t) => SLASHED_WORDS.test(stripBold(t)))) {
      // The full stop or comma after the formula stays outside it.
      let last = run[run.length - 1];
      const end = /[.,;:?]$/.exec(stripBold(last))?.[0] ?? '';
      if (end) {
        last = last.replace(/[.,;:?](\*\*)?$/, '$1');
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
const sentences = (line: string) => line.split(/(?<=[.!?](?:\*\*)?)\s+(?=\S)(?![=+\-−×÷*/<>≤≥≠≈→])/);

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
    if (!/[=×÷Σ∑∏/→⟶⇌⇄↔⇒≤≥≠≈≡∝±√∫<>]/.test(body)) {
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

// Cards and quizzes are shown again and again (each list row, each flip): typeset each text once.
const typeset = new Map<string, string>();
const TYPESET_LIMIT = 600;

/** typesetPlainMath, remembered for the texts most recently shown. */
export function typesetPlainMathCached(text: string): string {
  const known = typeset.get(text);
  if (known !== undefined) return known;
  const result = typesetPlainMath(text);
  if (typeset.size >= TYPESET_LIMIT) typeset.delete(typeset.keys().next().value as string);
  typeset.set(text, result);
  return result;
}

/**
 * A text as it is read out (screen readers, labels): its formulas, LaTeX or plain-text maths, as
 * readable text ("x̄ = Σx/n"), not their LaTeX.
 */
export function spokenMath(text: string): string {
  return typesetPlainMathCached(text)
    .replace(/\n{2,}/g, '\n')
    .split('\n')
    .map((line) => splitInlineMath(line).map((piece) => ('math' in piece ? latexToText(piece.math) : piece.text)).join(''))
    .join('\n');
}
