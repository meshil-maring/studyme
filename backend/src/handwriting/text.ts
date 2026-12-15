import { z } from 'zod';

import { AiError } from '../ai/model.ts';
import { mendLatexDeep } from '../share/app/math-text.ts';

// The text the AI writes when it reads handwritten pages, and the marks it leaves in it. The marks
// stay in the text until the student has checked it in the app (mobile/src/lib/handwriting-import.ts
// reads them the same way):
//   [[?guess]]      words it could make out but isn't sure of, with its best guess
//   [?]             something it couldn't read at all
//   [[DIAGRAM 2.1]] where a drawing is: the first one on page 2 ([[DIAGRAM 1]] while reading a page)

/** "[[?photosynthesis]]": a guess. A single "]" may be inside (as in \sqrt[3]{x}), never "]]" or a new line. */
export const UNSURE = /\[\[\?((?:[^\]\n]|\](?!\]))*?)\]\]/g;
/** "[?]": unreadable. */
export const UNREADABLE = /\[\?\]/g;
/** "[[DIAGRAM 1]]" or "[[DIAGRAM 2.1]]". */
export const DIAGRAM_MARK = /\[\[\s*DIAGRAM\s+(\d+)(?:\.(\d+))?\s*\]\]/gi;

const countOf = (text: string, pattern: RegExp) => text.match(new RegExp(pattern.source, pattern.flags))?.length ?? 0;

/** The guesses in a text, in order. */
export const guessesIn = (text: string) => [...text.matchAll(new RegExp(UNSURE.source, 'g'))].map((m) => m[1].trim());
export const unreadableCount = (text: string) => countOf(text, UNREADABLE);
export const unsureCount = (text: string) => countOf(text, UNSURE);

/**
 * The parts of an answer written under "===NAME===" lines, by name in capitals ("META", "TEXT",
 * "PAGE 3"); "===END===" ends the answer. The model sometimes puts the lines in bold or spaces
 * them out, which is fine.
 */
export function readSections(answer: string): Map<string, string> {
  const sections = new Map<string, string>();
  let name: string | null = null;
  let lines: string[] = [];
  const finish = () => {
    if (name !== null && !sections.has(name)) sections.set(name, lines.join('\n').trim());
  };
  for (const line of answer.replace(/\r\n?/g, '\n').split('\n')) {
    const heading = /^\s*[*#]*\s*={3,}\s*([A-Za-z][A-Za-z0-9 .]*?)\s*={3,}\s*[*]*\s*$/.exec(line);
    if (heading) {
      finish();
      name = heading[1].toUpperCase().replace(/\s+/g, ' ');
      lines = [];
      if (name === 'END') break;
      continue;
    }
    if (name !== null) lines.push(line);
  }
  finish();
  sections.delete('END');
  return sections;
}

/** LaTeX commands that start with a letter JSON would read as an escape (\b \f \n \r \t). */
const LATEX_LIKE_ESCAPE =
  /^(?:b(?:eta|ar|inom|ig|igg|oldsymbol|ot|ullet|egin|ackslash|mod|ox|reve)|f(?:rac|orall|lat|box)|n(?:abla|eq|u|ot|ewline|leq|geq|parallel|exists)|r(?:ho|ight|ightarrow|angle|ceil|floor|m|ule)|t(?:heta|imes|au|an|anh|ext|extbf|extit|extrm|o|op|riangle|ilde|frac|herefore))(?![A-Za-z])/;

/**
 * JSON where the model forgot to double the backslashes of LaTeX ("\frac" instead of "\\frac"),
 * mended: inside strings, a backslash that can't start a JSON escape, or starts a LaTeX command
 * that looks like one (\frac, \theta, \nabla), is made a written backslash. Escaped backslashes,
 * quotes and real escapes are left alone.
 */
export function mendLatexEscapes(json: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < json.length; i++) {
    const ch = json[i];
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = json[i + 1] ?? '';
    if (next === '\\' || next === '"' || next === '/') {
      out += ch + next;
      i++;
    } else if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(json.slice(i + 2, i + 6))) {
      out += json.slice(i, i + 6);
      i += 5;
    } else if ('bfnrt'.includes(next) && next !== '' && !LATEX_LIKE_ESCAPE.test(json.slice(i + 1))) {
      out += ch + next;
      i++;
    } else {
      out += '\\\\';
    }
  }
  return out;
}

/** Drops a ``` fence round the whole text (markdown or plain), keeping fences of real code. */
export function unfenceText(text: string): string {
  const m = /^\s*```(?:markdown|md|text|plaintext)?[ \t]*\n([\s\S]*?)\n```\s*$/i.exec(text);
  return (m ? m[1] : text).trim();
}

/** The JSON object in an answer, checked against a schema; an AiError when it can't be used. */
export function readAnswerJson<T>(answer: string, schema: z.ZodType<T>): T {
  const text = unfenceText(answer);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let value: unknown = null;
  if (start >= 0 && end > start) {
    const json = text.slice(start, end + 1);
    try {
      value = JSON.parse(mendLatexEscapes(json));
    } catch {
      try {
        value = JSON.parse(json);
      } catch {
        value = null;
      }
    }
  }
  // A command LATEX_LIKE_ESCAPE doesn't list (\boxtimes) is still read as an escape: mendLatex has it.
  const parsed = schema.safeParse(mendLatexDeep(value));
  if (!parsed.success) throw new AiError("The AI's answer came out garbled.", 502, true);
  return parsed.data;
}

/**
 * Text the AI wrote, made fit for a note: only the student's own words and our marks. Images,
 * picture links and drawings it might have added are taken out (pictures come from the student's
 * pages and the diagram step, never made up here), and it is cut to `maxChars`.
 */
export function cleanModelText(text: string, maxChars: number): string {
  return unfenceText(text.replace(/\r\n?/g, '\n'))
    .replace(/^[ \t]*:::[ \t]*diagram\b[^\n]*\n[\s\S]*?^[ \t]*:::[ \t]*$/gim, '')
    .replace(/<svg[\s>][\s\S]*?<\/svg>/gi, '')
    .replace(/^[ \t]*:::[ \t]*image\b.*$/gim, '')
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxChars);
}

/** Words of four letters or more, lower case, for comparing what two texts say. */
export function contentWords(text: string): Set<string> {
  const plain = text
    .replace(new RegExp(UNSURE.source, 'g'), ' $1 ')
    .replace(/\\[a-zA-Z]+/g, ' ')
    .toLowerCase();
  return new Set(plain.match(/\p{L}{4,}/gu) ?? []);
}

/** Numbers written in a text ("12", "3.5", "0,25" → "0.25"), not counting list numbers. */
export function numbersIn(text: string): Set<string> {
  const found = new Set<string>();
  const withoutListNumbers = text.replace(/^\s*\d+[.)]\s/gm, ' ');
  for (const m of withoutListNumbers.matchAll(/\d+(?:[.,]\d+)?/g)) found.add(m[0].replace(',', '.'));
  return found;
}
