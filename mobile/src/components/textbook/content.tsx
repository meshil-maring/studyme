// The parts of a chapter's text: paragraphs, headings, lists, tables, code and figures.
// Textbook blocks (definitions, examples…) are in academic.tsx.
import { createContext, Fragment, memo, useContext, type ReactNode } from 'react';

import { EnvBlock } from '@/components/textbook/academic';
import { MathBlock } from '@/components/textbook/math';
import { PageInk, PageMarker, PagesContext } from '@/components/textbook/pages';
import { Spans } from '@/components/textbook/spans';
import type { TextbookImage } from '@/components/textbook/types';
import { blockText, sliceSpans, type PlacedAnchor } from '@/lib/ink-anchors';
import type { Span, TableLook, TableRow } from '@/lib/rich-text';
import { imageSourceSite } from '@/lib/note-html';
import { svgDataUri } from '@/lib/svg';
import type { TextbookNode } from '@/lib/textbook';

/** What the text needs from the reader around it. */
export type ContentContextValue = {
  images: Record<string, TextbookImage>;
  /** An attached image was tapped (shown full screen by the app). */
  onOpenImage: (ref: string) => void;
  /** A web link was tapped (opened by the app). */
  onOpenLink: (url: string) => void;
  /** A diagram was tapped (shown full screen inside the reader). */
  onZoom: (src: string, alt: string) => void;
  /** A checklist item's box was tapped: item `index` of the chapter's text (ticked by the app). Null: boxes only show. */
  onToggleCheck?: ((index: number) => void) | null;
};

export const ContentContext = createContext<ContentContextValue>({
  images: {},
  onOpenImage: () => {},
  onOpenLink: () => {},
  onZoom: () => {},
});

/** Academic blocks draw their content with this (passed in, so the two files don't import each other). */
const renderNodes = (nodes: TextbookNode[]) => <Nodes nodes={nodes} />;

const plain = (spans: Span[]) => spans.map((s) => s.text).join('').trim();

/** A run of the chapter's parts. */
export function Nodes({ nodes, lead = false }: { nodes: TextbookNode[]; lead?: boolean }) {
  // The first paragraph of the chapter, before any section, reads as its introduction.
  const leadIndex = lead ? nodes.findIndex((n) => n.kind === 'paragraph') : -1;
  const firstHeading = nodes.findIndex((n) => n.kind === 'heading');
  // A heading's handwriting goes at the end of its section: before the next heading.
  let section: HeadingNode | null = null;
  return nodes.map((node, i) => {
    if (node.kind === 'heading') section = node;
    const ends = section && (i === nodes.length - 1 || nodes[i + 1].kind === 'heading') ? section : null;
    return (
      <Fragment key={i}>
        <Node node={node} lead={i === leadIndex && (firstHeading === -1 || i < firstHeading)} />
        {ends ? <PageInk page={ends.page} title={headingTitle(ends)} /> : null}
      </Fragment>
    );
  });
}

type HeadingNode = Extract<TextbookNode, { kind: 'heading' }>;
const headingTitle = (node: HeadingNode) => `${node.number ? `${node.number} ` : ''}${node.text}`;

export const Node = memo(function Node({ node, lead = false }: { node: TextbookNode; lead?: boolean }) {
  switch (node.kind) {
    case 'heading':
      return <SectionHeading node={node} />;
    case 'paragraph': {
      const place = placeClass(node.indent, node.align);
      return node.page ? (
        <Question page={node.page} spans={node.spans} Tag="p" />
      ) : (
        <TextBlock spans={node.spans} Tag="p" className={[lead ? 'tb-lead' : '', place].filter(Boolean).join(' ') || undefined} />
      );
    }
    case 'rule':
      return <hr className="tb-rule" />;
    case 'list': {
      // Numbers are text, not list markers, so they can be selected and copied with the item.
      const items = node.items.map((item, i) => {
        const check = node.checks?.[i];
        const indent = placeClass(node.indents?.[i]);
        if (check) return <CheckItem key={i} spans={item} done={check.done} index={check.index} />;
        const n = node.start + i;
        const number = node.ordered ? <ListNumber label={node.letters ? listLetter(node.letters, n) : String(n)} /> : null;
        return node.pages?.[i] ? (
          <Question key={i} page={node.pages[i]} spans={item} Tag="li" number={number} />
        ) : (
          <TextBlock key={i} spans={item} Tag="li" before={number} className={indent} />
        );
      });
      return node.ordered ? (
        <ol className="tb-ol" start={node.start}>
          {items}
        </ol>
      ) : (
        <ul>{items}</ul>
      );
    }
    case 'math':
      return <MathBlock latex={node.latex} number={node.number} />;
    case 'code':
      return <CodeBlock code={node.code} lang={node.lang} />;
    case 'table':
      return <TableBlock header={node.header} rows={node.rows} look={node.look} />;
    case 'figure':
      return <FigureBlock node={node} />;
    case 'env':
      return <EnvBlock node={node} renderNodes={renderNodes} />;
    case 'box':
      return (
        <aside className={`tb-box tb-box-${node.box}`}>
          {plain(node.title) || node.title.some((s) => s.mark) ? (
            <p className="tb-label">
              <Spans spans={node.title} />
            </p>
          ) : null}
          <div className="tb-env-body">
            <Nodes nodes={node.children} />
          </div>
        </aside>
      );
  }
});

const MARK_ICON = (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1z" />
  </svg>
);

/** An ordered list item's number, set in the margin where a list marker would be. */
function ListNumber({ label }: { label: string }) {
  return <span className="tb-li-num">{label}. </span>;
}

/** The nth letter (1 = A) in this case; past Z, the number. */
function listLetter(letters: 'A' | 'a', n: number): string {
  if (n < 1 || n > 26) return String(n);
  const upper = String.fromCharCode(64 + n);
  return letters === 'a' ? upper.toLowerCase() : upper;
}

/** Classes for a line's indent steps and place across the page (undefined for neither). */
function placeClass(indent?: number, align?: 'center' | 'right'): string | undefined {
  const parts = [indent ? INDENT_CLASSES[Math.min(indent, INDENT_CLASSES.length) - 1] : '', align === 'center' ? 'tb-center' : align === 'right' ? 'tb-right' : ''];
  return parts.filter(Boolean).join(' ') || undefined;
}

/** Written out whole, as the styles name them. */
const INDENT_CLASSES = ['tb-indent-1', 'tb-indent-2', 'tb-indent-3', 'tb-indent-4', 'tb-indent-5', 'tb-indent-6'];

/** A checklist item ("- [ ] …"): its box where the bullet would be (tapped, the app ticks it), a ticked one's words struck through. */
function CheckItem({ spans, done, index }: { spans: Span[]; done: boolean; index: number }) {
  const { onToggleCheck } = useContext(ContentContext);
  const label = plain(spans) || 'Checklist item';
  const box = onToggleCheck ? (
    <button
      type="button"
      role="checkbox"
      aria-checked={done}
      aria-label={label}
      className="tb-check-box"
      onClick={(e) => {
        e.stopPropagation();
        onToggleCheck(index);
      }}
    />
  ) : (
    <span role="checkbox" aria-checked={done} aria-label={label} className="tb-check-box" />
  );
  return <TextBlock spans={spans} Tag="li" className={done ? 'tb-check tb-check-done' : 'tb-check'} before={box} />;
}

/** A question ("Q1. …") with its own handwriting page (select it and pick "Write by hand"). */
function Question({
  page,
  spans,
  Tag,
  number,
}: {
  page: string;
  spans: Span[];
  Tag: 'p' | 'li';
  number?: ReactNode;
}) {
  const title = plain(spans);
  return (
    <TextBlock
      spans={spans}
      Tag={Tag}
      className="tb-question-line"
      page={{ key: page, title }}
      before={number}
      after={<PageMarker page={page} title={title} />}
      inkAfter={<PageInk page={page} title={title} />}
    />
  );
}

type Piece = { kind: 'text'; content: ReactNode } | { kind: 'ink'; anchors: PlacedAnchor[] };

/**
 * The text cut where notes tied to words in it go: the words in a thin box with a small number at
 * its top right, and their writing after the sentence or (the other setting) at the end of the block.
 */
function textPieces(spans: Span[], anchors: PlacedAnchor[], place: 'paragraph' | 'sentence'): Piece[] {
  if (anchors.length === 0) return [{ kind: 'text', content: <Spans spans={spans} /> }];
  const total = blockText(spans).length;
  const breaks = new Map<number, PlacedAnchor[]>();
  for (const a of anchors) {
    const at = place === 'sentence' ? a.sentenceEnd : total;
    breaks.set(at, [...(breaks.get(at) ?? []), a]);
  }
  // Boxes don't overlap: words inside another note's words get only their number.
  const boxes: PlacedAnchor[] = [];
  for (const a of [...anchors].sort((x, y) => x.start - y.start)) {
    if (boxes.length === 0 || a.start >= boxes[boxes.length - 1].end) boxes.push(a);
  }
  const cuts = [...new Set([...boxes.map((a) => a.start), ...anchors.map((a) => a.end), ...breaks.keys(), total])]
    .filter((cut) => cut > 0)
    .sort((a, b) => a - b);

  const pieces: Piece[] = [];
  let current: ReactNode[] = [];
  // The box being filled (in an object, as closeBox empties it).
  const open: { box: { anchor: PlacedAnchor; nodes: ReactNode[] } | null } = { box: null };
  const closeBox = () => {
    if (open.box) current.push(<span key={`b${current.length}`} className="tb-anchored">{open.box.nodes}</span>);
    open.box = null;
  };
  let from = 0;
  for (const cut of cuts) {
    const text = <Spans key={`t${cut}`} spans={sliceSpans(spans, from, cut)} />;
    const inside = boxes.find((a) => a.start <= from && cut <= a.end);
    if (inside) {
      if (open.box?.anchor !== inside) {
        closeBox();
        open.box = { anchor: inside, nodes: [] };
      }
      open.box.nodes.push(text);
    } else {
      closeBox();
      current.push(text);
    }
    if (open.box?.anchor.end === cut) closeBox();
    for (const a of anchors) if (a.end === cut) current.push(<PageMarker key={a.page} page={a.page} title={a.title} />);
    const inks = breaks.get(cut);
    if (inks) {
      closeBox();
      pieces.push({ kind: 'text', content: current });
      pieces.push({ kind: 'ink', anchors: inks });
      current = [];
    }
    from = cut;
  }
  closeBox();
  if (current.length > 0) pieces.push({ kind: 'text', content: current });
  return pieces;
}

/**
 * A paragraph or list item, with the notes tied to words in it. A paragraph cut by writing goes
 * on after it as a paragraph of its own (no first-line gap); in a list item the writing sits inside
 * the item. data-block tells the selection which block it is in.
 */
function TextBlock({
  spans,
  Tag,
  className,
  page,
  before,
  after,
  inkAfter,
}: {
  spans: Span[];
  Tag: 'p' | 'li';
  className?: string;
  /** A question's own page (data-page, for the selection). */
  page?: { key: string; title: string };
  before?: ReactNode;
  after?: ReactNode;
  /** Writing that goes after the whole block (a question's own page). */
  inkAfter?: ReactNode;
}) {
  const { placed, blockIndex, inkPlace } = useContext(PagesContext);
  const pieces = textPieces(spans, placed.get(spans) ?? [], inkPlace);
  const block = blockIndex.get(spans);
  const lastText = pieces.map((p) => p.kind).lastIndexOf('text');
  const inks = (anchors: PlacedAnchor[]) => anchors.map((a) => <PageInk key={a.page} page={a.page} title={a.title} />);
  const attrs = { 'data-block': block, 'data-page': page?.key, 'data-page-title': page?.title };

  if (Tag === 'li') {
    return (
      <li className={className} {...attrs}>
        {before}
        {pieces.map((piece, i) =>
          piece.kind === 'text' ? (
            <Fragment key={i}>
              {piece.content}
              {i === lastText ? after : null}
            </Fragment>
          ) : (
            <Fragment key={i}>{inks(piece.anchors)}</Fragment>
          ),
        )}
        {inkAfter}
      </li>
    );
  }
  const firstText = pieces.findIndex((p) => p.kind === 'text');
  return (
    <>
      {pieces.map((piece, i) => {
        if (piece.kind === 'ink') return <Fragment key={i}>{inks(piece.anchors)}</Fragment>;
        const first = i === firstText;
        const cls = first ? className : [className, 'tb-cont'].filter(Boolean).join(' ');
        return (
          <p key={i} className={cls || undefined} {...(first ? attrs : { 'data-block': block })}>
            {first ? before : null}
            {piece.content}
            {i === lastText ? after : null}
          </p>
        );
      })}
      {inkAfter}
    </>
  );
}

/** "2.1  Important properties", numbered as in a book. It has its own handwriting page. */
function SectionHeading({ node }: { node: Extract<TextbookNode, { kind: 'heading' }> }) {
  const title = headingTitle(node);
  const Tag = node.level === 1 ? 'h2' : node.level === 2 ? 'h3' : node.level === 3 ? 'h4' : 'h5';
  // A marked heading (lib/marks.ts) shows it in the margin; the mark's place is in the heading.
  const marked = node.spans.some((s) => s.mark);
  return (
    <div className="tb-h-wrap">
      {marked ? (
        <span className="tb-h-mark" title="Marked">
          {MARK_ICON}
        </span>
      ) : null}
      <Tag
        id={node.id}
        className={`tb-h tb-h${node.level}`}
        data-section={node.level <= 2 ? node.id : undefined}
        data-page={node.page ?? undefined}
        data-page-title={node.page ? title : undefined}
      >
        {node.number ? <span className="tb-num">{node.number}</span> : null}
        <Spans spans={node.spans} markIcons={false} />
        <PageMarker page={node.page} title={title} />
      </Tag>
    </div>
  );
}

/** A table ruled like a printed book. Wide tables scroll sideways inside their own box. */
export function TableBlock({ header, rows, look }: { header: TableRow | null; rows: TableRow[]; look?: TableLook }) {
  const columns = Math.max(header?.length ?? 0, ...rows.map((r) => r.length));
  if (columns === 0) return null;
  const sized = look?.widths.some((w) => w !== null);
  // Row `r` of the table (the header is 0). A character of a width or height is half the text's size.
  const cells = (row: TableRow, Cell: 'th' | 'td', r: number) =>
    Array.from({ length: columns }, (_, c) => {
      const align = look?.aligns[r]?.[c] ?? 'left';
      const width = look?.widths[c] ?? null;
      const style = {
        ...(align === 'left' ? {} : { textAlign: align }),
        ...(width === null ? {} : { width: `${width / 2}em`, minWidth: `${width / 2}em`, maxWidth: `${width / 2}em`, whiteSpace: 'pre-line' as const }),
      };
      return (
        <Cell key={c} scope={Cell === 'th' ? 'col' : undefined} style={Object.keys(style).length > 0 ? style : undefined}>
          <Spans spans={row[c] ?? []} />
        </Cell>
      );
    });
  const rowStyle = (r: number) => {
    const height = look?.heights[r] ?? null;
    return height === null ? undefined : { height: `${height / 2}em` };
  };
  return (
    <div className="tb-table-wrap" tabIndex={0} role="region" aria-label={`Table with ${columns} columns`}>
      <table className="tb-table" style={sized ? { width: 'auto' } : undefined}>
        {header ? (
          <thead>
            <tr style={rowStyle(0)}>{cells(header, 'th', 0)}</tr>
          </thead>
        ) : null}
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} style={rowStyle(header ? i + 1 : i)}>
              {cells(row, 'td', header ? i + 1 : i)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CodeBlock({ code, lang }: { code: string; lang: string | null }) {
  return (
    <div className="tb-code">
      {lang ? <div className="tb-code-lang">{lang}</div> : null}
      <pre tabIndex={0}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** A diagram (SVG from the note) or an attached image, numbered "Figure 2.1". */
export function FigureBlock({ node }: { node: Extract<TextbookNode, { kind: 'figure' }> }) {
  const { images, onOpenImage, onOpenLink, onZoom } = useContext(ContentContext);
  const label = node.number ? `Figure ${node.number}` : null;

  if (node.svg !== null) {
    const src = svgDataUri(node.svg);
    const caption = plain(node.caption);
    const alt = [label, caption].filter(Boolean).join(': ') || 'Diagram';
    return (
      <figure className="tb-figure">
        {src ? (
          <button type="button" className="tb-figure-plate" onClick={() => onZoom(src, alt)} aria-label={`${alt}. Enlarge`}>
            <img src={src} alt={alt} />
          </button>
        ) : (
          <div className="tb-figure-missing">This diagram can&apos;t be shown.</div>
        )}
        <figcaption>
          {label ? <b>{label}</b> : null}
          <Spans spans={node.caption} />
        </figcaption>
      </figure>
    );
  }

  const image = images[node.imageRef ?? ''];
  // A ":::image" line for an image the note doesn't have shows nothing, as in the standard view.
  if (!image) return null;
  const caption = image.caption ?? '';
  const alt = image.alt || caption || image.name || label || 'Image';
  const site = imageSourceSite(image.sourceUrl);
  return (
    <figure className="tb-figure">
      {image.uri ? (
        <button type="button" className="tb-figure-plate" onClick={() => onOpenImage(node.imageRef ?? '')} aria-label={`${alt}. Open full screen`}>
          <img src={image.uri} alt={alt} loading="lazy" decoding="async" />
        </button>
      ) : (
        <div className="tb-figure-missing">This image is still downloading. It appears after the next sync.</div>
      )}
      <figcaption>
        {label ? <b>{label}</b> : null}
        {caption}
        {site ? (
          <span className="tb-figure-source">
            Source:{' '}
            <a
              href={image.sourceUrl ?? ''}
              onClick={(e) => {
                e.preventDefault();
                onOpenLink(image.sourceUrl ?? '');
              }}
            >
              {site}
            </a>
          </span>
        ) : null}
      </figcaption>
    </figure>
  );
}
