import { createHmac, timingSafeEqual } from 'node:crypto';

import { Hono, type Context, type Next } from 'hono';

import { createCeiling, resumesText, type Ceiling, type CeilingState } from '../ai/ceiling.ts';
import { balanceOf } from '../ai/credits.ts';
import type { Auth } from '../auth/auth.ts';
import type { Db } from '../db/client.ts';
import { SOCIAL_PROVIDERS, type Env } from '../env.ts';
import { MB, sizeText, usedBytes } from '../files/quota.ts';
import { escapeHtml, page, PASSWORD_TOGGLE_SCRIPT, passwordField } from '../html.ts';
import { writesToday } from '../mcp/quota.ts';
import { FEATURES, isPlanId, PLAN_IDS, TRIAL_PLAN, type PlanId, type PlanTerms } from '../plans/catalog.ts';
import { addSubscription, currentPlan, currentPlans, endSubscription, planOf, publishPlanVersion, PlanTermsError, type Plan } from '../plans/service.ts';
import {
  accountByEmail,
  accountById,
  accountCount,
  aiDays,
  allSubscriptions,
  flaggedDays,
  logAction,
  planHistory,
  recentActions,
  subscribedCount,
  subscriptionCounts,
  subscriptionOwner,
  type Admin,
} from './data.ts';
import { endFrom, field, grantFrom, planTermsFrom, rupeesInput, rupeesText, type FormFields } from './forms.ts';

// The admin pages, at /admin (README.md "Admin"). Only accounts whose verified email is in ADMIN_EMAILS
// may open them; with none set they don't exist (404). Each shows this month's AI spend against the
// AI ceiling (src/ai/ceiling.ts) at the top. Server-rendered HTML, forms without scripts:
//   /admin                       plans, AI use, accounts flagged for review, what admins did
//   /admin/plans/:plan           a plan's versions, and publishing its next one
//   /admin/users?email=…         find an account; /admin/users/:id its plan, today's use, its subscriptions,
//                                giving it a plan and ending one early
//   /admin/sign-in               signing in (Better Auth's own sign-in, as the AI app pages do)
// Every change is kept in admin_actions. Forms carry a token tied to the admin's session, so another
// site can't submit them. A plan's terms are never edited: each change is its next version, which
// subscriptions already running don't get (src/plans/service.ts).

type Vars = { Variables: { admin: Admin; token: string; form: FormFields; banner: string } };
type AdminContext = Context<Vars>;

const FEATURE_LABELS: Record<string, string> = {
  learning_paths: 'Learning paths',
  memories: 'Memories',
  advanced_reminders: 'Advanced reminders',
  advanced_ai: 'Advanced AI',
};
const SOURCE_LABELS: Record<string, string> = { trial: 'Free trial', grant: 'Given by an admin', play: 'Paid through Google Play', free: 'Free (no subscription)' };
/** The same, after a number of accounts. */
const SOURCE_COUNTS: Record<string, string> = { trial: 'on a trial', grant: 'given', play: 'paid' };
const PROVIDER_LABELS: Record<string, string> = { google: 'Google', microsoft: 'Microsoft', facebook: 'Facebook' };

/** Whether this account may open the admin pages: its email is in ADMIN_EMAILS, and verified. */
export function isAdmin(env: Env, account: { email: string; emailVerified: boolean }): boolean {
  return account.emailVerified && env.admin.emails.includes(account.email.trim().toLowerCase());
}

/** The token the admin pages' forms carry: tied to the session, so it can't be known by another site. */
export function formToken(secret: string, sessionId: string): string {
  return createHmac('sha256', secret).update(`admin-form:${sessionId}`).digest('base64url');
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// --- how things read -----------------------------------------------------------------------------

const e = (value: unknown) => escapeHtml(String(value ?? ''));
const IST = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
/** "9 Dec 2026, 14:05 IST". */
export const when = (at: string | Date | null | undefined) => (at ? `${IST.format(new Date(at))} IST` : '—');
const count = (n: number) => n.toLocaleString('en-IN');
const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(micro < 1_000_000 ? 4 : 2)}`;
const storageMbText = (mb: number) => sizeText(mb * MB);
const writesText = (n: number | null) => (n === null ? 'No daily limit' : count(n));
const featuresText = (features: string[]) => (features.length ? features.map((f) => FEATURE_LABELS[f] ?? f).join(', ') : '—');
const planLabel = (plan: Plan) => `${plan.name} v${plan.version}`;

function shell(title: string, admin: Admin | null, body: string, notice = '', error = ''): string {
  const nav = admin
    ? `<nav><a href="/admin">Overview</a>${PLAN_IDS.map((id) => `<a href="/admin/plans/${id}">${e(id === 'pro_max' ? 'Pro Max' : id[0].toUpperCase() + id.slice(1))}</a>`).join('')}
       <span>Signed in as <strong>${e(admin.email)}</strong></span><button type="button" class="link" id="sign-out">Sign out</button></nav>`
    : '';
  const script = admin
    ? `<script>
document.getElementById('sign-out').addEventListener('click', async () => {
  await fetch('/api/auth/sign-out', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
  location.href = '/admin/sign-in';
});
</script>`
    : '';
  return page(
    title,
    `${nav}<h1>${e(title)}</h1>${notice ? `<p class="notice" role="status">${e(notice)}</p>` : ''}${error ? `<p class="error" role="alert">${e(error)}</p>` : ''}${body}`,
    script,
    { wide: true },
  );
}

/** This month's AI spend against the AI ceiling, at the top of each page; a warning from 80%. */
export function ceilingBanner(state: CeilingState): string {
  const spent = usd(state.spentMicroUsd);
  if (state.limitMicroUsd === null || state.percent === null) {
    return `<p class="small">AI this month (India time): ${e(spent)}. No AI ceiling: AI_MONTHLY_BUDGET_USD isn't set.</p>`;
  }
  const of = `${spent} of the ${usd(state.limitMicroUsd)} ceiling (${state.percent}%)`;
  if (state.reached) {
    return `<p class="error" role="status"><strong>AI ceiling reached:</strong> ${e(of)}. Until ${e(resumesText(state.resumesAt))}, AI on the free plan and reading handwriting are paused, and everyone else gets the fast model.</p>`;
  }
  if (state.percent >= 80) {
    return `<p class="error" role="status">AI this month (India time): ${e(of)}. At 100%, AI on the free plan and reading handwriting pause, and everyone else gets the fast model.</p>`;
  }
  return `<p class="small">AI this month (India time): ${e(of)}.</p>`;
}

const table = (head: string[], rows: string[][], empty: string) =>
  rows.length === 0
    ? `<p class="small">${e(empty)}</p>`
    : `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${e(h)}</th>`).join('')}</tr></thead><tbody>${rows
        .map((r) => `<tr>${r.map((cell) => `<td>${cell}</td>`).join('')}</tr>`)
        .join('')}</tbody></table></div>`;

/** A plan's terms as table cells (already escaped). */
const termCells = (p: PlanTerms) => [
  e(p.monthlyPaise === 0 ? '₹0' : rupeesText(p.monthlyPaise)),
  e(p.annualPaise === null ? '—' : rupeesText(p.annualPaise)),
  e(count(p.dailyCredits)),
  e(writesText(p.mcpWritesPerDay)),
  e(storageMbText(p.storageMb)),
  e(p.rolloverCap ? count(p.rolloverCap) : '—'),
  e(p.ads ? 'On' : 'Off'),
  e(featuresText(p.features)),
];
const TERM_HEADS = ['Monthly', 'Yearly', 'AI credits a day', 'Changes a day (ChatGPT, Claude)', 'Storage', 'Rollover', 'Ads', 'Features'];

function actionText(row: { action: string; details: Record<string, unknown> }): string {
  const d = row.details;
  const why = typeof d.note === 'string' ? ` — “${d.note}”` : '';
  if (row.action === 'publish_plan') return `Published ${d.plan} version ${d.version}${why}`;
  if (row.action === 'grant_plan') return `Gave ${d.planName ?? d.plan} ${d.days ? `for ${d.days} days` : 'until ended'}${why}`;
  if (row.action === 'end_subscription') return `Ended a ${SOURCE_LABELS[String(d.source)] ?? d.source} early${why}`;
  return `${row.action}${why}`;
}

const actionsTable = (rows: Awaited<ReturnType<typeof recentActions>>) =>
  table(
    ['When', 'Admin', 'Account', 'What'],
    rows.map((r) => [
      e(when(r.createdAt)),
      e(r.adminEmail),
      r.userId ? `<a href="/admin/users/${encodeURIComponent(r.userId)}">${e(r.userEmail ?? r.userId)}</a>` : '—',
      e(actionText(r)),
    ]),
    'Nothing yet.',
  );

function inputField(label: string, name: string, value: string, hint = '', attrs = ''): string {
  return `<label>${e(label)}<input name="${name}" value="${e(value)}" ${attrs}>${hint ? `<span class="small">${e(hint)}</span>` : ''}</label>`;
}

// --- the routes ----------------------------------------------------------------------------------

export function adminPages({ db, auth, env, ceiling = createCeiling(db, env.ai) }: { db: Db; auth: Auth; env: Env; ceiling?: Ceiling }) {
  const app = new Hono<Vars>();

  // Off without admins. Never cached, indexed or shown in a frame; scripts and forms only from here.
  app.use('*', async (c, next) => {
    if (env.admin.emails.length === 0) return c.notFound();
    await next();
    c.res.headers.set('Cache-Control', 'no-store');
    c.res.headers.set('X-Robots-Tag', 'noindex, nofollow');
    c.res.headers.set('X-Frame-Options', 'DENY');
    c.res.headers.set(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
  });

  /** Signed in as an admin, or sent to sign in; a form's token must be this session's. */
  async function guard(c: AdminContext, next: Next) {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.redirect('/admin/sign-in');
    if (!isAdmin(env, session.user)) {
      const body = `<div class="card"><p>${e(session.user.email)} can't open the admin pages. Sign out, then sign in with an admin account.</p>
        <p class="small">An admin's email is in ADMIN_EMAILS and has been verified.</p></div>`;
      return c.html(shell('Not an admin', { id: session.user.id, email: session.user.email }, body), 403);
    }
    const admin = { id: session.user.id, email: session.user.email };
    const token = formToken(env.secret, session.session.id);
    c.set('admin', admin);
    c.set('token', token);
    if (c.req.method === 'POST') {
      const form = (await c.req.parseBody({ all: true })) as FormFields;
      if (!sameToken(field(form, 'token'), token)) {
        return c.html(shell('This form has expired', admin, '<div class="card"><p>Go back, reload the page and try again.</p></div>'), 403);
      }
      c.set('form', form);
    }
    c.set('banner', ceilingBanner(await ceiling.state()));
    await next();
  }

  const tokenField = (c: AdminContext) => `<input type="hidden" name="token" value="${e(c.get('token'))}">`;

  app.get('/sign-in', async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (session && isAdmin(env, session.user)) return c.redirect('/admin');
    const providers = SOCIAL_PROVIDERS.filter((p) => env.social[p] !== undefined);
    const body = `
<h1>Admin sign-in</h1>
<form id="form" class="card" novalidate>
  ${providers.map((p) => `<button type="button" class="secondary" data-provider="${p}">Continue with ${PROVIDER_LABELS[p]}</button>`).join('\n')}
  ${providers.length ? '<div class="or">or use your email</div>' : ''}
  <label>Email <input name="email" type="email" autocomplete="email" required></label>
  ${passwordField('Password', 'password', 'current-password')}
  <div id="error" class="error" role="alert"></div>
  <button type="submit" class="primary">Sign in</button>
</form>`;
    const script = `<script>
${PASSWORD_TOGGLE_SCRIPT}
const form = document.getElementById('form');
const errorBox = document.getElementById('error');
async function post(path, body) {
  const res = await fetch('/api/auth' + path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || 'Could not sign in. Please try again.');
  return data;
}
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorBox.textContent = '';
  try { await post('/sign-in/email', { email: form.email.value.trim(), password: form.password.value }); location.href = '/admin'; }
  catch (e) { errorBox.textContent = e.message; }
});
for (const button of form.querySelectorAll('[data-provider]')) {
  button.addEventListener('click', async () => {
    try { const data = await post('/sign-in/social', { provider: button.dataset.provider, callbackURL: '/admin' }); if (data.url) location.href = data.url; }
    catch (e) { errorBox.textContent = e.message; }
  });
}
</script>`;
    return c.html(page('Admin sign-in', body, script));
  });

  // --- overview ----------------------------------------------------------------------------------

  app.get('/', guard, async (c) => {
    const now = new Date();
    const [plans, counts, accounts, subscribed, days, flagged, actions] = await Promise.all([
      currentPlans(db),
      subscriptionCounts(db, now),
      accountCount(db),
      subscribedCount(db, now),
      aiDays(db, env.ai.prices, 7, now),
      flaggedDays(db, 30, now),
      recentActions(db),
    ]);
    const onPlan = (id: PlanId) => {
      if (id === 'free') return `${count(Math.max(0, accounts - subscribed))} (everyone else)`;
      const rows = counts.filter((r) => r.plan === id);
      const of = (source: string) => rows.filter((r) => r.source === source).reduce((n, r) => n + r.count, 0);
      return Object.keys(SOURCE_COUNTS).filter((source) => of(source) > 0).map((source) => `${count(of(source))} ${SOURCE_COUNTS[source]}`).join(', ') || '0';
    };
    const body = `
<div class="card">
  <h2>Find an account</h2>
  <form method="get" action="/admin/users" class="row">
    <input name="email" type="email" required placeholder="their@email.com" aria-label="Email">
    <button type="submit" class="primary">Find</button>
  </form>
</div>
<div class="card">
  <h2>Plans</h2>
  <p class="small">${e(count(accounts))} accounts. Each plan's newest version: new subscriptions get it; ones already running keep theirs. Open a plan to change it.</p>
  ${table(
    ['Plan', 'Version', ...TERM_HEADS, 'On it now'],
    plans.map((p) => [`<a href="/admin/plans/${p.id}">${e(p.name)}</a>`, e(p.version), ...termCells(p), e(onPlan(p.id))]),
    'No plans.',
  )}
</div>
<div class="card">
  <h2>AI requests, last 7 days</h2>
  <p class="small">India days. Accounts, requests and credits: what students were charged for. Real cost: what every request really cost us, failed answers and profile-photo checks included, counted as the AI ceiling counts it, so this month's days add up to the spend above. Failed: the part of it that went on answers no one could use.</p>
  ${table(
    ['Day', 'Accounts', 'Requests', 'Credits', 'Real cost (US$)', 'Failed (US$)'],
    days.map((d) => [e(d.day), e(count(d.users)), e(count(d.requests)), e(count(d.credits)), e(usd(d.microUsd)), e(usd(d.failedMicroUsd))]),
    'No AI requests in the last 7 days.',
  )}
</div>
<div class="card">
  <h2>Flagged for review</h2>
  <p class="small">Days in the last 30 when an account's AI apps (ChatGPT, Claude) made over ${e(count(env.mcp.flagWritesPerDay))} changes (MCP_FLAG_WRITES_PER_DAY). Nothing was blocked.</p>
  ${table(
    ['Day', 'Account', 'Changes', 'Flagged'],
    flagged.map((f) => [e(f.day), `<a href="/admin/users/${encodeURIComponent(f.userId)}">${e(f.email)}</a>`, e(count(f.writes)), e(when(f.flaggedAt))]),
    'Nothing flagged.',
  )}
</div>
<div class="card">
  <h2>What admins did</h2>
  ${actionsTable(actions)}
</div>`;
    return c.html(shell('Admin', c.get('admin'), c.get('banner') + body));
  });

  // --- plans -------------------------------------------------------------------------------------

  async function planScreen(c: AdminContext, id: PlanId, { error = '', values }: { error?: string; values?: FormFields } = {}) {
    const now = new Date();
    const [history, counts, current] = await Promise.all([planHistory(db, id), subscriptionCounts(db, now), currentPlan(db, id)]);
    const v = (name: string, fallback: string) => (values ? field(values, name) : fallback);
    const checked = (name: string, value: string, fallback: boolean) =>
      (values ? (Array.isArray(values[name]) ? (values[name] as string[]) : [values[name]]).includes(value) : fallback) ? ' checked' : '';
    const who =
      id === 'free'
        ? 'Everyone on Free gets the new terms as soon as you publish them.'
        : `${id === TRIAL_PLAN ? 'Free trials and plans' : 'Plans'} given from now on get the new terms. Subscriptions already running keep the version they have.`;
    const inForce = (versionId: number) => {
      const rows = counts.filter((r) => r.versionId === versionId);
      return rows.length ? rows.map((r) => `${count(r.count)} ${SOURCE_COUNTS[r.source] ?? r.source}`).join(', ') : '—';
    };
    const published = c.req.query('published');
    const body = `
<div class="card">
  <h2>Publish version ${current.version + 1}</h2>
  <p class="small">${e(who)} Nothing is edited: version ${current.version} stays as it is.</p>
  <form method="post" action="/admin/plans/${id}">
    ${tokenField(c)}
    <input type="hidden" name="version" value="${current.version}">
    <div class="grid">
      ${inputField('Name', 'name', v('name', current.name), '', 'required maxlength="40"')}
      ${inputField('Monthly price (₹)', 'monthly', v('monthly', rupeesInput(current.monthlyPaise)), id === 'free' ? 'Free is ₹0.' : '', 'inputmode="decimal" required')}
      ${inputField('Yearly price (₹)', 'annual', v('annual', current.annualPaise === null ? '' : rupeesInput(current.annualPaise)), 'Blank: no yearly price.', 'inputmode="decimal"')}
      ${inputField('AI credits a day', 'dailyCredits', v('dailyCredits', String(current.dailyCredits)), '', 'inputmode="numeric" required')}
      ${inputField('Changes a day by ChatGPT or Claude', 'mcpWritesPerDay', v('mcpWritesPerDay', current.mcpWritesPerDay === null ? '' : String(current.mcpWritesPerDay)), 'Blank: no daily limit.', 'inputmode="numeric"')}
      ${inputField('Storage (MB)', 'storageMb', v('storageMb', String(current.storageMb)), '1 GB = 1024 MB.', 'inputmode="numeric" required')}
      ${inputField('Rollover cap (AI credits)', 'rolloverCap', v('rolloverCap', String(current.rolloverCap)), '0: unused credits don’t carry over.', 'inputmode="numeric"')}
    </div>
    <label class="check"><input type="checkbox" name="ads"${checked('ads', 'on', current.ads)}> Ads (only a setting: the app has no ads)</label>
    <fieldset class="card"><legend class="small">Features (nothing checks them yet)</legend>
      ${FEATURES.map((f) => `<label class="check"><input type="checkbox" name="features" value="${f}"${checked('features', f, current.features.includes(f))}> ${e(FEATURE_LABELS[f])}</label>`).join('')}
    </fieldset>
    <label>Note: why this change<textarea name="note" rows="2" maxlength="500" required>${e(values ? field(values, 'note') : '')}</textarea></label>
    <label class="check"><input type="checkbox" name="confirm" required> ${e(who)}</label>
    <button type="submit" class="primary">Publish version ${current.version + 1}</button>
  </form>
</div>
<div class="card">
  <h2>Versions</h2>
  ${table(
    ['Version', 'Published', 'By', 'Note', 'Name', ...TERM_HEADS, 'Running on it'],
    history.map((h) => [e(h.plan.version), e(when(h.createdAt)), e(h.createdBy), e(h.note ?? '—'), e(h.plan.name), ...termCells(h.plan), e(id === 'free' ? '—' : inForce(h.plan.versionId))]),
    'No versions.',
  )}
</div>`;
    return shell(`${current.name} plan`, c.get('admin'), c.get('banner') + body, published ? `Version ${published} published.` : '', error);
  }

  app.get('/plans/:id', guard, async (c) => {
    const id = (c.req.param('id') ?? '');
    if (!isPlanId(id)) return c.notFound();
    return c.html(await planScreen(c, id));
  });

  app.post('/plans/:id', guard, async (c) => {
    const id = (c.req.param('id') ?? '');
    if (!isPlanId(id)) return c.notFound();
    const form = c.get('form');
    const current = await currentPlan(db, id);
    // The form was made from one version: if someone published another meanwhile, look at it first.
    if (field(form, 'version') !== String(current.version)) {
      return c.html(await planScreen(c, id, { error: `Someone published version ${current.version} meanwhile. Check it, then try again.`, values: form }), 409);
    }
    const checked = planTermsFrom(form, id, current);
    if (!checked.ok) return c.html(await planScreen(c, id, { error: checked.error, values: form }), 400);
    const admin = c.get('admin');
    let published: Plan;
    try {
      published = await publishPlanVersion(db, id, checked.value.terms, { by: admin.email, note: checked.value.note });
    } catch (error) {
      const message = error instanceof PlanTermsError ? error.message : 'Someone else published a version at the same moment. Check it, then try again.';
      return c.html(await planScreen(c, id, { error: message, values: form }), error instanceof PlanTermsError ? 400 : 409);
    }
    const { id: _id, rank: _rank, version: _v, versionId: _vid, ...from } = current;
    await logAction(db, admin, 'publish_plan', null, { plan: id, version: published.version, from, to: checked.value.terms, note: checked.value.note });
    return c.redirect(`/admin/plans/${id}?published=${published.version}`, 303);
  });

  // --- accounts ----------------------------------------------------------------------------------

  app.get('/users', guard, async (c) => {
    const email = c.req.query('email')?.trim() ?? '';
    const found = email ? await accountByEmail(db, email) : null;
    if (found) return c.redirect(`/admin/users/${encodeURIComponent(found.id)}`);
    const body = `<div class="card"><p>${email ? `No account has the email ${e(email)}.` : 'Type an email to find an account.'}</p><p><a href="/admin">Back</a></p></div>`;
    return c.html(shell('Find an account', c.get('admin'), c.get('banner') + body), email ? 404 : 400);
  });

  async function userScreen(c: AdminContext, userId: string, { error = '', values }: { error?: string; values?: FormFields } = {}) {
    const account = await accountById(db, userId);
    if (!account) return null;
    const now = new Date();
    const [mine, balance, stored, writes, subs, actions] = await Promise.all([
      planOf(db, userId, now),
      balanceOf(db, userId, now),
      usedBytes(db, userId),
      writesToday(db, userId, now),
      allSubscriptions(db, userId),
      recentActions(db, { userId, limit: 50 }),
    ]);
    const at = now.getTime();
    const running = (s: (typeof subs)[number]) => !s.revokedAt && Date.parse(s.startsAt) <= at && (!s.endsAt || Date.parse(s.endsAt) > at);
    const status = (s: (typeof subs)[number]) =>
      s.revokedAt ? `Ended early ${when(s.revokedAt)}` : running(s) ? 'Running' : Date.parse(s.startsAt) > at ? 'Not started' : 'Ended';
    /** For a plan paid for through Google Play: whether it renews, and whether it was a tester's. */
    const how = (s: (typeof subs)[number]) => {
      const renews = s.purchase && running(s) ? (s.purchase.autoRenewing ? ', renews' : ", doesn't renew") : '';
      return `${SOURCE_LABELS[s.source] ?? s.source}${renews}${s.purchase?.testPurchase ? ' (test purchase, no money paid)' : ''}`;
    };
    const endForm = (s: (typeof subs)[number]) => {
      if (!running(s)) return '';
      if (s.source === 'play') return '<span class="small">Cancel or refund it in the Play Console.</span>';
      return `<form method="post" action="/admin/subscriptions/${encodeURIComponent(s.id)}/end" class="row">${tokenField(c)}
             <input name="note" required maxlength="500" placeholder="Why" aria-label="Why end it"><button type="submit" class="secondary">End now</button></form>`;
    };
    const v = (name: string) => (values ? e(field(values, name)) : '');
    const done = c.req.query('done');
    const body = `
<div class="card">
  <h2>${e(account.name)}</h2>
  <p>${e(account.email)} · ${account.emailVerified ? 'verified' : 'not verified'} · joined ${e(when(account.createdAt))}</p>
  <p class="small">Account id ${e(account.id)}</p>
</div>
<div class="card">
  <h2>Now: ${e(planLabel(mine.plan))}</h2>
  <p>${e(SOURCE_LABELS[mine.source] ?? mine.source)}${mine.endsAt ? `, until ${e(when(mine.endsAt))}` : ''}</p>
  ${table(
    ['Today', 'Used', 'Limit'],
    [
      ['AI credits', e(count(balance.used)), e(`${count(balance.plan.dailyCredits)}${balance.rollover !== null ? ` (+ ${count(balance.rollover)} carried over)` : ''}`)],
      ['File storage', e(sizeText(stored)), e(storageMbText(mine.plan.storageMb))],
      ['Changes by ChatGPT or Claude', e(count(writes)), e(writesText(mine.plan.mcpWritesPerDay))],
    ],
    '',
  )}
</div>
<div class="card">
  <h2>Give a plan</h2>
  <p class="small">From now, on the plan's newest version. They get the best plan they have in force; ending this one takes them back to the next best, else Free.</p>
  <form method="post" action="/admin/users/${encodeURIComponent(userId)}/grant">
    ${tokenField(c)}
    <div class="grid">
      <label>Plan<select name="plan" required>${PLAN_IDS.filter((p) => p !== 'free')
        .map((p) => `<option value="${p}"${values && field(values, 'plan') === p ? ' selected' : ''}>${e(p === 'pro_max' ? 'Pro Max' : p[0].toUpperCase() + p.slice(1))}</option>`)
        .join('')}</select></label>
      ${inputField('Days', 'days', values ? field(values, 'days') : '30', 'Blank: until it is ended.', 'inputmode="numeric"')}
    </div>
    <label>Note: why<textarea name="note" rows="2" maxlength="500" required>${v('note')}</textarea></label>
    <button type="submit" class="primary">Give plan</button>
  </form>
</div>
<div class="card">
  <h2>Subscriptions</h2>
  ${table(
    ['Plan', 'How', 'From', 'Until', 'Status', ''],
    subs.map((s) => [e(planLabel(s.plan)), e(how(s)), e(when(s.startsAt)), e(s.endsAt ? when(s.endsAt) : 'Until ended'), e(status(s)), endForm(s)]),
    'None: on Free.',
  )}
</div>
<div class="card">
  <h2>What admins did</h2>
  ${actionsTable(actions)}
</div>`;
    const notice = done === 'granted' ? 'The plan was given.' : done === 'ended' ? 'The subscription was ended.' : '';
    return shell(account.email, c.get('admin'), c.get('banner') + body, notice, error);
  }

  app.get('/users/:id', guard, async (c) => {
    const html = await userScreen(c, (c.req.param('id') ?? ''));
    return html === null ? c.notFound() : c.html(html);
  });

  app.post('/users/:id/grant', guard, async (c) => {
    const userId = (c.req.param('id') ?? '');
    if (!(await accountById(db, userId))) return c.notFound();
    const form = c.get('form');
    const checked = grantFrom(form);
    if (!checked.ok) return c.html((await userScreen(c, userId, { error: checked.error, values: form }))!, 400);
    const { plan, days, note } = checked.value;
    const startsAt = new Date();
    const endsAt = days === null ? null : new Date(startsAt.getTime() + days * 86_400_000);
    const given = await addSubscription(db, { userId, plan, source: 'grant', startsAt, endsAt });
    await logAction(db, c.get('admin'), 'grant_plan', userId, {
      subscription: given.id,
      plan,
      planName: given.plan.name,
      version: given.plan.version,
      days,
      endsAt: endsAt?.toISOString() ?? null,
      note,
    });
    return c.redirect(`/admin/users/${encodeURIComponent(userId)}?done=granted`, 303);
  });

  app.post('/subscriptions/:id/end', guard, async (c) => {
    const id = (c.req.param('id') ?? '');
    const userId = await subscriptionOwner(db, id);
    if (!userId) return c.notFound();
    const form = c.get('form');
    const checked = endFrom(form);
    if (!checked.ok) return c.html((await userScreen(c, userId, { error: checked.error }))!, 400);
    // Ended only here, Google would go on charging for it.
    if ((await allSubscriptions(db, userId)).some((s) => s.id === id && s.source === 'play')) {
      return c.html((await userScreen(c, userId, { error: 'That plan is paid for through Google Play. Cancel or refund it in the Play Console, and it ends here by itself.' }))!, 409);
    }
    const ended = await endSubscription(db, id);
    if (!ended) return c.html((await userScreen(c, userId, { error: 'That subscription had already ended.' }))!, 409);
    await logAction(db, c.get('admin'), 'end_subscription', userId, { subscription: id, source: ended.source, note: checked.value.note });
    return c.redirect(`/admin/users/${encodeURIComponent(userId)}?done=ended`, 303);
  });

  return app;
}
