// Styled pieces of a line (bold, italic, underline, highlight) with formulas typeset, marks and
// links to other notes.
import { Fragment, type ReactNode } from 'react';

import { MathInline } from '@/components/textbook/math';
import type { Span, SpanMark } from '@/lib/rich-text';

const MARK_ICON = (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1z" />
  </svg>
);

/**
 * A mark ("{#…}", lib/marks.ts): a small bookmark in the text, and the place the list of marks
 * goes to ("mark-<index>"). Tapped, the reader opens its menu (rename, remove). In a heading only
 * the place: the heading shows it's marked in the margin.
 */
function Mark({ mark, icon }: { mark: SpanMark; icon: boolean }) {
  return icon ? (
    <span
      className="tb-mark"
      id={`mark-${mark.index}`}
      data-mark={mark.index}
      data-label={mark.label}
      title={mark.label}
      role="button"
      tabIndex={0}
      aria-label={`Mark: ${mark.label}`}
    >
      {MARK_ICON}
    </span>
  ) : (
    <span className="tb-mark tb-mark-place" id={`mark-${mark.index}`} data-mark={mark.index} />
  );
}

const LINK_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5M9 13h6M9 17h4" />
  </svg>
);

/**
 * A link to another note ("[[1990 history]]", lib/rich-text.ts), or to a section of this one. It's
 * text that can be selected like the rest; a tap is handed to the app by the reader's article
 * (textbook-view.tsx), which opens the note.
 */
function NoteLinkText({ link, children }: { link: NonNullable<Span['link']>; children: ReactNode }) {
  const where = link.note ? (link.section ? `${link.note}, ${link.section}` : link.note) : (link.section ?? '');
  return (
    <span
      className="tb-note-link"
      role="link"
      tabIndex={0}
      data-target={link.target}
      data-note={link.note}
      data-section={link.section ?? ''}
      title={link.note ? `Open the note ${where}` : `Go to ${where}`}
    >
      {LINK_ICON}
      {children}
    </span>
  );
}

/** Styled pieces of a line, with formulas typeset. `markIcons` false shows marks only as places (in headings). */
export function Spans({ spans, markIcons = true }: { spans: Span[]; markIcons?: boolean }) {
  return spans.map((span, i) => {
    if (span.mark) return <Mark key={i} mark={span.mark} icon={markIcons} />;
    let node: ReactNode = span.math !== undefined ? <MathInline latex={span.math} display={span.display} /> : span.text;
    if (span.highlight) node = <mark>{node}</mark>;
    if (span.strike) node = <s>{node}</s>;
    if (span.underline) node = <u>{node}</u>;
    if (span.italic) node = <em>{node}</em>;
    if (span.bold) node = <strong>{node}</strong>;
    if (span.link) return <NoteLinkText key={i} link={span.link}>{node}</NoteLinkText>;
    return <Fragment key={i}>{node}</Fragment>;
  });
}
