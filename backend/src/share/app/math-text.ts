// Copied from mobile/src/lib/math-text.ts by scripts/copy-app-files.ts. Don't change it here: change
// the app's file, then run npm run share:copy.
// Maths in note text, written the way LaTeX and most AI apps write it:
//
//   inline:   $x^2 + y^2 = z^2$      or  \(x^2\)
//   display:  $$\int_a^b f(x)\,dx$$  or  \[ … \]  (on their own lines; see rich-text.ts)
//
// "$" follows the Pandoc rule so prices still read as text: an opening $ must have a
// non-space right after it, a closing $ a non-space right before it and no digit right after
// it. "\$" is a plain dollar sign.

export type MathPiece = { text: string } | { math: string; display?: boolean };

/** Where the next inline formula starts and ends in `text`, from `from`, or null. */
export function nextInlineMath(text: string, from: number): { start: number; end: number; math: string; display: boolean } | null {
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      if (text[i + 1] === '(') {
        const close = text.indexOf('\\)', i + 2);
        if (close !== -1 && close > i + 2) return { start: i, end: close + 2, math: text.slice(i + 2, close), display: false };
      }
      i++; // skip the escaped character (e.g. \$)
      continue;
    }
    if (c !== '$') continue;
    // $$…$$ inside a line: a formula in display style.
    if (text[i + 1] === '$') {
      const close = text.indexOf('$$', i + 2);
      if (close !== -1 && text.slice(i + 2, close).trim()) {
        return { start: i, end: close + 2, math: text.slice(i + 2, close).trim(), display: true };
      }
      i++;
      continue;
    }
    const after = text[i + 1];
    if (after === undefined || /\s/.test(after)) continue;
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === '\\') {
        j++;
        continue;
      }
      if (text[j] !== '$') continue;
      // The next $ must close it; if it can't ("$5, then $x$"), this $ was not maths.
      if (/\s/.test(text[j - 1]) || /\d/.test(text[j + 1] ?? '')) break;
      return { start: i, end: j + 1, math: text.slice(i + 1, j), display: false };
    }
  }
  return null;
}

/** Splits a line into text and inline formulas. "\$" in the text becomes "$". */
export function splitInlineMath(text: string): MathPiece[] {
  const pieces: MathPiece[] = [];
  let at = 0;
  for (;;) {
    const found = nextInlineMath(text, at);
    if (!found) break;
    if (found.start > at) pieces.push({ text: unescapeDollars(text.slice(at, found.start)) });
    pieces.push(found.display ? { math: found.math, display: true } : { math: found.math });
    at = found.end;
  }
  if (at < text.length) pieces.push({ text: unescapeDollars(text.slice(at)) });
  return pieces;
}

/** Whether a line has any inline formula. */
export function hasInlineMath(text: string): boolean {
  return nextInlineMath(text, 0) !== null;
}

const unescapeDollars = (text: string) => text.replace(/\\\$/g, '$');

// --- Commands JSON read as escapes ------------------------------------------------
// JSON reads "\b", "\f", "\n", "\r" and "\t" as escapes, so LaTeX written into it with single
// backslashes loses some of them: "\bar{x}" arrives as a backspace and "ar{x}" (shown as "□ar{x}"),
// "\frac" as a form feed and "rac", "\rho" as a return and "ho", "\times" as a tab and "imes",
// "\neq" as a line break and "eq". AI apps' answers sometimes come that way, and notes and cards
// were saved like that. mendLatex puts the commands back. No note has a backspace in it, nor a form
// feed, return or tab before a command's name, so those are mended anywhere. A line break, or a tab
// before a name as short as the "o" of \to, can be just that: it is mended only inside a formula.

/** The letter each escape is written with. */
const ESCAPE_LETTER: Record<string, string> = { '\u0008': 'b', '\u000c': 'f', '\r': 'r', '\t': 't', '\n': 'n' };

/** The rest of a command's name after that letter, mended wherever it is. Any backspace is one. */
const NAME_ANYWHERE: Record<string, RegExp> = {
  b: /^/,
  f: /^(?:rac|orall|lat|box|rown)(?![A-Za-z])/,
  r: /^(?:ho|ight[A-Za-z]*|angle|ceil|floor|brace|brack|vert|Vert|m)(?![A-Za-z])/,
  t: /^(?:(?:imes|heta|ilde|riangle[A-Za-z]*|herefore|frac|binom)(?![A-Za-z])|ext[A-Za-z]*\{)/,
};

/** Commands a line break can stand for: \nabla, \neq, \nu, \not… */
const LINE_BREAK_NAMES =
  'abla|eq|eg|e|u|ot|otin|i|mid|ewline|leq|geq|parallel|exists|subseteq|supseteq|sim|cong|atural|olimits|onumber|otag|[Rr]ightarrow|[Ll]eftarrow|[Ll]eftrightarrow';

/** …and the rest of a name mended only inside a formula. */
const NAME_IN_FORMULA: Record<string, RegExp> = {
  t: /^(?:o|op|au|an|anh|ag|ext[A-Za-z]*)(?![A-Za-z])/,
  n: new RegExp(`^(?:${LINE_BREAK_NAMES})(?![A-Za-z])`),
};

/** Text that may have a misread command, so most text is passed over at once. */
const MAYBE_MISREAD = new RegExp(`[\\u0008\\u000c]|[\\r\\t][A-Za-z]|\\n(?:${LINE_BREAK_NAMES})(?![A-Za-z])`);

type LineKind = 'text' | 'math' | 'code';
const MATH_FENCE = /^```\s*(?:math|latex|tex|katex)\s*$/i;
const MATH_ENVIRONMENT = /^\\begin\{(equation|align|gather|multline|alignat|flalign)\*?\}/;

/**
 * Which lines are a displayed equation ($$ … $$, \[ … \], ```math or \begin{align} …, on one line
 * or over several) and which are code, as the note reader sees them: an equation that never closes
 * is text, code runs to the end.
 */
function lineKinds(lines: string[]): LineKind[] {
  const kinds = lines.map((): LineKind => 'text');
  for (let i = 0; i < lines.length; i++) {
    const first = lines[i].trim();
    const env = MATH_ENVIRONMENT.exec(first)?.[1];
    let kind: LineKind = 'math';
    let closes: ((line: string) => boolean) | null = null;
    // The opening line after its opener, in case the equation closes on it too.
    let rest = '';
    if (MATH_FENCE.test(first)) {
      closes = (line) => line.trim().startsWith('```');
    } else if (first.startsWith('```')) {
      kind = 'code';
      closes = (line) => line.trim().startsWith('```');
    } else if (first.startsWith('$$') || first.startsWith('\\[')) {
      const close = first.startsWith('$$') ? '$$' : '\\]';
      closes = (line) => line.trimEnd().endsWith(close);
      rest = first.slice(2);
    } else if (env) {
      closes = (line) => line.includes(`\\end{${env}`);
      rest = first;
    }
    if (!closes) continue;
    if (rest && closes(rest)) {
      kinds[i] = 'math';
      continue;
    }
    let end = i + 1;
    while (end < lines.length && !closes(lines[end])) end++;
    if (end === lines.length && kind === 'math') continue;
    for (let j = i; j <= Math.min(end, lines.length - 1); j++) kinds[j] = kind;
    i = end;
  }
  return kinds;
}

/** Where the inline formulas of a text are ($…$, \(…\), $$…$$ in a line), as [start, end) pairs. */
function inlineFormulas(text: string): [number, number][] {
  const found: [number, number][] = [];
  let lineStart = 0;
  for (const line of text.split('\n')) {
    for (let at = 0; ; ) {
      const formula = nextInlineMath(line, at);
      if (!formula) break;
      found.push([lineStart + formula.start, lineStart + formula.end]);
      at = formula.end;
    }
    lineStart += line.length + 1;
  }
  return found;
}

/**
 * The text with the LaTeX commands JSON read as escapes put back (see above). `formula` says the
 * whole text is one formula, as latexToText gets it; a line break is still only mended there before
 * a name of two or more letters, since a displayed equation can run over lines ("x = 1\nu = 2" may
 * be "u = 2" on a line of its own).
 */
export function mendLatex(text: string, formula = false): string {
  if (!MAYBE_MISREAD.test(text)) return text;
  // `short`: a line break before a one-letter name (\ne, \nu, \ni), the likeliest to be just that.
  const found: { at: number; letter: string; anywhere: boolean; short: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const letter = ESCAPE_LETTER[text[i]];
    if (!letter) continue;
    const rest = text.slice(i + 1, i + 41);
    if (NAME_ANYWHERE[letter]?.test(rest)) {
      found.push({ at: i, letter, anywhere: true, short: false });
      continue;
    }
    const name = NAME_IN_FORMULA[letter]?.exec(rest)?.[0];
    if (name) found.push({ at: i, letter, anywhere: false, short: letter === 'n' && name.length === 1 });
  }
  if (found.length === 0) return text;

  let inFormula = (_at: number, short: boolean) => formula && !short;
  if (!formula && found.some((f) => !f.anywhere)) {
    // Each line's kind, with the sure commands put back (a mended "\begin{align}" opens an equation)…
    // (Split into UTF-16 units, as `at` counts them: an emoji is two.)
    const sure = text.split('');
    for (const f of found) if (f.anywhere) sure[f.at] = '\\';
    const lines = sure.join('').split('\n');
    const kinds = lineKinds(lines);
    const starts: number[] = [];
    for (let at = 0, n = 0; n < lines.length; at += lines[n].length + 1, n++) starts.push(at);
    const lineAt = (at: number) => {
      let low = 0;
      let high = starts.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (starts[mid] <= at) low = mid;
        else high = mid - 1;
      }
      return low;
    };
    // …and the inline formulas there would be with every one put back.
    const probe = text.split('');
    for (const f of found) probe[f.at] = '\\';
    const formulas = inlineFormulas(probe.join(''));
    const inInline = (at: number) => formulas.some(([start, end]) => start < at && at < end);
    inFormula = (at, short) => {
      const line = lineAt(at);
      if (text[at] !== '\n') return kinds[line] === 'math' || (kinds[line] === 'text' && inInline(at));
      // A line break between two lines: not in code, nor the one after a lone "$$" or "\[".
      if (kinds[line] === 'code' || kinds[line + 1] === 'code') return false;
      if (kinds[line] === 'math' && kinds[line + 1] === 'math' && !short) return true;
      if (/^(?:\$\$|\\\[)$/.test(lines[line].trim())) return false;
      return inInline(at);
    };
  }

  let out = '';
  let last = 0;
  for (const f of found) {
    if (!f.anywhere && !inFormula(f.at, f.short)) continue;
    out += `${text.slice(last, f.at)}\\${f.letter}`;
    last = f.at + 1;
  }
  return out + text.slice(last);
}

/** mendLatex for every text in a value read from JSON: an AI app's answer, a saved quiz. */
export function mendLatexDeep<T>(value: T): T {
  if (typeof value === 'string') return mendLatex(value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => mendLatexDeep(item)) as T;
  if (value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mendLatexDeep(item)])) as T;
  }
  return value;
}

// --- Maths as plain text --------------------------------------------------------
// For places that can't typeset (the standard note view, previews, flashcards, reading
// aloud): "\frac{a}{b}" → "a/b", "\alpha" → "α", "x^2" → "x²". It is a readable
// approximation, not a full LaTeX reader.

const SYMBOLS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η',
  theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π',
  varpi: 'ϖ', rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'φ',
  varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ',
  Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠',
  neq: '≠', approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝', infty: '∞',
  to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐', leftrightarrow: '↔',
  Leftrightarrow: '⇔', implies: '⇒', iff: '⇔', mapsto: '↦', gets: '←',
  sum: 'Σ', prod: 'Π', int: '∫', iint: '∬', iiint: '∭', oint: '∮', partial: '∂', nabla: '∇',
  in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇', cup: '∪', cap: '∩',
  emptyset: '∅', varnothing: '∅', forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨', wedge: '∧',
  vee: '∨', angle: '∠', perp: '⊥', parallel: '∥', circ: '∘', degree: '°', ldots: '…', cdots: '⋯',
  dots: '…', vdots: '⋮', ddots: '⋱', prime: '′', hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ',
  mathbb: '', langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉',
  quad: ' ', qquad: '  ', ',': ' ', ';': ' ', ':': ' ', '!': '', ' ': ' ', '\\': '; ',
  sin: 'sin', cos: 'cos', tan: 'tan', cot: 'cot', sec: 'sec', csc: 'csc', log: 'log', ln: 'ln',
  exp: 'exp', lim: 'lim', max: 'max', min: 'min', det: 'det', arcsin: 'arcsin', arccos: 'arccos',
  arctan: 'arctan', sinh: 'sinh', cosh: 'cosh', tanh: 'tanh', gcd: 'gcd', deg: 'deg',
  left: '', right: '', big: '', Big: '', bigg: '', Bigg: '', displaystyle: '', textstyle: '',
  nonumber: '', notag: '', limits: '', nolimits: '',
};

const BLACKBOARD: Record<string, string> = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', P: 'ℙ' };
const SUPERSCRIPT: Record<string, string> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ',
};
const SUBSCRIPT: Record<string, string> = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
  '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎',
};

/** Reads one {…} group (or one character) at `i`: its content and where it ends. */
function readGroup(s: string, i: number): { body: string; end: number } {
  while (s[i] === ' ') i++;
  if (s[i] !== '{') {
    if (s[i] === '\\') {
      const name = /^\\([A-Za-z]+|.)/.exec(s.slice(i))?.[0] ?? '\\';
      return { body: name, end: i + name.length };
    }
    return { body: s[i] ?? '', end: i + 1 };
  }
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '{') depth++;
    else if (s[j] === '}' && --depth === 0) return { body: s.slice(i + 1, j), end: j + 1 };
  }
  return { body: s.slice(i + 1), end: s.length };
}

/** Wraps a part in brackets unless it is one symbol or number, e.g. a/(b+c), 1/(2a), 1/2. */
const grouped = (text: string) => (/^(?:.|\d+(?:\.\d+)?|\(.*\))$/u.test(text) ? text : `(${text})`);

function scripted(text: string, map: Record<string, string>, mark: string): string {
  const chars = [...text];
  return chars.every((c) => map[c]) ? chars.map((c) => map[c]).join('') : `${mark}${grouped(text)}`;
}

/** A readable plain-text version of a formula. */
export function latexToText(latex: string): string {
  let out = '';
  const s = mendLatex(latex, true).replace(/\\begin\{[a-z*]+\}(\{[^}]*\})?|\\end\{[a-z*]+\}/g, ' ').replace(/&/g, ' ');
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (c === '\\') {
      const name = /^\\([A-Za-z]+|.)/.exec(s.slice(i))?.[1] ?? '';
      i += name.length + 1;
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
        const top = readGroup(s, i);
        const bottom = readGroup(s, top.end);
        out += `${grouped(latexToText(top.body))}/${grouped(latexToText(bottom.body))}`;
        i = bottom.end;
      } else if (name === 'sqrt') {
        let index = '';
        if (s[i] === '[') {
          const close = s.indexOf(']', i);
          index = s.slice(i + 1, close);
          i = close + 1;
        }
        const arg = readGroup(s, i);
        out += `${index === '3' ? '∛' : index === '4' ? '∜' : index ? scripted(index, SUPERSCRIPT, '') : ''}√${grouped(latexToText(arg.body))}`;
        i = arg.end;
      } else if (name === 'mathbb') {
        const arg = readGroup(s, i);
        out += BLACKBOARD[arg.body] ?? arg.body;
        i = arg.end;
      } else if (['text', 'mathrm', 'mathbf', 'mathit', 'mathsf', 'mathcal', 'operatorname', 'boxed', 'vec', 'overline', 'hat', 'bar', 'textbf', 'textit', 'ce', 'pu', 'tag'].includes(name)) {
        const arg = readGroup(s, i);
        const inner = name.startsWith('text') || name === 'operatorname' ? arg.body : latexToText(arg.body);
        out += name === 'vec' ? `${inner}⃗` : name === 'hat' ? `${inner}̂` : name === 'bar' || name === 'overline' ? `${inner}̄` : name === 'tag' ? ` (${inner})` : inner;
        i = arg.end;
      } else if (name in SYMBOLS) {
        const symbol = SYMBOLS[name];
        // Keep words apart: "\sin x" → "sin x", "\pi r" → "π r".
        out += /^[a-z]{2,}$/i.test(symbol) && /\w$/.test(out) ? ` ${symbol}` : symbol;
      } else if (name === '{' || name === '}' || name === '$' || name === '%' || name === '#' || name === '_') {
        out += name;
      }
      // Anything else (\label, \mathstrut…) is left out.
      continue;
    }
    if (c === '^' || c === '_') {
      const arg = readGroup(s, i + 1);
      out += scripted(latexToText(arg.body), c === '^' ? SUPERSCRIPT : SUBSCRIPT, c);
      i = arg.end;
      continue;
    }
    if (c === '{' || c === '}') {
      i++;
      continue;
    }
    out += c === '~' ? ' ' : c;
    i++;
  }
  return out.replace(/\s+/g, ' ').trim();
}
