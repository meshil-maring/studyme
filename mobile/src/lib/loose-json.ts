// Reading JSON a student copied out of an AI chat. It may have a fence or a sentence around it,
// trailing commas, real line breaks inside its texts, curly quotes, and formulas whose backslashes
// weren't doubled: "\times" is valid JSON for a tab and "imes", so those are put right first.

import { mendLatexDeep } from '@/lib/math-text';

/** LaTeX names that start like a JSON escape (\b \f \n \r \t \u), so they can be told apart from one. */
const LATEX =
  /^(?:b(?:ar|eta|egin|ecause|f|ig[a-zA-Z]*|inom|mod|ot|oldsymbol|oxed|ullet)|f(?:rac|orall|lat|box)|n(?:abla|eq|otin|parallel|leq|geq|ewline)|r(?:ho|ight[a-zA-Z]*|angle|ceil|floor|m)|t(?:imes|heta|ext[a-z]*|an|anh|au|o|op|frac|herefore|riangle[a-z]*|ilde)|u(?:parrow|psilon|nderline|nderbrace|nderset|plus|nit))$/;
/** These read as well as a new line and a short name, e.g. "\ni = 0" in code, so only inside a formula. */
const IN_FORMULA = /^n(?:e|eg|i|ot|u|mid)$/;

/** Whether the text being written at `at` has a $ still open: it is inside a formula. */
function inFormula(json: string, at: number): boolean {
  const text = json.slice(json.lastIndexOf('"', at) + 1, at);
  return (text.match(/\$(?!\{)/g) ?? []).length % 2 === 1;
}

/** Doubles the backslashes JSON would misread or refuse, leaving the ones that are already right. */
function fixBackslashes(json: string): string {
  return json.replace(/\\(\\|[A-Za-z]+|[\s\S])/g, (whole, rest: string, at: number) => {
    if (rest === '\\' || rest === '"' || rest === '/') return whole;
    const latex = LATEX.test(rest) || (IN_FORMULA.test(rest) && inFormula(json, at));
    if (!latex && /^[bfnrt]/.test(rest)) return whole;
    if (!latex && rest.startsWith('u') && /^[0-9a-f]{4}/i.test(json.slice(at + 2))) return whole;
    return `\\${whole}`;
  });
}

/** Writes real line breaks and tabs inside texts as \n and \t, which JSON needs. */
function escapeBreaks(json: string): string {
  let inText = false;
  let out = '';
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (inText && c === '\\') {
      out += c + (json[++i] ?? '');
      continue;
    }
    if (c === '"') inText = !inText;
    out += !inText ? c : c === '\n' ? '\\n' : c === '\r' ? '' : c === '\t' ? '\\t' : c;
  }
  return out;
}

/** The part between the first bracket and the last one that closes it. */
function between(text: string): string | null {
  const start = text.search(/[[{]/);
  if (start === -1) return null;
  const end = text.lastIndexOf(text[start] === '{' ? '}' : ']');
  return end > start ? text.slice(start, end + 1) : null;
}

/** The JSON in a copied answer; null when there is none that can be read. */
export function readLooseJson(answer: string): unknown {
  // Inside a fence when there is one: a sentence before it may have brackets of its own.
  const fenced = /```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```/i.exec(answer)?.[1];
  for (const text of [fenced, answer]) {
    const json = text ? between(text) : null;
    if (!json) continue;
    const fixed = escapeBreaks(fixBackslashes(json));
    const tries = [fixed, fixed.replace(/,(\s*[}\]])/g, '$1')];
    tries.push(escapeBreaks(fixBackslashes(json.replace(/[“”]/g, '"'))).replace(/,(\s*[}\]])/g, '$1'));
    for (const t of tries) {
      try {
        // A command LATEX doesn't list (\boxtimes) still arrives as an escape: mendLatex has the rest.
        return mendLatexDeep(JSON.parse(t) as unknown);
      } catch {
        // the next way of reading it
      }
    }
  }
  return null;
}
