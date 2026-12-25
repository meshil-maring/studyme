// The note's text as it is being written, cut into styled pieces, so the editor can show it
// formatted while it is typed: a heading big, **bold** bold, ==highlight== highlighted, and the
// marks themselves ("**", "# ", ":::") faint. Nothing is added or left out: the pieces of a line
// put together are the line, so the cursor stays where it was typed.

/** How a piece of a line looks. */
export type LivePiece = {
  text: string;
  /** Formatting marks ("**", "# ", "[[") and lines of block syntax (":::note", "---"): shown faint. */
  syntax?: boolean;
  /** A list's bullet, number, letter or checkbox. */
  marker?: boolean;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  highlight?: boolean;
  code?: boolean;
  /** The words of a link to another note. */
  link?: boolean;
  /** A ticked checklist item's words. */
  done?: boolean;
};

export type LiveLineKind = 'h1' | 'h2' | 'h3' | 'h4' | 'text' | 'syntax' | 'code';

export type LiveLine = { kind: LiveLineKind; pieces: LivePiece[] };

type Style = Omit<LivePiece, 'text' | 'syntax' | 'marker'>;

// As rich-text.ts INLINE: `code`, a mark, a note link, **bold**, __underline__, ==highlight==,
// ~~strike~~, *italic*.
const INLINE = /`([^`\n]+)`|\{#[^{}|\n]{0,80}\}|\[\[([^[\]\n]{1,300})\]\]|\*\*(.+?)\*\*|__(.+?)__|==(.+?)==|~~(.+?)~~|\*([^*\s][^*]*?)\*/;

/** The styled pieces of some words, with their marks as faint pieces of their own. */
export function liveInline(text: string, style: Style = {}): LivePiece[] {
  const pieces: LivePiece[] = [];
  const plain = (part: string) => {
    if (part) pieces.push({ ...style, text: part });
  };
  const wrapped = (open: string, inner: string, close: string, add: Style) => {
    pieces.push({ ...style, text: open, syntax: true });
    pieces.push(...liveInline(inner, { ...style, ...add }));
    pieces.push({ ...style, text: close, syntax: true });
  };
  let rest = text;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) {
      plain(rest);
      break;
    }
    plain(rest.slice(0, m.index));
    const [whole, code, link, bold, underline, highlight, strike, italic] = m;
    if (code !== undefined) {
      pieces.push({ ...style, text: '`', syntax: true }, { ...style, text: code, code: true }, { ...style, text: '`', syntax: true });
    } else if (link !== undefined) {
      pieces.push({ ...style, text: '[[', syntax: true }, { ...style, text: link, link: true }, { ...style, text: ']]', syntax: true });
    } else if (bold !== undefined) wrapped('**', bold, '**', { bold: true });
    else if (underline !== undefined) wrapped('__', underline, '__', { underline: true });
    else if (highlight !== undefined) wrapped('==', highlight, '==', { highlight: true });
    else if (strike !== undefined) wrapped('~~', strike, '~~', { strike: true });
    else if (italic !== undefined) wrapped('*', italic, '*', { italic: true });
    // A mark ("{#Causes}"): a place to come back to, not words of the note.
    else pieces.push({ ...style, text: whole, syntax: true });
    rest = rest.slice(m.index + whole.length);
  }
  return pieces;
}

const HEADING = /^(#{1,4}) /;
const CHECK = /^([-•] \[([ xX])\] )/;
const MARKER = /^([-•] |\d+\. |[A-Za-z]\. )/;
const RULE = /^([-*_])(?: *\1){2,}\s*$/;

/**
 * One line of the text. `inCode` says whether it is inside a ``` fence (opened on an earlier line);
 * code is shown as written, without its marks read.
 */
export function liveLine(line: string, inCode = false): LiveLine {
  const trimmed = line.trim();
  if (trimmed.startsWith('```')) return { kind: 'syntax', pieces: [{ text: line, syntax: true }] };
  if (inCode) return { kind: 'code', pieces: line ? [{ text: line, code: true }] : [] };
  if (line === '') return { kind: 'text', pieces: [] };
  // Block syntax on a line of its own: ":::note Key points", ":::", "---".
  if (trimmed.startsWith(':::') || RULE.test(trimmed)) return { kind: 'syntax', pieces: [{ text: line, syntax: true }] };

  const lead = /^[ \t]*/.exec(line)![0];
  const bare = line.slice(lead.length);
  const front: LivePiece[] = lead ? [{ text: lead }] : [];

  const heading = HEADING.exec(bare);
  if (heading) {
    const kind = `h${heading[1].length}` as LiveLineKind;
    return { kind, pieces: [...front, { text: heading[0], syntax: true }, ...liveInline(bare.slice(heading[0].length), { bold: true })] };
  }
  const check = CHECK.exec(bare);
  if (check) {
    const done = check[2] !== ' ';
    return { kind: 'text', pieces: [...front, { text: check[1], marker: true }, ...liveInline(bare.slice(check[1].length), done ? { done: true } : {})] };
  }
  const marker = MARKER.exec(bare);
  if (marker) return { kind: 'text', pieces: [...front, { text: marker[1], marker: true }, ...liveInline(bare.slice(marker[1].length))] };
  return { kind: 'text', pieces: [...front, ...liveInline(bare)] };
}

/** Every line of the text, styled; ``` fences make the lines between them code. */
export function liveLines(text: string): LiveLine[] {
  let inCode = false;
  return text.split('\n').map((line) => {
    const styled = liveLine(line, inCode);
    if (line.trim().startsWith('```')) inCode = !inCode;
    return styled;
  });
}

/** Which lines of the text are inside a ``` fence (the fence lines themselves are not). */
export function codeLines(lines: readonly string[]): boolean[] {
  let inCode = false;
  return lines.map((line) => {
    const fence = line.trim().startsWith('```');
    const inside = inCode && !fence;
    if (fence) inCode = !inCode;
    return inside;
  });
}
