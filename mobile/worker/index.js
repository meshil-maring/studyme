// Access gate for the web app on Cloudflare (see README.md "Access code").
// Until someone enters the access code, every page answers with a code form and none of the app's files
// are sent. The right code sets a cookie (a hash of the code, so changing the code signs everyone out).
//
// The code is the ACCESS_CODE secret (Cloudflare → Worker → Settings → Variables and Secrets),
// or 24480 when that isn't set.

const DEFAULT_CODE = '24480';
const COOKIE = 'studyme_access';
const ONE_YEAR = 60 * 60 * 24 * 365;

// Open without the code: the phone app streams study sounds and loads Python for its code sandbox
// from here, and browsers fetch the manifest and icons without cookies.
const OPEN_PATHS = ['/sounds/', '/pyodide/', '/icons/', '/manifest.webmanifest', '/favicon.ico'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (OPEN_PATHS.some((p) => url.pathname === p || (p.endsWith('/') && url.pathname.startsWith(p)))) {
      return env.ASSETS.fetch(request);
    }

    const code = String(env.ACCESS_CODE || DEFAULT_CODE);
    const token = await hash(`studyme-access:${code}`);

    if (url.pathname === '/__access' && request.method === 'POST') {
      const form = await request.formData().catch(() => null);
      const entered = String(form?.get('code') ?? '').trim();
      const next = safeNext(form?.get('next'));
      if (entered && (await hash(`studyme-access:${entered}`)) === token) {
        return new Response(null, {
          status: 303,
          headers: {
            Location: next,
            'Set-Cookie': `${COOKIE}=${token}; Path=/; Max-Age=${ONE_YEAR}; HttpOnly; Secure; SameSite=Lax`,
          },
        });
      }
      // A short pause makes guessing the code slow.
      await new Promise((r) => setTimeout(r, 1000));
      return gatePage(next, true);
    }

    if (readCookie(request, COOKIE) === token) {
      return env.ASSETS.fetch(request);
    }

    if (request.method === 'GET' && (request.headers.get('Accept') || '').includes('text/html')) {
      return gatePage(url.pathname + url.search, false);
    }
    return new Response('Access code required', { status: 401, headers: { 'Cache-Control': 'no-store' } });
  },
};

async function hash(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return null;
}

// Only go back to a page on this site after signing in.
function safeNext(value) {
  const next = String(value ?? '/');
  return next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// Status 401, so the service worker never keeps this page as the app's offline copy.
function gatePage(next, wrong) {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<meta name="theme-color" content="#020204" />
<title>StudyMeAI</title>
<link rel="icon" href="/favicon.ico" />
<style>
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: #f4f8fd; color: #12233a; }
  form { width: 100%; max-width: 340px; background: #fff; border-radius: 20px; padding: 32px 28px;
    box-shadow: 0 10px 30px rgba(18, 35, 58, 0.08); text-align: center; }
  img { width: 64px; height: 64px; border-radius: 16px; }
  h1 { font-size: 1.4rem; margin: 16px 0 6px; }
  p { margin: 0 0 20px; color: #5a6b80; font-size: 0.95rem; }
  input { width: 100%; font-size: 1.5rem; letter-spacing: 0.3em; text-align: center; padding: 12px;
    border: 2px solid #d6e2f0; border-radius: 12px; outline: none; }
  input:focus { border-color: #FFAE00; }
  button { width: 100%; margin-top: 14px; padding: 13px; font-size: 1rem; font-weight: 600; color: #020204;
    background: linear-gradient(135deg, #FFD21A, #FFAE00 48%, #E98200); border: 0; border-radius: 12px; cursor: pointer; }
  .error { color: #c62828; margin: 12px 0 0; font-size: 0.9rem; }
  @media (prefers-color-scheme: dark) {
    body { background: #020204; color: #f1f1f7; }
    form { background: #121216; box-shadow: none; }
    p { color: #9aabbf; }
    input { background: #020204; color: #f1f1f7; border-color: #2c2c34; }
  }
</style>
</head>
<body>
<form method="post" action="/__access">
  <img src="/icons/icon-192.png" alt="" />
  <h1>StudyMeAI</h1>
  <p>Enter the access code to continue.</p>
  <input name="code" type="password" inputmode="numeric" autocomplete="off" autofocus required aria-label="Access code" />
  <input name="next" type="hidden" value="${escapeHtml(next)}" />
  <button type="submit">Enter</button>
  ${wrong ? '<p class="error" role="alert">That code isn\'t right. Try again.</p>' : ''}
</form>
</body>
</html>`;
  return new Response(html, {
    status: 401,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'same-origin',
    },
  });
}
