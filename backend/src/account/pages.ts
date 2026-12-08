import { Hono } from 'hono';

import { escapeHtml, page } from '../html.ts';
import { DELETE_PAGE, DELETION_SUMMARY } from './deletion.ts';
import { CANCEL_PAGE, VERIFY_PAGE } from './email-change.ts';
import { TOKEN_PATTERN } from './tokens.ts';

// The pages links in account emails open, on this server so they work from any email app or computer.
// Opening a page changes nothing: a button does. Mail scanners that open every link can't use one up.

const EXPIRED = (what: string) => `
<h1>This link has expired</h1>
<div class="card"><p>${escapeHtml(what)}</p></div>`;

/** A page with one button that POSTs { token } to `endpoint`, then shows `done`. */
function actionPage(opts: {
  title: string;
  intro: string;
  list?: string[];
  button: string;
  danger?: boolean;
  token: string;
  endpoint: string;
  doneTitle: string;
  done: string;
}) {
  const body = `
<h1>${escapeHtml(opts.title)}</h1>
<div class="card" id="card">
  <p>${escapeHtml(opts.intro)}</p>
  ${opts.list ? `<ul>${opts.list.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>` : ''}
  <div id="error" class="error" role="alert"></div>
  <button id="go" type="button" class="primary"${opts.danger ? ' style="background:var(--alert)"' : ''}>${escapeHtml(opts.button)}</button>
</div>`;
  const script = `<script>
const token = ${JSON.stringify(opts.token)};
const button = document.getElementById('go');
const errorBox = document.getElementById('error');
button.addEventListener('click', async () => {
  button.disabled = true;
  errorBox.textContent = '';
  try {
    const res = await fetch(${JSON.stringify(opts.endpoint)}, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
    document.getElementById('card').innerHTML = '<p class="done">' + ${JSON.stringify(escapeHtml(opts.done))} + '</p>';
    document.querySelector('h1').textContent = ${JSON.stringify(opts.doneTitle)};
  } catch (error) {
    errorBox.textContent = error.message;
    button.disabled = false;
  }
});
</script>`;
  return page(opts.title, body, script);
}

export function accountLinkPages() {
  const app = new Hono();
  // A token in the link is never sent to other sites as a Referer.
  app.use('*', async (c, next) => {
    await next();
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cache-Control', 'no-store');
  });
  const tokenOf = (value: string | undefined) => (value && TOKEN_PATTERN.test(value) ? value : null);

  app.get(VERIFY_PAGE.replace('/account', ''), (c) => {
    const token = tokenOf(c.req.query('token'));
    if (!token) return c.html(page('Link expired', EXPIRED('Email change links work once, for 1 hour. Ask for a new one in StudyMeAI → Account.')));
    return c.html(
      actionPage({
        title: 'Confirm your new email',
        intro: 'Use this email address to sign in to StudyMeAI from now on?',
        button: 'Confirm new email',
        token,
        endpoint: '/api/account/email/verify',
        doneTitle: 'Email changed',
        done: 'Your StudyMeAI email has been changed. Use it next time you sign in.',
      }),
    );
  });

  app.get(CANCEL_PAGE.replace('/account', ''), (c) => {
    const token = tokenOf(c.req.query('token'));
    if (!token) return c.html(page('Link expired', EXPIRED('This link no longer works: the change was already confirmed, stopped, or it expired.')));
    return c.html(
      actionPage({
        title: 'Stop the email change',
        intro: "Stop changing your StudyMeAI account's email? If you didn't ask for it, also change your password in StudyMeAI → Account → Security.",
        button: 'Stop the change',
        token,
        endpoint: '/api/account/email/cancel',
        doneTitle: 'Change stopped',
        done: 'The email change was stopped. Your account keeps its current email.',
      }),
    );
  });

  app.get(DELETE_PAGE.replace('/account', ''), (c) => {
    const token = tokenOf(c.req.query('token'));
    if (!token) return c.html(page('Link expired', EXPIRED('Delete links work once, for 1 hour. Ask again in StudyMeAI → Account if you still want to delete your account.')));
    return c.html(
      actionPage({
        title: 'Delete your account?',
        intro: 'This deletes your StudyMeAI account for good. It cannot be undone. These go straight away:',
        list: DELETION_SUMMARY,
        button: 'Delete my account for good',
        danger: true,
        token,
        endpoint: '/api/account/delete/confirm',
        doneTitle: 'Account deleted',
        done: 'Your StudyMeAI account has been deleted. Thanks for studying with us.',
      }),
    );
  });

  return app;
}
