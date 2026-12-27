// Copied from mobile/src/lib/note-html.ts by scripts/copy-app-files.ts. Don't change it here: change
// the app's file, then run npm run share:copy.
// A note as an HTML page, with its tabs: for sharing it as a PDF (services/note-share.ts prints
// it) and for the page a shared link opens (the server renders that with a copy of this file, see
// backend/src/share/app/, so a shared note reads the same as its PDF).
//
// Safety: notes are often written by AI apps, so nothing in them becomes HTML as written. Text is
// escaped; formulas are built by KaTeX (math-html.ts); diagrams and handwriting are shown as
// images (an <img> never runs scripts), cleaned first. The page needs no scripts of its own: on
// the web, answers fold away in <details> and open with a tap.

import { mathToHtml } from './math-html.ts';
import {
  bodyWithoutTitle,
  imageRefs,
  parseInline,
  parseRichText,
  toPlainText,
  type Block,
  type EnvKind,
  type Span,
  type TableLook,
  type TableRow,
} from './rich-text.ts';
import { svgDataUri } from './svg.ts';

/** An image of the note: an attached picture, shown where the text names it or after the note. */
export type HtmlImage = {
  /** The attachment's id. ":::image" lines name it, or the stored file's id (`fileId`). */
  id: string;
  fileId?: string | null;
  /** What the <img> loads: a data: URL or a link; '' when it isn't available. */
  src: string;
  caption?: string | null;
  alt?: string | null;
  /** Where the image came from (an https link), credited under it. */
  sourceUrl?: string | null;
};

/**
 * The site a picture's source link names, to credit it ("Source: commons.wikimedia.org"), or
 * null when it isn't a web link. Read with a pattern: React Native's URL has no hostname.
 */
export function imageSourceSite(url: string | null | undefined): string | null {
  const host = /^https?:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i.exec(url?.trim() ?? '')?.[1];
  return host ? host.toLowerCase().replace(/^www\./, '') : null;
}

export type HtmlQuestion = { question: string; answer: string };

/** A Quiz tab's question (lib/quiz.ts QuizQuestion fits, and so does the server's). */
export type HtmlQuizQuestion =
  | { type: 'mcq'; question: string; options: string[]; answer: number; explanation?: string }
  | { type: 'true_false'; question: string; answer: boolean; explanation?: string }
  | { type: 'fill_blank'; question: string; answer: string; explanation?: string }
  | {
      type: 'short_answer' | 'long_answer' | 'conceptual';
      question: string;
      answer: string;
      keyPoints?: string[];
      explanation?: string;
    };

/** A tab of the note, its text already read: Key points and others as text, Q&A and Quiz as questions. */
export type HtmlTab =
  | { kind: 'text'; title: string; body: string }
  | { kind: 'qa'; title: string; questions: HtmlQuestion[] }
  | { kind: 'quiz'; title: string; questions: HtmlQuizQuestion[] };

export type HtmlNote = {
  title: string;
  style: 'plain' | 'cornell' | 'handwritten';
  /** Plain notes: the text (a first heading that repeats the title is left out). */
  body: string;
  rows: { cue: string; notes: string }[];
  summary: string;
  /** Handwritten notes: each page as an image (lib/ink.ts inkDataUri). */
  sheets?: string[];
  /** The AI app that wrote it, e.g. 'Claude'; null when the student did. */
  createdBy?: string | null;
  /** The folders it is in, outermost first. */
  path?: string[];
  tags?: string[];
  images: HtmlImage[];
  /** What was written by hand for a heading or question, each page an image. */
  handwriting?: { title: string; sheets: string[] }[];
  /** Attached files a page can't show (PDFs, recordings), by name. */
  files?: string[];
  tabs: HtmlTab[];
};

export type HtmlOptions = {
  /**
   * print: answers written out (each Q&A answer under its question, a quiz's answers after it)
   * and each tab starting a new page. web: answers folded until tapped.
   */
  mode: 'print' | 'web';
  /** Starts the ids of the note's parts, so several notes can share a page. */
  idPrefix?: string;
};

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

type Context = { mode: HtmlOptions['mode']; images: Map<string, HtmlImage> };

// --- Text --------------------------------------------------------------------------

function spansHtml(spans: Span[]): string {
  return spans
    .map((span) => {
      // $$…$$ inside a line is set large, but stays in the line (as the textbook reader does).
      let html =
        span.math !== undefined
          ? mathToHtml(span.display ? `\\displaystyle ${span.math}` : span.math, false)
          : span.code
            ? `<code>${escapeHtml(span.text)}</code>`
            : escapeHtml(span.text).replace(/\n/g, '<br>');
      if (span.highlight) html = `<mark>${html}</mark>`;
      if (span.strike) html = `<s>${html}</s>`;
      if (span.underline) html = `<u>${html}</u>`;
      if (span.italic) html = `<em>${html}</em>`;
      if (span.bold) html = `<strong>${html}</strong>`;
      return html;
    })
    .join('');
}

const plainSpans = (spans: Span[]) => spans.map((s) => s.text).join('');

const ENV_NAMES: Record<EnvKind, string> = {
  definition: 'Definition',
  theorem: 'Theorem',
  lemma: 'Lemma',
  proposition: 'Proposition',
  corollary: 'Corollary',
  remark: 'Remark',
  proof: 'Proof',
  example: 'Example',
  exercise: 'Exercise',
  hint: 'Hint',
  solution: 'Solution',
  answer: 'Answer',
  summary: 'Summary',
  references: 'References',
};

/** Blocks that hold an answer: folded until tapped on the web, written out in print. */
const FOLDED: EnvKind[] = ['hint', 'solution', 'answer'];

/** Row `r` of a table (the header is 0). A character of a width or height is half the text's size. */
function tableRowHtml(row: TableRow, cell: 'th' | 'td', look?: TableLook, r = 0): string {
  const height = look?.heights[r] ?? null;
  const cells = row.map((spans, c) => {
    const align = look?.aligns[r]?.[c] ?? 'left';
    const width = r === 0 ? (look?.widths[c] ?? null) : null;
    const rules = [
      ...(align === 'left' ? [] : [`text-align:${align}`]),
      // A cell's width in a table is only wished for: the words in it can't make it narrower or wider.
      ...(width === null ? [] : [`width:${width / 2}em;min-width:${width / 2}em;max-width:${width / 2}em;box-sizing:border-box`]),
    ];
    return `<${cell}${rules.length > 0 ? ` style="${rules.join(';')}"` : ''}>${spansHtml(spans)}</${cell}>`;
  });
  return `<tr${height === null ? '' : ` style="height:${height / 2}em"`}>${cells.join('')}</tr>`;
}

function figureHtml(src: string, alt: string, caption: string): string {
  return (
    `<figure class="sm-figure"><img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}">` +
    `${caption ? `<figcaption>${caption}</figcaption>` : ''}</figure>`
  );
}

/** A line's indent and place across the page (":::center"), as a style attribute ('' for neither). */
function placeStyle(block: Pick<Block, 'indent' | 'align'>): string {
  const rules = [
    ...(block.indent ? [`margin-left:${block.indent * 1.5}em`] : []),
    ...(block.align && block.align !== 'left' ? [`text-align:${block.align}`] : []),
  ];
  return rules.length > 0 ? ` style="${rules.join(';')}"` : '';
}

function blockHtml(block: Block, ctx: Context, boxKind?: string): string {
  const place = placeStyle(block);
  switch (block.type) {
    case 'h1':
      return `<h2${place}>${spansHtml(block.spans)}</h2>`;
    case 'h2':
      return `<h3${place}>${spansHtml(block.spans)}</h3>`;
    case 'h3':
      return `<h4${place}>${spansHtml(block.spans)}</h4>`;
    case 'h4':
      return `<h5${place}>${spansHtml(block.spans)}</h5>`;
    case 'paragraph':
      return `<p${place}>${spansHtml(block.spans)}</p>`;
    case 'blank':
      return '';
    case 'rule':
      return '<hr class="sm-rule">';
    case 'table': {
      const { header, look, rows = [] } = block;
      const sized = look?.widths.some((w) => w !== null);
      return (
        `<div class="sm-table"><table${sized ? ' style="width:auto"' : ''}>` +
        (header ? `<thead>${tableRowHtml(header, 'th', look)}</thead>` : '') +
        `<tbody>${rows.map((row, r) => tableRowHtml(row, 'td', look, header ? r + 1 : r)).join('')}</tbody></table></div>`
      );
    }
    case 'box': {
      const title = block.spans.length ? `<p class="sm-box-title">${spansHtml(block.spans)}</p>` : '';
      return `<aside class="sm-box sm-box-${block.box}">${title}${blocksHtml(block.children ?? [], ctx, block.box)}</aside>`;
    }
    case 'diagram': {
      const src = svgDataUri(block.svg ?? '');
      const caption = plainSpans(block.spans);
      if (!src) return '<p class="sm-missing">(A diagram too big to show here.)</p>';
      return figureHtml(src, caption ? `Diagram: ${caption}` : 'Diagram', spansHtml(block.spans));
    }
    case 'image': {
      const image = block.imageRef ? ctx.images.get(block.imageRef) : undefined;
      return image ? imageHtml(image) : '';
    }
    case 'math':
      return `<div class="sm-math">${mathToHtml(block.math ?? '', true)}</div>`;
    case 'code':
      return `<pre class="sm-code"><code>${escapeHtml(block.code ?? '')}</code></pre>`;
    case 'env': {
      const kind = block.env ?? 'remark';
      const title = block.spans.length ? ` <span class="sm-env-title">${spansHtml(block.spans)}</span>` : '';
      const level = block.difficulty ? ` <span class="sm-level sm-level-${block.difficulty}">${block.difficulty}</span>` : '';
      const inside = blocksHtml(block.children ?? [], ctx);
      if (ctx.mode === 'web' && FOLDED.includes(kind)) {
        return `<details class="sm-env sm-env-${kind}"><summary>${ENV_NAMES[kind]}${title}</summary>${inside}</details>`;
      }
      return `<div class="sm-env sm-env-${kind}"><p class="sm-env-head"><b>${ENV_NAMES[kind]}</b>${title}${level}</p>${inside}</div>`;
    }
    case 'bullet':
    case 'number':
      // Lists are gathered by blocksHtml; one on its own still shows.
      return blocksHtml([block], ctx, boxKind);
  }
}

/** Which list a line belongs to: bullets, numbers, or capital or small letters ('' for none). */
function listKind(block: Block): '' | 'bullet' | 'number' | 'A' | 'a' {
  if (block.type === 'bullet') return 'bullet';
  if (block.type !== 'number') return '';
  if (!block.letter) return 'number';
  return block.letter === block.letter.toUpperCase() ? 'A' : 'a';
}

/** Blocks as HTML, with runs of bullets or numbered lines as lists. In a ✓/✗ box, bullets get the box's mark. */
function blocksHtml(blocks: Block[], ctx: Context, boxKind?: string): string {
  let out = '';
  for (let i = 0; i < blocks.length; ) {
    const kind = listKind(blocks[i]);
    if (kind === '') {
      out += blockHtml(blocks[i], ctx, boxKind);
      i++;
      continue;
    }
    const items: Block[] = [];
    while (i < blocks.length && listKind(blocks[i]) === kind) items.push(blocks[i++]);
    if (kind === 'bullet') {
      const marks = boxKind === 'good' ? ' class="sm-ticks"' : boxKind === 'bad' ? ' class="sm-crosses"' : '';
      // A checklist item ("- [ ] …") shows its box, ticked or not.
      const li = (item: Block) =>
        item.check
          ? `<li class="sm-check${item.check.done ? ' sm-check-done' : ''}"${placeStyle(item)}>${spansHtml(item.spans)}</li>`
          : `<li${placeStyle(item)}>${spansHtml(item.spans)}</li>`;
      out += `<ul${marks}>${items.map(li).join('')}</ul>`;
    } else {
      // Numbered (or lettered) as written ("1.", "2.", "5."), not counted again.
      const type = kind === 'number' ? '' : ` type="${kind}"`;
      out += `<ol${type}>${items.map((item) => `<li value="${item.number ?? 1}"${placeStyle(item)}>${spansHtml(item.spans)}</li>`).join('')}</ol>`;
    }
  }
  return out;
}

const textHtml = (text: string, ctx: Context) => blocksHtml(parseRichText(text), ctx);

function imageHtml(image: HtmlImage): string {
  if (!image.src) return '';
  const caption = image.caption?.trim() ?? '';
  const site = imageSourceSite(image.sourceUrl);
  const source = site
    ? `<span class="sm-source">Source: <a href="${escapeHtml(image.sourceUrl!.trim())}" rel="noopener noreferrer nofollow">` +
      `${escapeHtml(site)}</a></span>`
    : '';
  const text = [escapeHtml(caption), source].filter(Boolean).join('<br>');
  return figureHtml(image.src, image.alt?.trim() || caption || 'Image', text);
}

// --- Tabs --------------------------------------------------------------------------

/** "7. " in front of a question: the list numbers the questions itself (as lib/note-tabs.ts does). */
const QUESTION_NUMBER = /^\s*(?:\*\*)?(?:Q\s*)?\d+[.)](?:\*\*)?\s+/i;

/** An answer: folded under "Show answer" on the web, written out in print. */
function answerHtml(inside: string, ctx: Context): string {
  if (!inside) return '';
  return ctx.mode === 'web'
    ? `<details class="sm-answer"><summary>Show answer</summary><div>${inside}</div></details>`
    : `<div class="sm-answer"><p class="sm-answer-label">Answer</p>${inside}</div>`;
}

function questionsHtml(questions: HtmlQuestion[], ctx: Context): string {
  if (questions.length === 0) return '<p class="sm-empty">No questions yet.</p>';
  const items = questions.map((qa) => {
    const question = textHtml(qa.question.replace(QUESTION_NUMBER, ''), ctx);
    return `<li><div class="sm-q">${question}</div>${answerHtml(qa.answer.trim() ? textHtml(qa.answer, ctx) : '', ctx)}</li>`;
  });
  return `<ol class="sm-qa">${items.join('')}</ol>`;
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
/** Where the missing words go in a fill-in-the-blank sentence (lib/tab-quiz.ts BLANK). */
const BLANKS = /_{3,}/g;
const BLANK_MARK = '\u0005';

/** The right answer to a quiz question, with what explains it. */
function quizAnswerHtml(q: HtmlQuizQuestion, ctx: Context): string {
  const inline = (text: string) => spansHtml(parseInline(text));
  let answer: string;
  if (q.type === 'mcq') answer = `${LETTERS[q.answer] ?? ''}) ${inline(q.options[q.answer] ?? '')}`;
  else if (q.type === 'true_false') answer = q.answer ? 'True' : 'False';
  else if (q.type === 'fill_blank') answer = inline(q.answer);
  else answer = textHtml(q.answer, ctx);
  const main = q.type === 'short_answer' || q.type === 'long_answer' || q.type === 'conceptual' ? answer : `<p><strong>${answer}</strong></p>`;
  const points =
    'keyPoints' in q && q.keyPoints && q.keyPoints.length > 0
      ? `<ul>${q.keyPoints.map((point) => `<li>${inline(point)}</li>`).join('')}</ul>`
      : '';
  const why = q.explanation?.trim() ? `<div class="sm-explain">${textHtml(q.explanation, ctx)}</div>` : '';
  return main + points + why;
}

function quizHtml(questions: HtmlQuizQuestion[], ctx: Context): string {
  if (questions.length === 0) return '<p class="sm-empty">No questions yet.</p>';
  const items = questions.map((q) => {
    const sentence = q.type === 'fill_blank' ? q.question.replace(BLANKS, BLANK_MARK) : q.question;
    const question = textHtml(sentence, ctx).split(BLANK_MARK).join('<span class="sm-blank" aria-label="blank"></span>');
    const options =
      q.type === 'mcq'
        ? `<ol class="sm-options" type="a">${q.options.map((o) => `<li>${spansHtml(parseInline(o))}</li>`).join('')}</ol>`
        : '';
    const written = q.type === 'short_answer' || q.type === 'long_answer' || q.type === 'conceptual';
    const prompt =
      q.type === 'true_false'
        ? '<p class="sm-prompt">True or false?</p>'
        : written && ctx.mode === 'print'
          ? '<div class="sm-lines"></div>'
          : '';
    const answer = ctx.mode === 'web' ? answerHtml(quizAnswerHtml(q, ctx), ctx) : '';
    return `<li><div class="sm-q">${question}</div>${options}${prompt}${answer}</li>`;
  });
  // In print the answers come after the questions, so the page can be used as a test.
  const answers =
    ctx.mode === 'print'
      ? `<div class="sm-answers"><h3>Answers</h3><ol>${questions.map((q) => `<li>${quizAnswerHtml(q, ctx)}</li>`).join('')}</ol></div>`
      : '';
  return `<ol class="sm-quiz">${items.join('')}</ol>${answers}`;
}

function tabHtml(tab: HtmlTab, ctx: Context): string {
  if (tab.kind === 'qa') return questionsHtml(tab.questions, ctx);
  if (tab.kind === 'quiz') return quizHtml(tab.questions, ctx);
  return tab.body.trim() ? textHtml(tab.body, ctx) : '<p class="sm-empty">Nothing here yet.</p>';
}

// --- The note ----------------------------------------------------------------------

/** The image ids the note's text shows in place; the others are shown after it. */
function placedImages(note: HtmlNote): Set<string> {
  const texts = note.style === 'cornell' ? [...note.rows.map((r) => r.notes), note.summary] : [note.body];
  return new Set(texts.flatMap(imageRefs));
}

function noteBodyHtml(note: HtmlNote, ctx: Context): string {
  if (note.style === 'handwritten') {
    const sheets = (note.sheets ?? []).filter(Boolean);
    if (sheets.length === 0) return '<p class="sm-empty">This note is empty.</p>';
    return sheets
      .map((src, i) => `<img class="sm-sheet" src="${escapeHtml(src)}" alt="Page ${i + 1} of the handwritten note">`)
      .join('');
  }
  if (note.style === 'cornell') {
    const rows = note.rows.filter((r) => r.cue.trim() || r.notes.trim());
    if (rows.length === 0 && !note.summary.trim()) return '<p class="sm-empty">This note is empty.</p>';
    const table = rows.length
      ? `<div class="sm-table"><table class="sm-cornell"><thead><tr><th scope="col">Cues</th><th scope="col">Notes</th></tr></thead><tbody>` +
        rows
          .map((r) => `<tr><th scope="row" class="sm-cue">${textHtml(r.cue, ctx)}</th><td>${textHtml(r.notes, ctx)}</td></tr>`)
          .join('') +
        `</tbody></table></div>`
      : '';
    const summary = note.summary.trim() ? `<section class="sm-summary"><h3>Summary</h3>${textHtml(note.summary, ctx)}</section>` : '';
    return table + summary;
  }
  const body = bodyWithoutTitle(note.body, note.title);
  return body.trim() ? textHtml(body, ctx) : '<p class="sm-empty">This note is empty.</p>';
}

/** One note as an <article>: its title, its text, then each tab as a part of its own. */
export function noteArticleHtml(note: HtmlNote, options: HtmlOptions): string {
  const images = new Map<string, HtmlImage>();
  for (const image of note.images) {
    images.set(image.id, image);
    if (image.fileId) images.set(image.fileId, image);
  }
  const ctx: Context = { mode: options.mode, images };
  const id = (part: string) => `${options.idPrefix ?? 'sm'}-${part}`;

  const chips = [
    note.style === 'cornell' ? '<span class="sm-chip">Cornell notes</span>' : '',
    note.style === 'handwritten' ? '<span class="sm-chip">Handwritten</span>' : '',
    note.createdBy ? `<span class="sm-chip sm-ai">Written by ${escapeHtml(note.createdBy)}</span>` : '',
    ...(note.tags ?? []).map((tag) => `<span class="sm-chip sm-tag">${escapeHtml(tag)}</span>`),
  ].join('');
  const header =
    `<header class="sm-head">` +
    (note.path?.length ? `<p class="sm-path">${note.path.map(escapeHtml).join(' › ')}</p>` : '') +
    `<h1 class="sm-title">${escapeHtml(note.title || 'Untitled note')}</h1>` +
    (chips ? `<p class="sm-meta">${chips}</p>` : '') +
    `</header>`;

  const tabTitle = (tab: HtmlTab, i: number) => tab.title.trim() || `Tab ${i + 1}`;
  const contents =
    note.tabs.length > 0
      ? `<nav class="sm-contents" aria-label="Contents"><a href="#${id('note')}">Note</a>` +
        note.tabs.map((tab, i) => `<a href="#${id(`tab-${i + 1}`)}">${escapeHtml(tabTitle(tab, i))}</a>`).join('') +
        `</nav>`
      : '';

  const placed = placedImages(note);
  const others = note.style === 'handwritten' ? [] : note.images.filter((i) => i.src && !placed.has(i.id) && !(i.fileId && placed.has(i.fileId)));
  const extraImages = others.length
    ? `<section class="sm-images"><h3>${others.length === 1 ? 'Image' : 'Images'}</h3>${others.map(imageHtml).join('')}</section>`
    : '';
  const writing = (note.handwriting ?? []).filter((w) => w.sheets.length > 0);
  const handwriting = writing.length
    ? `<section class="sm-handwriting"><h3>Written by hand</h3>` +
      writing
        .map(
          (w) =>
            `<h4>${escapeHtml(w.title)}</h4>` +
            w.sheets.map((src) => `<img class="sm-sheet" src="${escapeHtml(src)}" alt="${escapeHtml(`Handwriting for ${w.title}`)}">`).join(''),
        )
        .join('') +
      `</section>`
    : '';
  const files = note.files?.length ? `<p class="sm-files">Attached: ${note.files.map(escapeHtml).join(', ')}</p>` : '';

  const tabs = note.tabs
    .map(
      (tab, i) =>
        `<section class="sm-part sm-tab" id="${id(`tab-${i + 1}`)}"><h2 class="sm-tab-title">${escapeHtml(tabTitle(tab, i))}</h2>${tabHtml(tab, ctx)}</section>`,
    )
    .join('');

  return (
    `<article class="sm-note sm-${options.mode}">${header}${contents}` +
    `<section class="sm-part" id="${id('note')}">${noteBodyHtml(note, ctx)}${extraImages}${handwriting}${files}</section>` +
    `${tabs}</article>`
  );
}

/** A whole page: one note, or several one after another (each on a new page in print). */
export function notesDocumentHtml(notes: HtmlNote[], options: HtmlOptions & { title: string }): string {
  const articles = notes.map((note, i) => noteArticleHtml(note, { ...options, idPrefix: `n${i + 1}` })).join('');
  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escapeHtml(options.title)}</title><style>${NOTE_CSS}</style></head>` +
    `<body class="sm-page">${articles}<p class="sm-made">Made with StudyMeAI</p></body></html>`
  );
}

// --- As text -----------------------------------------------------------------------

const plainText = (text: string) =>
  toPlainText(text)
    .replace(/\n{3,}/g, '\n\n')
    .trim();

function quizAnswerText(q: HtmlQuizQuestion): string {
  if (q.type === 'mcq') return `${LETTERS[q.answer] ?? ''}) ${plainText(q.options[q.answer] ?? '')}`;
  if (q.type === 'true_false') return q.answer ? 'True' : 'False';
  return plainText(q.answer);
}

function tabText(tab: HtmlTab): string {
  if (tab.kind === 'text') return plainText(tab.body);
  if (tab.kind === 'qa') {
    return tab.questions
      .map((qa, i) => {
        const answer = plainText(qa.answer);
        return `${i + 1}. ${plainText(qa.question.replace(QUESTION_NUMBER, ''))}${answer ? `\nAnswer: ${answer}` : ''}`;
      })
      .join('\n\n');
  }
  if (tab.questions.length === 0) return '';
  const questions = tab.questions.map((q, i) => {
    const options = q.type === 'mcq' ? q.options.map((o, j) => `\n   ${LETTERS[j]}) ${plainText(o)}`).join('') : '';
    const prompt = q.type === 'true_false' ? ' (True or false?)' : '';
    return `${i + 1}. ${plainText(q.question)}${prompt}${options}`;
  });
  const answers = tab.questions.map((q, i) => `${i + 1}. ${quizAnswerText(q)}`).join('\n');
  return `${questions.join('\n\n')}\n\nAnswers:\n${answers}`;
}

/** A note and its tabs as plain text, for sending in a message. */
export function noteToText(note: HtmlNote): string {
  const parts: string[] = [note.title.trim() || 'Untitled note'];
  if (note.style === 'handwritten') {
    parts.push('(A handwritten note: open it in StudyMeAI to see it.)');
  } else if (note.style === 'cornell') {
    for (const row of note.rows) {
      const cue = plainText(row.cue);
      const notes = plainText(row.notes);
      if (cue || notes) parts.push(cue && notes ? `${cue}\n${notes}` : cue || notes);
    }
    if (note.summary.trim()) parts.push(`Summary\n${plainText(note.summary)}`);
  } else {
    const body = plainText(bodyWithoutTitle(note.body, note.title));
    if (body) parts.push(body);
  }
  for (const tab of note.tabs) {
    const text = tabText(tab);
    if (text) parts.push(`— ${tab.title.trim() || 'Tab'} —\n${text}`);
  }
  parts.push('Shared from StudyMeAI');
  return parts.join('\n\n');
}

/** How a note looks on paper and on the shared page. Every rule is scoped to the note. */
export const NOTE_CSS = `
@page { size: A4; margin: 16mm 15mm 18mm; }
.sm-page { margin: 0; background: #fff; }
.sm-note { --ink: #1f2933; --muted: #5c6773; --line: #e1e5eb; --soft: #f4f6f9; --primary: #2f6bd8;
  box-sizing: border-box; max-width: 760px; margin: 0 auto; padding: 24px 20px 32px; color: var(--ink);
  font: 17px/1.6 Georgia, 'Iowan Old Style', 'Noto Serif', 'Times New Roman', serif; overflow-wrap: break-word;
  -webkit-text-size-adjust: 100%; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.sm-note *, .sm-note *::before, .sm-note *::after { box-sizing: border-box; }
.sm-note h1, .sm-note h2, .sm-note h3, .sm-note h4, .sm-note h5, .sm-note summary, .sm-note th, .sm-chip,
.sm-contents, .sm-box-title, .sm-env-head, .sm-answer-label, .sm-note figcaption, .sm-path, .sm-made {
  font-family: system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', 'Helvetica Neue', Arial, sans-serif; }
.sm-path { margin: 0 0 4px; color: var(--muted); font-size: 13px; font-weight: 600; }
.sm-title { margin: 0 0 10px; font-size: 32px; line-height: 1.2; font-weight: 800; letter-spacing: -0.01em; }
.sm-meta { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 14px; }
.sm-chip { display: inline-block; padding: 2px 10px; border-radius: 999px; background: #e8f0fd; color: var(--primary);
  font-size: 12px; font-weight: 700; line-height: 1.6; }
.sm-chip.sm-ai { background: #f1edfc; color: #6d4bd1; }
.sm-chip.sm-tag { background: var(--soft); color: var(--muted); }
.sm-contents { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 20px; }
.sm-contents a { padding: 5px 12px; border: 1px solid var(--line); border-radius: 999px; color: var(--primary);
  font-size: 13px; font-weight: 700; text-decoration: none; }
.sm-note h2 { margin: 28px 0 10px; font-size: 23px; line-height: 1.3; }
.sm-note h3 { margin: 22px 0 8px; font-size: 19px; line-height: 1.3; }
.sm-note h4 { margin: 18px 0 6px; font-size: 17px; }
.sm-note h5 { margin: 16px 0 6px; font-size: 14px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
.sm-note .sm-tab-title { margin: 12px 0 14px; padding-bottom: 6px; border-bottom: 2px solid var(--primary); font-size: 25px; }
.sm-part + .sm-part { margin-top: 28px; }
.sm-note p { margin: 0 0 8px; }
.sm-note ul, .sm-note ol { margin: 0 0 10px; padding-left: 26px; }
.sm-note li { margin: 3px 0; }
.sm-note li > p:last-child { margin-bottom: 0; }
.sm-note mark { padding: 0 2px; border-radius: 3px; background: #fef08a; color: inherit; }
.sm-note code { padding: 1px 4px; border-radius: 4px; background: var(--soft);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Roboto Mono', monospace; font-size: 0.86em; }
.sm-code { margin: 8px 0 14px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 10px; background: #f7f8fa;
  white-space: pre-wrap; word-break: break-word; font-size: 14px; line-height: 1.45; }
.sm-code code { padding: 0; background: none; font-size: inherit; }
.sm-table { margin: 6px 0 14px; overflow-x: auto; }
.sm-note table { width: 100%; border-collapse: collapse; font-size: 15px; }
.sm-note th, .sm-note td { padding: 7px 10px; border: 1px solid var(--line); text-align: left; vertical-align: top; }
.sm-note thead th { background: var(--soft); font-weight: 700; }
.sm-note td > :last-child, .sm-note th > :last-child { margin-bottom: 0; }
.sm-box { margin: 10px 0 14px; padding: 12px 16px; border: 1px solid; border-radius: 14px; }
.sm-box-good { border-color: #bbf7d0; background: #f0fdf4; }
.sm-box-bad { border-color: #fecaca; background: #fef2f2; }
.sm-box-note { border-color: #ddd6fe; background: #f5f3ff; }
.sm-box-title { margin: 0 0 6px; font-weight: 800; }
.sm-box-good .sm-box-title { color: #15803d; }
.sm-box-bad .sm-box-title { color: #b91c1c; }
.sm-box-note .sm-box-title { color: #6d28d9; }
.sm-box > :last-child { margin-bottom: 0; }
.sm-ticks, .sm-crosses { padding-left: 2px; list-style: none; }
.sm-ticks li, .sm-crosses li { position: relative; padding-left: 24px; }
.sm-ticks li::before, .sm-crosses li::before { position: absolute; left: 0; font-weight: 800; }
.sm-ticks li::before { content: '✓'; color: #16a34a; }
.sm-crosses li::before { content: '✗'; color: #dc2626; }
li.sm-check { list-style: none; position: relative; }
li.sm-check::before { content: '☐'; position: absolute; left: -1.35em; color: var(--muted); font-weight: 400; }
li.sm-check-done::before { content: '☑'; color: #2f6bd8; }
li.sm-check-done { color: var(--muted); text-decoration: line-through; }
hr.sm-rule { border: none; border-top: 1px solid var(--line); margin: 18px 0; }
.sm-figure { margin: 12px 0 16px; text-align: center; }
.sm-figure img { max-width: 100%; height: auto; border-radius: 10px; }
.sm-figure img[src^="data:image/svg"] { width: 100%; max-width: 560px; }
.sm-note figcaption { margin-top: 6px; color: var(--muted); font-size: 13px; }
.sm-source { font-size: 12px; }
.sm-source a { color: inherit; }
.sm-math { margin: 8px 0 12px; overflow-x: auto; overflow-y: hidden; }
.sm-note math { font-size: 1.06em; }
.sm-note menclose[notation~="box"] { padding: 2px 4px; border: 1.5px solid currentColor; }
.sm-note .math-error { color: #b91c1c; }
.sm-env { margin: 10px 0 14px; padding: 10px 14px; border-left: 4px solid var(--primary); border-radius: 0 12px 12px 0; background: #f4f7ff; }
.sm-env > :last-child { margin-bottom: 0; }
.sm-env-head { margin: 0 0 6px; }
.sm-env-theorem, .sm-env-lemma, .sm-env-proposition, .sm-env-corollary { border-color: #7c5cd6; background: #f6f3ff; }
.sm-env-remark, .sm-env-references, .sm-env-proof { border-color: #94a3b8; background: #f8fafc; }
.sm-env-example { border-color: #0d9488; background: #f0fdfa; }
.sm-env-exercise { border-color: #d97706; background: #fffbeb; }
.sm-env-hint, .sm-env-solution, .sm-env-answer { border-color: #16a34a; background: #f0fdf4; }
.sm-level { margin-left: 6px; padding: 1px 8px; border-radius: 999px; background: #fde68a; color: #92400e;
  font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.04em; }
.sm-note summary { color: var(--primary); font-weight: 700; cursor: pointer; }
.sm-qa, .sm-quiz { padding-left: 30px; }
.sm-qa > li, .sm-quiz > li { margin: 0 0 16px; padding-left: 4px; }
.sm-qa > li::marker, .sm-quiz > li::marker { color: var(--primary); font-weight: 800; }
.sm-q > :last-child { margin-bottom: 4px; }
.sm-answer { margin: 4px 0 0; padding: 8px 12px; border-radius: 10px; background: #f0fdf4; }
details.sm-answer:not([open]) { padding: 2px 0; background: none; }
.sm-answer-label { margin: 0 0 2px; color: #15803d; font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.04em; }
.sm-answer > :last-child, .sm-answer > div > :last-child { margin-bottom: 0; }
.sm-options { margin: 4px 0 6px; list-style-type: lower-alpha; }
.sm-prompt { color: var(--muted); font-style: italic; }
.sm-blank { display: inline-block; min-width: 80px; margin: 0 3px; border-bottom: 1.5px solid var(--ink); vertical-align: -2px; }
.sm-lines { height: 66px; margin: 4px 0 8px; background: repeating-linear-gradient(transparent 0 32px, var(--line) 32px 33px); }
.sm-answers { margin-top: 18px; padding-top: 10px; border-top: 1px dashed var(--line); }
.sm-answers li > p:first-child { margin-bottom: 2px; }
.sm-explain { color: var(--muted); font-size: 15px; }
.sm-note .sm-cornell th.sm-cue { width: 32%; background: #fafbfc; font-weight: 600; }
.sm-summary { margin-top: 16px; padding-top: 8px; border-top: 2px solid var(--ink); }
.sm-summary h3 { margin-top: 0; }
.sm-sheet { display: block; width: 100%; height: auto; margin: 0 0 12px; border: 1px solid var(--line); border-radius: 6px; }
.sm-empty, .sm-missing { color: var(--muted); font-style: italic; }
.sm-files { color: var(--muted); font-size: 14px; }
.sm-made { margin: 0; padding: 8px 0 24px; color: #9aa5b1; font-size: 12px; text-align: center; }
.sm-print { max-width: none; padding: 0; font-size: 16px; }
.sm-print .sm-tab, .sm-print + .sm-print { break-before: page; }
.sm-print h2, .sm-print h3, .sm-print h4, .sm-print h5 { break-after: avoid; }
.sm-print figure, .sm-print tr, .sm-print .sm-box, .sm-print .sm-env, .sm-print .sm-math, .sm-print .sm-qa > li,
.sm-print .sm-quiz > li, .sm-print .sm-answers li, .sm-print .sm-sheet { break-inside: avoid; }
.sm-print .sm-contents a { padding: 0 10px 0 0; border: 0; }
`;
