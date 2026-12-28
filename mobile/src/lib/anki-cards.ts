// What a card from AnkiDroid says, as one of this app's cards. In Anki a card is a note's fields put
// into its note type's templates ("{{Front}}<hr id=answer>{{Back}}"), which makes a small web page.
// Here the question is plain text with maths, and the answer has light formatting (lib/rich-text.ts).
// Pictures and sounds are taken out by name, to be attached to that side of the card.

/** A note type: the names of its fields, and a question and answer template for each of its cards. */
export type AnkiNoteType = { cloze: boolean; fields: string[]; templates: { question: string; answer: string }[] };

export type AnkiCard = {
  id: string;
  type: AnkiNoteType;
  /** Which template it is made with; on a cloze note, which gap (0 is c1). */
  ord: number;
  /** The note's fields, in the order of the type's (HTML). */
  fields: string[];
  tags: string;
  /** The deck it is in, with the decks around that. */
  deck: string[];
};

export type ReadCard = { front: string; back: string; frontMedia: string[]; backMedia: string[] };

/** Said in place of a side that is only a picture or a sound, or has nothing on it. */
export const PICTURE_ONLY = 'See the picture';
export const SOUND_ONLY = 'Listen';
export const NO_ANSWER = '(No answer)';

/**
 * The card's two sides, or null when it can't be one here: nothing on its front (Anki keeps those
 * until they are cleaned up), or a picture with parts hidden ("image occlusion").
 */
export function readAnkiCard(card: AnkiCard): ReadCard | null {
  const { type, ord } = card;
  const template = type.templates[type.cloze ? 0 : ord];
  if (!template) return null;
  if (type.cloze && card.fields.some((field) => /\{\{c[\d,]+::image-occlusion:/.test(field))) return null;
  if (type.cloze && !card.fields.some((field) => hasGap(field, ord + 1))) return null;

  const front = toText(fillTemplate(template.question, card, 'question'), false);
  if (!front.text && front.media.length === 0) return null;
  const back = toText(answerOnly(fillTemplate(template.answer, card, 'answer')), true);
  return {
    front: front.text || mediaOnly(front.media),
    back: back.text || (back.media.length > 0 ? mediaOnly(back.media) : NO_ANSWER),
    frontMedia: front.media,
    backMedia: back.media,
  };
}

const mediaOnly = (names: string[]) => (names.some((name) => !isSound(name)) ? PICTURE_ONLY : SOUND_ONLY);
const isSound = (name: string) => /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|3gp|spx)$/i.test(name);

// --- Templates ---------------------------------------------------------------------------------------

/** Stands where the answer template repeats the question. */
const QUESTION_HERE = '\uE002';

type Side = 'question' | 'answer';

/** Puts the note's fields into a template: {{Field}}, {{filter:Field}}, {{#Field}}…{{/Field}}, {{^Field}}…{{/Field}}. */
function fillTemplate(template: string, card: AnkiCard, side: Side): string {
  const value = (name: string): string => {
    const at = card.type.fields.indexOf(name);
    if (at !== -1) return card.fields[at] ?? '';
    if (name === 'Tags') return card.tags;
    if (name === 'Deck') return card.deck.join('::');
    if (name === 'Subdeck') return card.deck[card.deck.length - 1];
    return '';
  };
  const filled = (name: string): boolean => {
    const gap = /^c(\d+)$/.exec(name);
    if (gap && !card.type.fields.includes(name)) return Number(gap[1]) === card.ord + 1;
    return /<(img|audio|video)\b/i.test(value(name)) || decode(value(name).replace(/<[^>]*>/g, '')).trim() !== '';
  };

  let out = '';
  // Whether what is being read is shown, for each {{#…}} it is inside.
  const shown: boolean[] = [];
  for (const tag of template.replace(/<!--[\s\S]*?-->/g, '').matchAll(/([\s\S]*?)(?:\{\{([\s\S]*?)\}\}|$)/g)) {
    const visible = shown.every(Boolean);
    if (visible) out += tag[1];
    const inside = tag[2]?.trim();
    if (!inside) continue;
    if (inside[0] === '#') shown.push(filled(inside.slice(1).trim()));
    else if (inside[0] === '^') shown.push(!filled(inside.slice(1).trim()));
    else if (inside[0] === '/') shown.pop();
    else if (visible) out += fillField(inside, card, side, value);
  }
  return out;
}

function fillField(inside: string, card: AnkiCard, side: Side, value: (name: string) => string): string {
  if (inside === 'FrontSide') return side === 'answer' ? QUESTION_HERE : '';
  // "type:cloze:Text": the field is last, and the filters are applied from it outwards.
  const parts = inside.split(':').map((part) => part.trim());
  const name = parts.pop()!;
  let text = value(name);
  for (const filter of parts.reverse()) {
    if (filter === 'cloze') text = fillGaps(text, card.ord + 1, side);
    // A box to type in, or a hint to tap: with the question they would give the answer away.
    else if ((filter === 'type' || filter === 'hint') && side === 'question') text = '';
    else if (filter.startsWith('tts')) text = '';
    else if (filter === 'text') text = text.replace(/<[^>]*>/g, '');
    else if (filter === 'kanji') text = text.replace(FURIGANA, '$1');
    else if (filter === 'kana') text = text.replace(FURIGANA, '$2');
    else if (filter === 'furigana') text = text.replace(FURIGANA, '$1($2)');
  }
  return text;
}

/** " 漢字[かんじ]": a word with its reading. "[sound:…]" is written the same way, and isn't one. */
const FURIGANA = / ?([^ >\]]+?)\[(?!sound:|\$|\/|latex)([^\]]+?)\]/g;

/** An answer without the question it repeats: usually what comes after <hr id=answer>. */
function answerOnly(html: string): string {
  const [before, ...after] = html.split(/<hr\b[^>]*\bid\s*=\s*["']?answer\b[^>]*>/i);
  const rest = after.join('<hr>');
  const written = rest.replace(/<(?!img|audio|video)[^>]*>/gi, '');
  const answer = after.length > 0 && decode(written).trim() ? rest : before + rest;
  return answer.split(QUESTION_HERE).join('');
}

// --- Gaps ("{{c1::Paris::city}}") ----------------------------------------------------------------------

type Gap = { numbers: number[]; children: (string | Gap)[] };

/** The text and its gaps, which can be inside each other. */
function readGaps(text: string): (string | Gap)[] {
  const root: Gap = { numbers: [], children: [] };
  const open: Gap[] = [root];
  const starts: number[] = [];
  let at = 0;
  for (const token of text.matchAll(/\{\{c(\d+(?:,\d+)*)::|\}\}/g)) {
    const inside = open[open.length - 1];
    if (token[1] === undefined && open.length === 1) continue; // "}}" that closes nothing
    if (token.index > at) inside.children.push(text.slice(at, token.index));
    at = token.index + token[0].length;
    if (token[1] !== undefined) {
      const gap: Gap = { numbers: token[1].split(',').map(Number), children: [] };
      inside.children.push(gap);
      open.push(gap);
      starts.push(token.index);
    } else {
      open.pop();
      starts.pop();
    }
  }
  // A gap that isn't closed is only text.
  if (starts.length > 0) {
    const from = starts[0];
    return [...readGaps(text.slice(0, from)), text.slice(from)];
  }
  if (at < text.length) root.children.push(text.slice(at));
  return root.children;
}

const hasGap = (text: string, number: number): boolean => {
  const inGaps = (parts: (string | Gap)[]): boolean =>
    parts.some((part) => typeof part !== 'string' && (part.numbers.includes(number) || inGaps(part.children)));
  return text.includes('{{c') && inGaps(readGaps(text));
};

/** The text with gap `number` empty (its hint in it, if it has one), or filled in and bold for the answer. */
function fillGaps(text: string, number: number, side: Side): string {
  const show = (parts: (string | Gap)[]): string =>
    parts
      .map((part) => {
        if (typeof part === 'string') return part;
        let hint = '';
        const words = part.children.map((child) => {
          if (typeof child !== 'string') return child;
          const at = child.indexOf('::');
          if (at === -1) return child;
          hint = child.slice(at + 2);
          return child.slice(0, at);
        });
        if (!part.numbers.includes(number)) return show(words);
        return side === 'question' ? `[${hint || '...'}]` : `<b>${show(words)}</b>`;
      })
      .join('');
  return show(readGaps(text));
}

// --- HTML to text ------------------------------------------------------------------------------------

// While a side is read, these stand in for what mustn't be changed or counted as words yet:
const HELD = /\uE000(\d+)\uE001/g; // a formula or code, put back at the end
const LINE = '\uE003'; // a new line starts here, unless one just did
const INDENT = '\uE004'; // a space in front of a list item, kept

type HtmlNode = string | { tag: string; attrs: string; children: HtmlNode[] };

const VOID = new Set(['br', 'hr', 'img', 'input', 'wbr', 'source', 'col', 'meta', 'link']);
const DROPPED = new Set(['head', 'title', 'template', 'rp', 'svg', 'button']);
const BLOCKS = new Set([
  ...['div', 'p', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'center', 'blockquote', 'figure', 'figcaption'],
  ...['ul', 'ol', 'dl', 'dt', 'dd', 'details', 'summary', 'form', 'fieldset', 'address', 'h5', 'h6'],
]);
const MARKS: Record<string, string> = { b: '**', strong: '**', i: '*', em: '*', u: '__', ins: '__', s: '~~', strike: '~~', del: '~~', mark: '==' };
/** An opening one of these ends the one before it, when that wasn't closed. */
const CLOSES: Record<string, string[]> = { li: ['li'], tr: ['tr', 'td', 'th'], td: ['td', 'th'], th: ['td', 'th'], p: ['p'], dt: ['dt', 'dd'], dd: ['dt', 'dd'] };

/** The page as text (with this app's marks when `rich`), and the names of its pictures and sounds. */
export function toText(html: string, rich: boolean): { text: string; media: string[] } {
  const held: string[] = [];
  const media: string[] = [];
  const hold = (text: string) => `\uE000${held.push(text) - 1}\uE001`;
  const addMedia = (name: string) => {
    const clean = name.trim();
    if (clean && !/^(https?:|data:|\/\/)/i.test(clean) && !media.includes(clean)) media.push(clean);
  };

  // Scripts and styles go first: a "<" in a script would be read as a tag.
  const page = holdMaths(html.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ''), hold);
  const text = write(readHtml(page), { rich, hold, addMedia, depth: 0 })
    // Lines: as many as were asked for, but never more than one empty one.
    .replace(/[ \n\uE003]*[\n\uE003][ \n\uE003]*/g, (gap) => {
      const breaks = (gap.match(/\n/g)?.length ?? 0) + (gap.includes(LINE) ? 1 : 0);
      return breaks > 1 ? '\n\n' : '\n';
    })
    .trim()
    .replace(/ {2,}/g, ' ')
    .split(INDENT)
    .join(' ')
    .replace(HELD, (_, n: string) => held[Number(n)]);
  return { text: text.trim(), media };
}

/** Takes the formulas out, written in this app's way: $…$ in a line, $$…$$ on their own. */
function holdMaths(html: string, hold: (text: string) => string): string {
  const formula = (display: boolean) => (whole: string, body: string, at: number) => {
    const latex = decode(body.replace(/<br\s*\/?>|<\/?div[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
    if (!latex) return '';
    if (display) return hold(`$$${latex}$$`);
    // A "$" can't close a formula in front of a digit (that is how prices are told apart).
    return hold(latex.includes('$') || /^\d/.test(html.slice(at + whole.length)) ? `\\(${latex}\\)` : `$${latex}$`);
  };
  let next = html;
  const replace = (pattern: RegExp, display: boolean) => {
    html = next;
    next = html.replace(pattern, formula(display));
  };
  replace(/<anki-mathjax\b[^>]*\bblock\s*=\s*["']?true[^>]*>([\s\S]*?)<\/anki-mathjax>/gi, true);
  replace(/<anki-mathjax\b[^>]*>([\s\S]*?)<\/anki-mathjax>/gi, false);
  replace(/\\\[([\s\S]*?)\\\]/g, true);
  replace(/\\\(([\s\S]*?)\\\)/g, false);
  replace(/\[\$\$\]([\s\S]*?)\[\/\$\$\]/g, true);
  replace(/\[\$\]([\s\S]*?)\[\/\$\]/g, false);
  // [latex] holds any LaTeX: mostly a formula with its own $ signs, which are left as they are.
  html = next;
  return html.replace(/\[latex\]([\s\S]*?)\[\/latex\]/gi, (whole, body: string, at: number) =>
    /\$|\\\(|\\\[/.test(body) ? holdMaths(body, hold) : formula(body.includes('\\begin'))(whole, body, at),
  );
}

function readHtml(html: string): HtmlNode[] {
  const root = { tag: '', attrs: '', children: [] as HtmlNode[] };
  const open = [root];
  let at = 0;
  const upTo = (end: number) => {
    if (end > at) open[open.length - 1].children.push(html.slice(at, end));
  };
  for (const match of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g)) {
    upTo(match.index);
    at = match.index + match[0].length;
    const tag = match[2].toLowerCase();
    if (match[1]) {
      const from = open.findLastIndex((node) => node.tag === tag);
      if (from > 0) open.length = from;
      continue;
    }
    if (CLOSES[tag]) {
      // Only back to the list or table it is in, which may be inside another.
      const edge = open.findLastIndex((node) => ['ul', 'ol', 'table', 'dl', 'div', ''].includes(node.tag));
      const from = open.findIndex((node, i) => i > edge && CLOSES[tag].includes(node.tag));
      if (from > 0) open.length = from;
    }
    const node = { tag, attrs: match[3], children: [] as HtmlNode[] };
    open[open.length - 1].children.push(node);
    if (!VOID.has(tag) && !match[3].endsWith('/')) open.push(node);
  }
  upTo(html.length);
  return root.children;
}

type Writing = { rich: boolean; hold: (text: string) => string; addMedia: (name: string) => void; depth: number };

function write(nodes: HtmlNode[], how: Writing): string {
  return nodes.map((node) => writeNode(node, how)).join('');
}

function writeNode(node: HtmlNode, how: Writing): string {
  // In a page, line breaks in the text are only spaces.
  if (typeof node === 'string') {
    return decode(node)
      .replace(/\[sound:([^\]]+)\]/g, (_, name: string) => {
        how.addMedia(name);
        return '';
      })
      .replace(/\[anki:play:[^\]]*\]/g, '')
      .replace(/\s+/g, ' ');
  }
  const { tag, children } = node;
  if (DROPPED.has(tag)) return '';
  if (tag === 'br') return '\n';
  if (tag === 'hr') return how.rich ? `${LINE}---${LINE}` : LINE;
  if (tag === 'img' || tag === 'audio' || tag === 'video' || tag === 'source') {
    how.addMedia(fileName(attribute(node.attrs, 'src')));
    return tag === 'img' ? ' ' : write(children, how);
  }
  if (tag === 'pre' || tag === 'code') {
    const code = plainText(children);
    if (!code.trim()) return '';
    if (!how.rich) return LINE + how.hold(code.replace(/^\n+|\s+$/g, '')) + LINE;
    if (tag === 'code' && !code.includes('\n')) return code.includes('`') ? code : how.hold(`\`${code}\``);
    return LINE + how.hold(`\`\`\`\n${code.replace(/^\n+|\s+$/g, '')}\n\`\`\``) + LINE;
  }
  if (tag === 'table') return LINE + writeTable(node, how) + LINE;
  if (tag === 'ul' || tag === 'ol') return LINE + writeList(node, how) + LINE;
  if (tag === 'li') return `${LINE}${bullet(how)}${oneBlock(write(children, how))}${LINE}`;
  if (tag === 'rt') return `(${write(children, how)})`;

  const inside = write(children, how);
  if (/^h[1-4]$/.test(tag)) {
    const words = inside.replace(/[\n\uE003\uE004 ]+/g, ' ').replace(/\*\*/g, '').trim();
    return words ? `${LINE}${how.rich ? `${'#'.repeat(Number(tag[1]))} ` : ''}${words}${LINE}` : '';
  }
  if (tag === 'sub') return smallText(inside, SUBSCRIPTS);
  if (tag === 'sup') return smallText(inside, SUPERSCRIPTS);
  if (how.rich && MARKS[tag]) return marked(inside, MARKS[tag]);
  return BLOCKS.has(tag) ? LINE + inside + LINE : inside;
}

const bullet = (how: Writing) => (how.rich ? '- ' : '• ');

/** What is in a list item or cell, without the line breaks around it. */
const oneBlock = (text: string) => text.replace(/^[\n\uE003 ]+|[\n\uE003 ]+$/g, '');

function writeList(list: Exclude<HtmlNode, string>, how: Writing): string {
  let number = Number(attribute(list.attrs, 'start')) || 1;
  const inner = { ...how, depth: how.depth + 1 };
  return list.children
    .map((item) => {
      if (typeof item === 'string') return item.trim() ? writeNode(item, how) : '';
      if (item.tag !== 'li') return writeNode(item, inner);
      const text = oneBlock(write(item.children, inner));
      if (!text) return '';
      return `${LINE}${INDENT.repeat(2 * how.depth)}${list.tag === 'ol' ? `${number++}. ` : bullet(how)}${text}${LINE}`;
    })
    .join('');
}

function writeTable(table: Exclude<HtmlNode, string>, how: Writing): string {
  const rows: { header: boolean; cells: string[] }[] = [];
  const captions: string[] = [];
  const visit = (nodes: HtmlNode[]) => {
    for (const node of nodes) {
      if (typeof node === 'string') continue;
      if (node.tag === 'tr') {
        const cells = node.children.filter((c) => typeof c !== 'string' && (c.tag === 'td' || c.tag === 'th')) as Exclude<HtmlNode, string>[];
        if (cells.length > 0) {
          rows.push({ header: cells.every((c) => c.tag === 'th'), cells: cells.map((c) => oneBlock(write(c.children, how))) });
        }
      } else if (node.tag === 'caption') captions.push(oneBlock(write(node.children, how)));
      else visit(node.children);
    }
  };
  visit(table.children);
  const width = Math.max(0, ...rows.map((row) => row.cells.length));
  const before = captions.map((caption) => caption + LINE).join('');
  // One column is a page laid out with a table, not a table of facts.
  if (width <= 1) return before + rows.map((row) => row.cells[0]).join(LINE);
  if (!how.rich) return before + rows.map((row) => row.cells.filter(Boolean).join(' | ').replace(/[\n\uE003]+/g, ' ')).join(LINE);
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => (cells[i] ?? '').replace(/\|/g, '\\|').replace(/ *[\n\uE003]+ */g, '<br>')).join(' | ')} |`;
  const divider = `|${'---|'.repeat(width)}`;
  const [first, ...rest] = rows;
  // Without a header, a table starts with its divider (lib/table.ts).
  return before + (first.header ? [line(first.cells), divider, ...rest.map((r) => line(r.cells))] : [divider, ...rows.map((r) => line(r.cells))]).join(LINE);
}

/** Puts a mark around the words of each line, inside a list item's or heading's sign. */
function marked(text: string, mark: string): string {
  return text
    .split(/([\n\uE003]+)/)
    .map((line, i) => {
      if (i % 2 === 1 || line.startsWith('|') || line.includes(mark)) return line;
      const [, lead, words, tail] = /^([ \uE004]*(?:(?:-|•|\d+\.|#+) )?)([\s\S]*?)( *)$/.exec(line)!;
      if (!words) return line;
      // Italic inside bold ("***x***") isn't read back as both: bold is kept.
      const inner = mark === '**' ? words.replace(/\*/g, '') : words;
      return inner ? `${lead}${mark}${inner}${mark}${tail}` : line;
    })
    .join('');
}

const SUBSCRIPTS: Record<string, string> = Object.fromEntries([...'0123456789+-=()aehijklmnoprstuvx'].map((c, i) => [c, [...'₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ'][i]]));
const SUPERSCRIPTS: Record<string, string> = Object.fromEntries([...'0123456789+-=()abcdefghijklmnoprstuvwxyz'].map((c, i) => [c, [...'⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ'][i]]));

/** "2" under or above the line, as its own character ("H₂O"); words that have none stay as they are. */
function smallText(text: string, letters: Record<string, string>): string {
  const small = [...text.replace(/[−–]/g, '-')].map((c) => letters[c]);
  return small.every((c) => c !== undefined) ? small.join('') : text;
}

/** The text of a piece of code, with its line breaks. */
function plainText(nodes: HtmlNode[]): string {
  return nodes
    .map((node) => {
      if (typeof node === 'string') return decode(node);
      if (node.tag === 'br') return '\n';
      const inside = plainText(node.children);
      return node.tag === 'div' || node.tag === 'p' || node.tag === 'li' ? `${inside}\n` : inside;
    })
    .join('');
}

function attribute(attrs: string, name: string): string {
  const found = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  return found ? decode(found[1] ?? found[2] ?? found[3]) : '';
}

/** A picture's name as the file lists it: in the page it can be written "my%20cell.png". */
function fileName(src: string): string {
  try {
    return decodeURIComponent(src);
  } catch {
    return src;
  }
}

const ENTITIES: Record<string, string> = {
  ...{ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', shy: '', zwj: '', zwnj: '' },
  ...{ ndash: '–', mdash: '—', hellip: '…', bull: '•', middot: '·', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' },
  ...{ times: '×', divide: '÷', plusmn: '±', minus: '−', deg: '°', micro: 'µ', frac12: '½', frac14: '¼', frac34: '¾', sup2: '²', sup3: '³' },
  ...{ rarr: '→', larr: '←', uarr: '↑', darr: '↓', harr: '↔', rArr: '⇒', lArr: '⇐', hArr: '⇔', infin: '∞', ne: '≠', le: '≤', ge: '≥' },
  ...{ asymp: '≈', equiv: '≡', radic: '√', sum: '∑', prod: '∏', int: '∫', part: '∂', nabla: '∇', isin: '∈', cap: '∩', cup: '∪', sub: '⊂', sup: '⊃' },
  ...{ alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ' },
  ...{ phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', eta: 'η', kappa: 'κ', nu: 'ν', xi: 'ξ', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω', Phi: 'Φ', Pi: 'Π' },
  ...{ copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶', iexcl: '¡', iquest: '¿' },
  ...{ agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å', aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê' },
  ...{ euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ', ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö' },
  ...{ oslash: 'ø', ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', szlig: 'ß', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', Eacute: 'É', Ccedil: 'Ç', Ntilde: 'Ñ' },
};

/** "&amp;" and "&#233;" as the characters they stand for. */
function decode(text: string): string {
  if (!text.includes('&')) return text.replace(/\u00a0/g, ' ');
  return text
    .replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z][a-z\d]*));/gi, (whole, decimal?: string, hex?: string, name?: string) => {
      if (name) return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : whole;
      const code = decimal ? parseInt(decimal, 10) : parseInt(hex!, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/\u00a0/g, ' ');
}
