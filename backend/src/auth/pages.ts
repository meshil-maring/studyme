import { Hono } from 'hono';

import { escapeHtml, page, PASSWORD_TOGGLE_SCRIPT, passwordField } from '../html.ts';

// /account/reset-password — where a "forgot password" email's link lands, after Better Auth has
// checked the link: ?token=… when it is good, ?error=INVALID_TOKEN when it is used up or expired.
// A page on the server (not in the app), so the link works from any email app, phone or computer.

const EXPIRED = `
<h1>This link has expired</h1>
<div class="card">
  <p>Password reset links work once, for 1 hour. In StudyMeAI, choose <strong>Sign in → Forgot password?</strong>
  to get a new one.</p>
</div>`;

/**
 * What a failed sign-in with Google, Microsoft or Facebook shows, by Better Auth's error code. The
 * codes come from better-auth's oauth2 callback (errors.mjs, state.mjs); anything else gets `other`.
 */
const SIGN_IN_PROBLEMS: Record<string, { title: string; text: string }> = {
  account_not_linked: {
    title: 'This email already has an account',
    text:
      "There's already a StudyMeAI account with this email, made another way. To keep accounts safe, a new way " +
      "to sign in is only added to one when the email has been confirmed, and this time it wasn't. Sign in the " +
      'way you first did, for example with your email and password, or with Google.',
  },
  access_denied: {
    title: 'Sign-in cancelled',
    text: "You didn't finish signing in, so nothing changed. Try again, or choose another way to sign in.",
  },
  email_not_found: {
    title: 'No email address shared',
    text: "That account didn't share an email address, and StudyMeAI needs one. Sign in another way, or allow your email to be shared when asked.",
  },
  email_not_verified: {
    title: 'Email not confirmed',
    text: "That account's email address isn't confirmed yet. Confirm it there first, or sign in another way.",
  },
  too_slow: {
    title: 'Start signing in again',
    text: 'The sign-in took too long, or finished in a different browser from where it started. Start it again.',
  },
  other: {
    title: "Signing in didn't work",
    text: 'Something went wrong while signing in. Please try again.',
  },
};
const TOO_SLOW = new Set(['state_mismatch', 'state_not_found', 'please_restart_the_process', 'invalid_code', 'no_code']);

/**
 * `minLength`: the shortest new password (PASSWORD_MIN_LENGTH). `appURL`: the web app, for the
 * sign-in problem page's link back (a phone closes the page instead: it opened in the app's sign-in window).
 */
export function accountPages(minLength: number, appURL: string) {
  const app = new Hono();

  // /account/sign-in-problem?error=<code> — see SIGN_IN_PROBLEM_PAGE in auth.ts. Anyone can make a link
  // to it, so it shows only our own words and a short code (never error_description).
  app.get('/sign-in-problem', (c) => {
    const asked = c.req.query('error') ?? '';
    const code = /^[A-Za-z0-9_-]{1,64}$/.test(asked) ? asked : 'unknown';
    const key = TOO_SLOW.has(code) ? 'too_slow' : code;
    const problem = Object.hasOwn(SIGN_IN_PROBLEMS, key) ? SIGN_IN_PROBLEMS[key]! : SIGN_IN_PROBLEMS.other!;
    const body = `
<h1>${escapeHtml(problem.title)}</h1>
<div class="card">
  <p>${escapeHtml(problem.text)}</p>
  <p class="small">On a phone, close this page to go back to the app. Using StudyMeAI in a browser?
  <a href="${escapeHtml(`${appURL}/account`)}">Go back to StudyMeAI</a>.</p>
</div>
<p class="small">Error code: ${escapeHtml(code)}</p>`;
    c.header('Cache-Control', 'no-store');
    return c.html(page(problem.title, body));
  });

  app.get('/reset-password', (c) => {
    const token = c.req.query('token') ?? '';
    if (c.req.query('error') || !/^[A-Za-z0-9_-]{8,200}$/.test(token)) {
      return c.html(page('Link expired', EXPIRED));
    }

    const body = `
<h1>Choose a new password</h1>
<form id="form" class="card" novalidate>
  <p class="small">Use at least ${minLength} characters: a few words together work well. You'll be signed out on your other devices.</p>
  ${passwordField('New password', 'password', 'new-password', minLength)}
  ${passwordField('Type it again', 'confirm', 'new-password', minLength)}
  <div id="error" class="error" role="alert"></div>
  <button type="submit" class="primary">Save new password</button>
</form>`;
    const script = `<script>
${PASSWORD_TOGGLE_SCRIPT}
const token = ${JSON.stringify(escapeHtml(token))};
const form = document.getElementById('form');
const errorBox = document.getElementById('error');
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = form.password.value, confirm = form.confirm.value;
  if (password.length < ${minLength}) return (errorBox.textContent = 'Use at least ${minLength} characters.');
  if (password !== confirm) return (errorBox.textContent = "The two passwords don't match.");
  errorBox.textContent = '';
  form.querySelector('button[type=submit]').disabled = true;
  try {
    const res = await fetch('/api/auth/reset-password', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword: password, token }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (data.code === 'INVALID_TOKEN') { location.href = location.pathname + '?error=INVALID_TOKEN'; return; }
      throw new Error(data.message || 'Something went wrong. Please try again.');
    }
    form.outerHTML = '<div class="card"><p class="done"><strong>Your password has been changed.</strong></p>'
      + '<p>Go back to StudyMeAI and sign in with your new password.</p></div>';
    document.querySelector('h1').textContent = 'Password changed';
  } catch (e) {
    errorBox.textContent = e.message || 'Could not reach StudyMeAI. Check your connection and try again.';
    form.querySelector('button[type=submit]').disabled = false;
  }
});
</script>`;
    return c.html(page('New password', body, script));
  });

  return app;
}
