import { escapeHtml, NOTE_CSS, noteArticleHtml, type HtmlNote } from './app/note-html.ts';
import { bodyWithoutTitle, toPlainText } from './app/rich-text.ts';

// The page a shared link opens (GET /s/<token>): the note and its tabs, drawn by the same code as
// the app's PDF (./app/note-html.ts), with answers folded until tapped. Its only script shows the
// Print button. Nothing on it comes from the note unescaped (see note-html.ts).

/** Where "Save a copy" goes: the app, else the web app. */
export type SaveLinks = {
  /** The button's link: on Android it opens the app, or the web app when the app isn't there. */
  save: string;
  /** The app's own link (studyme://shared/<token>). */
  app: string;
  /** The web app's page for the link (<web app>/shared/<token>). */
  web: string;
};

/** The links that open a shared note in StudyMeAI, for the browser that asked. */
export function saveLinks(token: string, { appURL, appScheme }: { appURL: string; appScheme: string }, userAgent: string): SaveLinks {
  const web = `${appURL}/shared/${token}`;
  const app = `${appScheme}://shared/${token}`;
  // Android opens an intent: link in the app when it is installed, else at the fallback address.
  const save = /Android/i.test(userAgent)
    ? `intent://shared/${token}#Intent;scheme=${appScheme};S.browser_fallback_url=${encodeURIComponent(web)};end`
    : web;
  return { save, app, web };
}

const SANS = `system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', 'Helvetica Neue', Arial, sans-serif`;

const PAGE_CSS = `
body.sm-shared { background: #f4f6f9; }
.sm-bar { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: 8px; padding: 10px 16px;
  border-bottom: 1px solid #e1e5eb; background: rgba(255, 255, 255, 0.96); font: 600 15px/1.3 ${SANS}; }
.sm-brand { margin-right: auto; color: #2f6bd8; font-size: 18px; font-weight: 800; text-decoration: none; }
.sm-btn { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; min-height: 40px; padding: 8px 14px; border: 0;
  border-radius: 12px; font: inherit; text-decoration: none; white-space: nowrap; cursor: pointer; }
.sm-btn[hidden] { display: none; }
.sm-btn-primary { background: #2f6bd8; color: #fff; }
.sm-btn-primary:hover { background: #2455b0; }
.sm-btn-quiet { background: #eef1f5; color: #1f2933; }
.sm-btn-quiet:hover { background: #e1e5eb; }
.sm-sheet-wrap { max-width: 800px; margin: 20px auto; border: 1px solid #e1e5eb; border-radius: 20px; background: #fff; }
.sm-foot { max-width: 760px; margin: 0 auto; padding: 8px 20px 36px; color: #5c6773; font: 14px/1.55 ${SANS}; text-align: center; }
.sm-foot p { margin: 0 0 6px; }
.sm-foot a { color: #2f6bd8; font-weight: 600; }
.sm-gone { max-width: 520px; margin: 48px auto; padding: 28px 24px; border: 1px solid #e1e5eb; border-radius: 20px;
  background: #fff; color: #1f2933; font: 16px/1.55 ${SANS}; }
.sm-gone .sm-brand { margin: 0 0 12px; }
.sm-gone h1 { margin: 0 0 8px; font-size: 24px; }
.sm-gone p { margin: 0; color: #5c6773; }
@media (max-width: 600px) {
  .sm-sheet-wrap { margin: 0; border: 0; border-radius: 0; }
  .sm-bar { padding: 8px 12px; }
}
@media print {
  .sm-bar, .sm-foot { display: none; }
  body.sm-shared { background: #fff; }
  .sm-sheet-wrap { max-width: none; margin: 0; border: 0; }
}
`;

/** About 180 characters of the note's text, for the link's preview in a chat. */
function excerpt(note: HtmlNote): string {
  const text =
    note.style === 'handwritten'
      ? ''
      : note.style === 'cornell'
        ? [...note.rows.map((r) => `${r.cue} ${r.notes}`), note.summary].join('\n')
        : bodyWithoutTitle(note.body, note.title);
  const plain = toPlainText(text).replace(/\s+/g, ' ').trim();
  return plain.length > 180 ? `${plain.slice(0, 177).trimEnd()}…` : plain;
}

function shell({ title, description, url, body, nonce }: { title: string; description: string; url: string; body: string; nonce: string }) {
  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">` +
    `<title>${escapeHtml(title)} · StudyMeAI</title>` +
    `<meta name="description" content="${escapeHtml(description)}">` +
    `<meta property="og:type" content="article"><meta property="og:site_name" content="StudyMeAI">` +
    `<meta property="og:title" content="${escapeHtml(title)}">` +
    `<meta property="og:description" content="${escapeHtml(description)}">` +
    `<meta property="og:url" content="${escapeHtml(url)}"><meta name="twitter:card" content="summary">` +
    `<style>${NOTE_CSS}${PAGE_CSS}</style></head>` +
    `<body class="sm-page sm-shared">${body}` +
    // The Print button stays hidden where scripts don't run, so it never does nothing.
    `<script nonce="${nonce}">const p=document.getElementById('sm-print');if(p){p.hidden=false;p.addEventListener('click',()=>window.print());}</script>` +
    `</body></html>`
  );
}

/** The page for a shared note. */
export function sharedNoteHtml(note: HtmlNote, { url, links, nonce }: { url: string; links: SaveLinks; nonce: string }): string {
  const title = note.title.trim() || 'Untitled note';
  const bar =
    `<header class="sm-bar"><span class="sm-brand">StudyMeAI</span>` +
    `<button type="button" class="sm-btn sm-btn-quiet" id="sm-print" hidden>Print</button>` +
    `<a class="sm-btn sm-btn-primary" href="${escapeHtml(links.save)}">Save a copy</a></header>`;
  const foot =
    `<footer class="sm-foot"><p>Shared from StudyMeAI. The person who shared it can stop sharing at any time.</p>` +
    `<p>Save a copy to study it with your own notes: <a href="${escapeHtml(links.app)}">open it in the app</a> ` +
    `or <a href="${escapeHtml(links.web)}">on the web</a>.</p></footer>`;
  return shell({
    title,
    description: excerpt(note) || 'A note shared from StudyMeAI.',
    url,
    nonce,
    body: `${bar}<main class="sm-sheet-wrap">${noteArticleHtml(note, { mode: 'web' })}</main>${foot}`,
  });
}

/** The page for a link that doesn't open a note (stopped, deleted, or never was). */
export function goneHtml({ url, nonce }: { url: string; nonce: string }): string {
  return shell({
    title: 'Link not available',
    description: 'This link no longer opens a note.',
    url,
    nonce,
    body:
      `<main class="sm-gone"><p class="sm-brand">StudyMeAI</p><h1>This link doesn't open a note any more</h1>` +
      `<p>The person who shared it may have stopped sharing it, or deleted the note. Ask them for a new link.</p></main>`,
  });
}
