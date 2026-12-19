// Around the text: the chapter heading, the table of contents and the reading controls.
import type { TextbookChapter, TextbookPrefs } from '@/components/textbook/types';
import { TEXT_SCALES } from '@/components/textbook/textbook-theme';
import type { BookMark, TocEntry } from '@/lib/textbook';

export const ICONS = {
  contents: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
    </svg>
  ),
  bookmark: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1z" />
    </svg>
  ),
  bookmarked: (
    <svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1z" />
    </svg>
  ),
  focus: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
    </svg>
  ),
  exitFocus: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
    </svg>
  ),
  close: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  ),
  up: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 15 6-6 6 6" />
    </svg>
  ),
  down: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  ),
  more: (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </svg>
  ),
};

const SIZE_NAMES = ['Small', 'Medium', 'Large', 'Extra large'];

/** "Mathematics · Chapter 3", the title, then reading time, sections, who wrote it and tags. */
export function ChapterHeading({
  chapter,
  number,
  title,
  minutes,
  sections,
  onOpenTag,
}: {
  chapter: TextbookChapter;
  number: number | null;
  title: string;
  minutes: number;
  sections: number;
  onOpenTag: (id: string) => void;
}) {
  const subject = chapter.path.length > 0 ? chapter.path[chapter.path.length - 1] : null;
  return (
    <header className="tb-chapter">
      {subject ? <p className="tb-eyebrow">{subject}</p> : null}
      <h1 className="tb-chapter-title">
        {number !== null ? <span className="tb-chapter-num">Chapter {number}</span> : null}
        {title}
      </h1>
      <div className="tb-meta">
        <span>{minutes} min read</span>
        {sections > 0 ? (
          <span>
            {sections} {sections === 1 ? 'section' : 'sections'}
          </span>
        ) : null}
        {chapter.createdBy ? <span>Written with {chapter.createdBy}</span> : null}
        {chapter.tags.map((tag) => (
          <button key={tag.id} type="button" className="tb-tag" onClick={() => onOpenTag(tag.id)}>
            <i style={{ background: tag.color }} />
            {tag.name}
          </button>
        ))}
      </div>
    </header>
  );
}

/** The chapter's sections; the one being read is shown. Each can be marked, to come back to (lib/marks.ts). */
export function TableOfContents({
  toc,
  active,
  marked,
  onJump,
  onToggleMark,
  marks,
  activeMark,
  onJumpToMark,
  onMarkMenu,
}: {
  toc: TocEntry[];
  active: string | null;
  /** The sections whose heading has a mark. */
  marked: ReadonlySet<string>;
  onJump: (id: string) => void;
  onToggleMark: (id: string) => void;
  marks: BookMark[];
  activeMark: number | null;
  onJumpToMark: (index: number) => void;
  onMarkMenu: (index: number, label: string) => void;
}) {
  return (
    <nav className="tb-toc" aria-label="Contents">
      <h2>Contents</h2>
      {toc.length === 0 ? <p style={{ fontSize: 13, color: 'var(--tb-secondary)' }}>This chapter has no sections.</p> : null}
      <ol>
        {toc.map((entry) => (
          <li key={entry.id} className={entry.level === 2 ? 'tb-toc-sub' : undefined}>
            <a
              href={`#${entry.id}`}
              aria-current={entry.id === active ? true : undefined}
              onClick={(e) => {
                e.preventDefault();
                onJump(entry.id);
              }}
            >
              {entry.number ? <span className="tb-toc-num">{entry.number}</span> : null}
              <span>{entry.title}</span>
            </a>
            {/* A question (a chapter without sections lists its questions) has no heading to mark. */}
            {entry.question ? null : (
              <button
                type="button"
                className="tb-toc-mark"
                aria-pressed={marked.has(entry.id)}
                aria-label={`${marked.has(entry.id) ? 'Remove the mark from' : 'Mark'} ${entry.title}`}
                onClick={() => onToggleMark(entry.id)}
              >
                {marked.has(entry.id) ? ICONS.bookmarked : ICONS.bookmark}
              </button>
            )}
          </li>
        ))}
      </ol>
      {marks.length > 0 ? (
        <div className="tb-toc-marks">
          <h2>Marks</h2>
          <MarkList marks={marks} active={activeMark} onJump={onJumpToMark} onMenu={onMarkMenu} />
        </div>
      ) : null}
    </nav>
  );
}

/**
 * The chapter's marks, in reading order: each goes to its place, and its ⋯ lets the app rename or
 * remove it. The one being read is shown. Under the contents, and in the list from the mark rail.
 */
export function MarkList({
  marks,
  active,
  onJump,
  onMenu,
}: {
  marks: BookMark[];
  active: number | null;
  onJump: (index: number) => void;
  onMenu: (index: number, label: string) => void;
}) {
  return (
    <ol className="tb-mark-list">
      {marks.map((mark) => (
        <li key={mark.index} data-active={mark.index === active}>
          <button
            type="button"
            className="tb-mark-go"
            aria-current={mark.index === active ? true : undefined}
            onClick={() => onJump(mark.index)}
          >
            <span className="tb-mark-dash" aria-hidden="true" />
            <span className="tb-mark-text">
              <span className="tb-mark-label">{mark.label}</span>
              {/* Where it is, unless it marks that section's heading. */}
              {mark.section && !mark.heading ? <small>{mark.section}</small> : null}
            </span>
          </button>
          <button type="button" className="tb-mark-more" aria-label={`Rename or remove ${mark.label}`} onClick={() => onMenu(mark.index, mark.label)}>
            {ICONS.more}
          </button>
        </li>
      ))}
    </ol>
  );
}

/** Text size, column width (wide screens only) and theme, and a way back to the standard view. */
export function ReadingControls({
  prefs,
  onChange,
  onUseStandard,
}: {
  prefs: TextbookPrefs;
  onChange: (prefs: TextbookPrefs) => void;
  onUseStandard: () => void;
}) {
  const segmented = <T extends string>(value: T, options: [T, string][], set: (v: T) => void) => (
    <div className="tb-segmented">
      {options.map(([key, label]) => (
        <button key={key} type="button" aria-pressed={value === key} onClick={() => set(key)}>
          {label}
        </button>
      ))}
    </div>
  );
  return (
    <div className="tb-controls">
      <div>
        <div className="tb-control-label" id="tb-size-label">
          Text size
        </div>
        <div className="tb-size-row" role="group" aria-labelledby="tb-size-label">
          <button
            type="button"
            aria-label="Smaller text"
            disabled={prefs.size <= 0}
            onClick={() => onChange({ ...prefs, size: prefs.size - 1 })}
            style={{ fontSize: 14 }}
          >
            A
          </button>
          <output aria-live="polite">{SIZE_NAMES[prefs.size]}</output>
          <button
            type="button"
            aria-label="Larger text"
            disabled={prefs.size >= TEXT_SCALES.length - 1}
            onClick={() => onChange({ ...prefs, size: prefs.size + 1 })}
            style={{ fontSize: 21 }}
          >
            A
          </button>
        </div>
      </div>
      <div className="tb-only-wide">
        <div className="tb-control-label">Page width</div>
        {segmented(prefs.width, [['narrow', 'Narrow'], ['normal', 'Normal'], ['wide', 'Wide']], (width) => onChange({ ...prefs, width }))}
      </div>
      <div>
        <div className="tb-control-label">Theme</div>
        {segmented(prefs.theme, [['app', 'App'], ['light', 'Light'], ['dark', 'Dark']], (theme) => onChange({ ...prefs, theme }))}
      </div>
      <div>
        <div className="tb-control-label">Handwritten notes</div>
        {segmented(
          prefs.ink,
          [
            ['paragraph', 'Under paragraph'],
            ['sentence', 'After sentence'],
          ],
          (ink) => onChange({ ...prefs, ink }),
        )}
      </div>
      <button type="button" className="tb-link-btn" onClick={onUseStandard}>
        Switch to the standard note view
      </button>
    </div>
  );
}
