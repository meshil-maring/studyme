import { createHmac, timingSafeEqual } from 'node:crypto';

import { Hono, type Context, type Next } from 'hono';

import { createCeiling, resumesText, type Ceiling, type CeilingState } from '../ai/ceiling.ts';
import { balanceOf } from '../ai/credits.ts';
import type { Auth } from '../auth/auth.ts';
import type { Db } from '../db/client.ts';
import { SOCIAL_PROVIDERS, type Env } from '../env.ts';
import { MB, sizeText, usedBytes } from '../files/quota.ts';
import { escapeHtml, PASSWORD_TOGGLE_SCRIPT, passwordField } from '../html.ts';
import { addedUsersOf, planHolderOf } from '../members/household.ts';
import { writesToday } from '../mcp/quota.ts';
import { givesText, lastDayText, offerLink } from '../offers/page.ts';
import { OFFER_BASE_PLANS, OFFER_PLANS, placesLeft, type Offer } from '../offers/rules.ts';
import { allOffers, createOffer, endOffer, OfferCodeTaken, offersOfSubscriptions } from '../offers/service.ts';
import { FEATURES, isPlanId, PLAN_IDS, TRIAL_PLAN, type PlanId, type PlanTerms } from '../plans/catalog.ts';
import { addSubscription, currentPlan, currentPlans, endSubscription, planOf, publishPlanVersion, PlanTermsError, type Plan } from '../plans/service.ts';
import { CHART_SCRIPT, columnChart, meter, share, tile } from './charts.ts';
import {
  accountByEmail,
  accountById,
  aiDays,
  allSubscriptions,
  flaggedDays,
  logAction,
  planHistory,
  recentActions,
  subscriptionCounts,
  subscriptionOwner,
  type Admin,
} from './data.ts';
import { endFrom, field, grantFrom, offerFrom, planTermsFrom, rupeesInput, rupeesText, type FormFields } from './forms.ts';
import { adminDocument, avatar, icon, LOGO } from './look.ts';
import { ServerTiming } from './timing.ts';
import {
  ACCOUNT_SORTS,
  accountList,
  accountUse,
  activity,
  activityByDay,
  adRewardDays,
  extraFiles,
  isAccountSort,
  isPlanKind,
  KEPT_TABLES,
  paidPlans,
  PLAN_KINDS,
  trials,
  useByPlan,
  type AccountRow,
  type PlanKind,
} from './stats.ts';

// The admin pages, at /admin (README.md "Admin"). Only accounts whose verified email is in ADMIN_EMAILS
// may open them; with none set they don't exist (404). Each shows this month's AI spend against the
// AI ceiling (src/ai/ceiling.ts) at the top. Server-rendered HTML in their own look (look.ts: the pages in a
// column on the left, light or dark as the computer is set); forms work without scripts, and small scripts only
// sign out and add the charts' readout (charts.ts):
//   /admin                       the dashboard (src/admin/stats.ts): accounts, how many are on each plan and
//                                how they got it, how much each plan uses, the last 30 days, free trials, paid
//                                plans, the most active accounts; then AI cost, plans, flagged accounts and
//                                what admins did
//   /admin/plans/:plan           a plan's versions, and publishing its next one
//   /admin/users                 every account with its plan and use: search, filter by plan, sort, pages;
//                                a whole email, searched for or as ?email=…, goes straight to that account
//   /admin/users/:id             an account: its plan, its use today and in the last 30 days, its subscriptions,
//                                giving it a plan and ending one early
//   /admin/offers                offers (src/offers): making one, every one with its places taken, ending one early
//   /admin/sign-in               signing in (Better Auth's own sign-in, as the AI app pages do)
// Every change is kept in admin_actions. Forms carry a token tied to the admin's session, so another
// site can't submit them. A plan's terms are never edited: each change is its next version, which
// subscriptions already running don't get (src/plans/service.ts).

type Vars = { Variables: { admin: Admin; token: string; form: FormFields; banner: string; timing: ServerTiming } };
type AdminContext = Context<Vars>;

const FEATURE_LABELS: Record<string, string> = {
  learning_paths: 'Learning paths',
  memories: 'Memories',
  advanced_reminders: 'Advanced reminders',
  advanced_ai: 'Advanced AI',
  themes: 'Themes',
  study_music: 'Study music',
  background_sounds: 'Background sounds',
};
const SOURCE_LABELS: Record<string, string> = {
  trial: 'Free trial',
  grant: 'Given by an admin',
  offer: 'From an offer',
  play: 'Paid through Google Play',
  test: 'Test purchase on Google Play (no money paid)',
  free: 'Free (no subscription)',
};
/** The same, after a number of accounts. */
const SOURCE_COUNTS: Record<string, string> = { trial: 'on a trial', grant: 'given', offer: 'from offers', play: 'paid' };
/** How an account has its plan, short, under the plan in a list of accounts. */
const KIND_SHORT: Record<PlanKind, string> = {
  trial: 'Free trial',
  grant: 'Given by an admin',
  offer: 'From an offer',
  play: 'Paying',
  test: 'Test purchase',
  free: 'No subscription',
};
/** The same, in the list's filter. */
const KIND_FILTER: Record<PlanKind, string> = {
  trial: 'On a free trial',
  grant: 'Given by an admin',
  offer: 'From an offer',
  play: 'Paying',
  test: 'On a test purchase',
  free: 'On Free (no subscription)',
};
const PROVIDER_LABELS: Record<string, string> = { google: 'Google', microsoft: 'Microsoft', facebook: 'Facebook' };
/** What an account keeps, by the app's table name (stats.ts KEPT_TABLES). */
const KEPT_LABELS: Record<(typeof KEPT_TABLES)[number], string> = {
  notes: 'Notes',
  folders: 'Folders',
  decks: 'Decks',
  cards: 'Cards',
  quizzes: 'Quizzes',
  learning_paths: 'Learning paths',
  reminders: 'Reminders and exams',
  ai_chats: 'AI chats',
};
/** Accounts on one page of the list. */
const PER_PAGE = 50;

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
const IST_DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
/** "9 Dec 2026", the day in India. */
const dayText = (at: string | Date | null | undefined) => (at ? IST_DAY.format(new Date(at)) : '—');
/** Text for a table cell that stays on one line (a date, a size), escaped. */
const oneLine = (text: string) => `<span class="nowrap">${e(text)}</span>`;
/** dayText for a table cell, on one line. */
const dayCell = (at: string | Date | null | undefined) => oneLine(dayText(at));
/** when() for a table cell: the day and the time each on one line, the time under the day where the column is narrow. */
const whenCell = (at: string | Date | null | undefined) => {
  const text = when(at);
  const comma = text.indexOf(', ');
  return comma < 0 ? oneLine(text) : `${oneLine(text.slice(0, comma + 1))} ${oneLine(text.slice(comma + 2))}`;
};
/** Words in a table cell that would be squeezed into a word a line where the table is wider than the screen. */
const prose = (text: string) => `<span class="prose">${e(text)}</span>`;
const SHORT_DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
/** An India day ('2026-12-09') as "9 Dec". */
const shortDay = (day: string) => SHORT_DAY.format(new Date(`${day}T00:00:00Z`));
const count = (n: number) => n.toLocaleString('en-IN');
/** "1 account", "3 accounts". */
const plural = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;
const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(micro < 1_000_000 ? 4 : 2)}`;
const storageMbText = (mb: number) => sizeText(mb * MB);
/** Bytes for people; nothing stored is "0 KB" (sizeText's least is 1 KB). */
const bytesText = (bytes: number) => (bytes > 0 ? sizeText(bytes) : '0 KB');
/** "40%" of a whole; "—" of nothing. */
const percent = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—');
const writesText = (n: number | null) => (n === null ? 'No daily limit' : count(n));
const featuresText = (features: string[]) => (features.length ? features.map((f) => FEATURE_LABELS[f] ?? f).join(', ') : '—');
const planLabel = (plan: Plan) => `${plan.name} v${plan.version}`;
/** A plan's name from its id, for links and menus ("Pro Max"). */
const planTitle = (id: PlanId) => (id === 'pro_max' ? 'Pro Max' : id[0].toUpperCase() + id.slice(1));

/** Which of the pages in the column on the left is open. */
type Where = 'overview' | 'accounts' | 'offers' | PlanId;

/** What a page shows around its own body. */
type Frame = {
  /** Over the heading: what the page belongs to, already escaped (it may be a link back). */
  eyebrow?: string;
  /** The heading, when it isn't the title. */
  heading?: string;
  /** A line under the heading. */
  lede?: string;
  where?: Where;
  /** The AI ceiling (ceilingStrip); a page made before it is known has none. */
  banner?: string;
  notice?: string;
  error?: string;
  /** The box for finding an account by the heading; the list of accounts has its own. */
  search?: boolean;
};

const SIGN_OUT_SCRIPT = `<script>
document.getElementById('sign-out').addEventListener('click', async () => {
  await fetch('/api/auth/sign-out', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
  location.href = '/admin/sign-in';
});
</script>`;

/** StudyMeAI's logo and name, with the Admin tag. */
const BRAND = `${LOGO}<span>StudyMeAI</span><span class="tag">Admin</span>`;

/** An admin page: the pages in a column on the left, who is signed in under them, then the heading, the AI ceiling and `body`. */
function shell(title: string, admin: Admin, body: string, frame: Frame = {}): string {
  const { eyebrow = 'Admin', heading = title, lede = '', where, banner = '', notice = '', error = '', search = true } = frame;
  const link = (href: string, label: string, mark: string, here: boolean) =>
    `<a href="${href}"${here ? ' aria-current="page"' : ''}>${mark}<span>${e(label)}</span></a>`;
  const side = `<aside class="side">
  <a class="brand" href="/admin">${BRAND}</a>
  <nav class="menu" aria-label="Admin pages">
    ${link('/admin', 'Overview', icon('overview'), where === 'overview')}
    ${link('/admin/users', 'Accounts', icon('accounts'), where === 'accounts')}
    ${link('/admin/offers', 'Offers', icon('tag'), where === 'offers')}
    <p class="menu-label">Plans</p>
    ${PLAN_IDS.map((id) => link(`/admin/plans/${id}`, planTitle(id), `<span class="dot ${id}" aria-hidden="true"></span>`, where === id)).join('\n    ')}
  </nav>
  <div class="me">${avatar('', admin.email)}<span class="me-who">Signed in as <strong>${e(admin.email)}</strong></span>
    <button type="button" id="sign-out">${icon('signOut')}Sign out</button></div>
</aside>`;
  const find = search
    ? `<form method="get" action="/admin/users" class="search" role="search">${icon('search')}
    <input name="q" type="search" required maxlength="200" placeholder="Find an account: email or name" aria-label="Find an account by email or name">
    <button type="submit" class="secondary">Find</button></form>`
    : '';
  const said = [
    notice ? `<p class="notice" role="status">${icon('check')}<span>${e(notice)}</span></p>` : '',
    error ? `<p class="error" role="alert">${icon('alert')}<span>${e(error)}</span></p>` : '',
  ].join('');
  return adminDocument(
    `${title} · Admin`,
    `<a class="skip" href="#main">Skip to the page</a>
<div class="app">
${side}
<main class="content" id="main"><div class="page">
<header class="head"><div class="titles">${eyebrow ? `<p class="eyebrow">${eyebrow}</p>` : ''}<h1>${e(heading)}</h1>${lede ? `<p class="lede">${e(lede)}</p>` : ''}</div>${find}</header>
${banner}${said}${body}
</div></main>
</div>
${SIGN_OUT_SCRIPT}${CHART_SCRIPT}`,
  );
}

/** For someone signed in who isn't an admin: who they are, and signing out. */
function outsiderPage(email: string): string {
  return adminDocument(
    'Not an admin',
    `<main class="auth-main">
  <div class="auth-brand">${BRAND}</div>
  <section class="card">
    <h1>Not an admin</h1>
    <p>${e(email)} can't open the admin pages. Sign out, then sign in with an admin account.</p>
    <p class="small">An admin's email is in ADMIN_EMAILS and has been verified.</p>
    <button type="button" class="primary" id="sign-out">${icon('signOut')}Sign out</button>
  </section>
</main>
${SIGN_OUT_SCRIPT}`,
    'auth',
  );
}

/** A card: its heading, a line about it (HTML, already escaped), then what it holds. */
const card = (heading: string, aboutHtml: string, content: string) =>
  `<section class="card"><div class="card-head"><h2>${e(heading)}</h2>${aboutHtml ? `<p class="small">${aboutHtml}</p>` : ''}</div>${content}</section>`;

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

/**
 * The AI ceiling at the top of each page: ceilingBanner's words, and a bar of the month's spend against the ceiling,
 * amber from 80% and red once it is reached (the words say so too).
 */
export function ceilingStrip(state: CeilingState): string {
  const words = `<div class="ceiling-text">${ceilingBanner(state)}</div>`;
  if (state.limitMicroUsd === null || state.percent === null) return `<div class="ceiling">${icon('gauge')}${words}</div>`;
  const level = state.reached ? ' bad' : state.percent >= 80 ? ' warn' : '';
  const bar = `<span class="track" aria-hidden="true"><span class="fill" style="width:${share(state.spentMicroUsd, state.limitMicroUsd)}"></span></span>`;
  return `<div class="ceiling${level}">${icon(level ? 'alert' : 'gauge')}${words}${bar}</div>`;
}

/**
 * A table of cells already escaped; the columns numbered in `numbers` are right-aligned figures. `kind`: 'nums' puts
 * every column but the first on the right; 'figures' shows one row of big numbers. Nothing to show: `empty`, if any.
 */
const table = (head: string[], rows: string[][], empty: string, numbers: number[] = [], kind: '' | 'nums' | 'figures' = '') => {
  const cls = (i: number) => (numbers.includes(i) ? ' class="num"' : '');
  if (rows.length === 0) return empty ? `<p class="small empty">${e(empty)}</p>` : '';
  return `<div class="scroll"><table${kind ? ` class="${kind}"` : ''}><thead><tr>${head.map((h, i) => `<th${cls(i)}>${e(h)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((cell, i) => `<td${cls(i)}>${cell}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div>`;
};

/** A plan's terms as table cells (already escaped). */
const termCells = (p: PlanTerms) => [
  e(p.monthlyPaise === 0 ? '₹0' : rupeesText(p.monthlyPaise)),
  e(p.annualPaise === null ? '—' : rupeesText(p.annualPaise)),
  e(count(p.dailyCredits)),
  e(writesText(p.mcpWritesPerDay)),
  oneLine(storageMbText(p.storageMb)),
  e(p.rolloverCap ? count(p.rolloverCap) : '—'),
  e(p.ads ? 'On' : 'Off'),
  e(count(p.maxUsers)),
  prose(featuresText(p.features)),
];
const TERM_HEADS = ['Monthly', 'Yearly', 'AI credits a day', 'Changes a day (ChatGPT, Claude)', 'Storage', 'Rollover', 'Ads', 'Users', 'Features'];

function actionText(row: { action: string; details: Record<string, unknown> }): string {
  const d = row.details;
  const why = typeof d.note === 'string' ? ` — “${d.note}”` : '';
  if (row.action === 'publish_plan') return `Published ${d.plan} version ${d.version}${why}`;
  if (row.action === 'grant_plan') return `Gave ${d.planName ?? d.plan} ${d.days ? `for ${d.days} days` : 'until ended'}${why}`;
  if (row.action === 'end_subscription') return `Ended a ${SOURCE_LABELS[String(d.source)] ?? d.source} early${why}`;
  if (row.action === 'create_offer') return `Made the offer “${d.title}”${why}`;
  if (row.action === 'end_offer') return `Ended the offer “${d.title}” early${why}`;
  return `${row.action}${why}`;
}

/** An account in a list: its first letter in a circle, its email linking to its page, and its name under it. */
const accountCell = (r: Pick<AccountRow, 'id' | 'email' | 'name'>) =>
  `<div class="who">${avatar(r.name, r.email)}<div><a href="/admin/users/${encodeURIComponent(r.id)}">${e(r.email)}</a><span class="small">${e(r.name)}</span></div></div>`;

/** A plan's dot: one blue, deeper from Starter to Pro Max; Free grey (look.ts). */
const planDot = (id: PlanId) => `<span class="dot ${e(id)}" aria-hidden="true"></span>`;

/** An account's plan in a list: its name and version, and how the account has it, until when. */
const planCell = (r: AccountRow) =>
  `<span class="plan">${planDot(r.plan)}${e(`${r.planName} v${r.planVersion}`)}</span><span class="small">${e(KIND_SHORT[r.kind])}${r.endsAt ? `, <span class="nowrap">until ${e(dayText(r.endsAt))}</span>` : ''}</span>`;

const actionsTable = (rows: Awaited<ReturnType<typeof recentActions>>) =>
  table(
    ['When', 'Admin', 'Account', 'What'],
    rows.map((r) => [
      whenCell(r.createdAt),
      e(r.adminEmail),
      r.userId ? `<a href="/admin/users/${encodeURIComponent(r.userId)}">${e(r.userEmail ?? r.userId)}</a>` : '—',
      prose(actionText(r)),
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
    const timing = new ServerTiming();
    c.set('timing', timing);
    await next();
    // Where a page's time went on the server, for an admin's developer tools (timing.ts); nobody else's.
    if (c.req.method === 'GET' && c.get('admin')) c.res.headers.set('Server-Timing', timing.header());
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
    const timing = c.get('timing');
    const session = await timing.measure('session', () => auth.api.getSession({ headers: c.req.raw.headers }));
    if (!session) return c.redirect('/admin/sign-in');
    if (!isAdmin(env, session.user)) return c.html(outsiderPage(session.user.email), 403);
    const admin = { id: session.user.id, email: session.user.email };
    const token = formToken(env.secret, session.session.id);
    c.set('admin', admin);
    c.set('token', token);
    if (c.req.method === 'POST') {
      const form = (await c.req.parseBody({ all: true })) as FormFields;
      if (!sameToken(field(form, 'token'), token)) {
        return c.html(shell('This form has expired', admin, '<section class="card"><p>Go back, reload the page and try again.</p></section>'), 403);
      }
      c.set('form', form);
    }
    c.set('banner', ceilingStrip(await timing.measure('ceiling', () => ceiling.state())));
    await next();
  }

  const tokenField = (c: AdminContext) => `<input type="hidden" name="token" value="${e(c.get('token'))}">`;
  /** A page's own database queries, timed for its Server-Timing header. */
  const data = <T>(c: AdminContext, work: () => Promise<T>) => c.get('timing').measure('data', work);

  app.get('/sign-in', async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (session && isAdmin(env, session.user)) return c.redirect('/admin');
    const providers = SOCIAL_PROVIDERS.filter((p) => env.social[p] !== undefined);
    const body = `
<main class="auth-main">
<div class="auth-brand">${BRAND}</div>
<form id="form" class="card" novalidate>
  <div class="card-head"><h1>Admin sign-in</h1><p class="small">Sign in with an admin account.</p></div>
  ${providers.map((p) => `<button type="button" class="secondary" data-provider="${p}">Continue with ${PROVIDER_LABELS[p]}</button>`).join('\n')}
  ${providers.length ? '<div class="or">or use your email</div>' : ''}
  <label>Email <input name="email" type="email" autocomplete="email" required></label>
  ${passwordField('Password', 'password', 'current-password')}
  <div id="error" class="error" role="alert"></div>
  <button type="submit" class="primary">Sign in</button>
</form>
</main>`;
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
    return c.html(adminDocument('Admin sign-in', body + script, 'auth'));
  });

  // --- overview ----------------------------------------------------------------------------------

  app.get('/', guard, async (c) => {
    const now = new Date();
    const [plans, act, uses, days, trial, paid, extra, top, aiWeek, flagged, actions, adWeek] = await data(c, () =>
      Promise.all([
        currentPlans(db),
        activity(db, now),
        useByPlan(db, env.ai.prices, now),
        activityByDay(db, now, 30),
        trials(db, now),
        paidPlans(db, now),
        extraFiles(db),
        accountList(db, { sort: 'ai', limit: 10 }, now),
        aiDays(db, env.ai.prices, 7, now),
        flaggedDays(db, 30, now),
        recentActions(db),
        adRewardDays(db, now, 7),
      ]),
    );
    const nameOf = (id: PlanId) => plans.find((p) => p.id === id)?.name ?? planTitle(id);
    const planLink = (id: PlanId) => `<span class="plan">${planDot(id)}<a href="/admin/plans/${id}">${e(nameOf(id))}</a></span>`;
    const onKind = (kind: PlanKind) => uses.reduce((n, u) => n + u.kinds[kind], 0);
    const billingOn = env.billing.play !== null;

    const payingLine = billingOn
      ? `${rupeesText(paid.monthlyValuePaise)} a month at list prices${paid.tests ? `; ${plural(paid.tests, 'test purchase', 'test purchases')}` : ''}`
      : 'Payments are off (BILLING_PLAY)';
    // Accounts and what they do first; then where those accounts are now, which adds up to them.
    const tiles = [
      tile('Accounts', count(act.accounts), `${count(act.new7)} new in the last 7 days`, icon('accounts')),
      tile('Active in the last 7 days', count(act.active7), `${count(act.active30)} in the last 30 days`, icon('activity')),
      tile(
        'AI credits used today',
        count(act.aiToday.credits),
        `${plural(act.aiToday.accounts, 'account', 'accounts')}, ${plural(act.aiToday.requests, 'answered request', 'answered requests')}`,
        icon('sparkles'),
      ),
      tile('Paying', count(paid.accounts), payingLine, icon('card')),
      tile('On a free trial', count(onKind('trial')), `${plural(trial.endingSoon, 'trial ends', 'trials end')} in the next 3 days`, icon('clock')),
      tile('Given a plan', count(onKind('grant')), 'by an admin', icon('gift')),
      tile('From an offer', count(onKind('offer')), 'free days taken', icon('tag')),
      tile('On Free', count(onKind('free')), 'no plan now', icon('user')),
    ].join('');

    const paidCell = (u: (typeof uses)[number]) =>
      e(u.plan === 'free' ? '—' : `${count(u.kinds.play)}${u.kinds.test ? ` + ${count(u.kinds.test)} test` : ''}`);
    const mix = table(
      ['Plan', 'Accounts', 'Share', 'Free trial', 'Given', 'Offer', 'Paid', 'Active, last 7 days'],
      uses.map((u) => [
        planLink(u.plan),
        meter(u.accounts, act.accounts, count(u.accounts)),
        e(percent(u.accounts, act.accounts)),
        e(u.plan === 'free' ? '—' : count(u.kinds.trial)),
        e(u.plan === 'free' ? '—' : count(u.kinds.grant)),
        e(u.plan === 'free' ? '—' : count(u.kinds.offer)),
        paidCell(u),
        e(count(u.active7)),
      ]),
      'No plans.',
      [2, 3, 4, 5, 6, 7],
    );
    const use = table(
      [
        'Plan',
        'AI credits today',
        'Out of AI credits today',
        'Used AI, last 7 days',
        'AI credits, last 30 days',
        'AI requests, last 30 days',
        'AI cost to us, last 30 days',
        "AI apps' changes, last 30 days",
        'Storage',
        '80% full or more',
      ],
      uses.map((u) => [
        planLink(u.plan),
        meter(u.creditsToday, u.allowanceToday, `${count(u.creditsToday)} of ${count(u.allowanceToday)}`),
        e(count(u.outToday)),
        e(count(u.aiAccounts7)),
        e(count(u.credits30)),
        e(count(u.requests30)),
        e(usd(u.costMicroUsd30)),
        e(count(u.changes30)),
        meter(u.storedBytes, u.allowedBytes, `${bytesText(u.storedBytes)} of ${bytesText(u.allowedBytes)}`),
        e(u.overStorage ? `${count(u.nearlyFull)} (${count(u.overStorage)} over)` : count(u.nearlyFull)),
      ]),
      'No plans.',
      [2, 3, 4, 5, 6, 7, 9],
    );
    const extraLine = extra.accounts
      ? `<p class="small">${e(plural(extra.accounts, 'account on Free still keeps', 'accounts on Free still keep'))} more than Free's storage after a paid plan: the first of their extra files can go from ${e(dayText(extra.firstDeleteAfter))}, after three warning emails.</p>`
      : '';

    const newest = [...days].reverse();
    const signUps = columnChart({
      title: 'New accounts a day',
      subtitle: `${count(days.reduce((n, d) => n + d.signUps, 0))} in the last 30 days.`,
      columns: days.map((d) => ({ label: shortDay(d.day), value: d.signUps, readout: plural(d.signUps, 'new account', 'new accounts') })),
      table: table(['Day', 'New accounts'], newest.map((d) => [e(d.day), e(count(d.signUps))]), '', [1]),
      empty: 'No new accounts in the last 30 days.',
    });
    const aiUsers = columnChart({
      title: 'Accounts that used AI a day',
      subtitle: `At most ${count(Math.max(0, ...days.map((d) => d.aiAccounts)))} in a day; ${plural(days.reduce((n, d) => n + d.aiCredits, 0), 'AI credit', 'AI credits')} in the last 30 days.`,
      columns: days.map((d) => ({ label: shortDay(d.day), value: d.aiAccounts, readout: plural(d.aiAccounts, 'account', 'accounts') })),
      table: table(
        ['Day', 'Accounts', 'AI requests', 'AI credits', "AI apps' changes"],
        newest.map((d) => [e(d.day), e(count(d.aiAccounts)), e(count(d.aiRequests)), e(count(d.aiCredits)), e(count(d.changes))]),
        '',
        [1, 2, 3, 4],
      ),
      empty: 'No AI use in the last 30 days.',
    });

    const trialTable = table(
      ['Running now', 'End in the next 3 days', 'Ended, last 30 days', 'Now paying', 'Given a plan', 'Took an offer', 'Test purchase', 'Back on Free'],
      [
        [
          e(count(trial.running)),
          e(count(trial.endingSoon)),
          e(count(trial.ended)),
          e(`${count(trial.endedNow.paid)} (${percent(trial.endedNow.paid, trial.ended)})`),
          e(count(trial.endedNow.given)),
          e(count(trial.endedNow.offer)),
          e(count(trial.endedNow.test)),
          e(count(trial.endedNow.free)),
        ],
      ],
      '',
      [],
      'figures',
    );
    const paidTable = table(
      ['Paying accounts', 'Monthly', 'Yearly', 'Renewing', 'Not renewing', 'Test purchases', 'A month at list prices'],
      [[e(count(paid.accounts)), e(count(paid.monthly)), e(count(paid.yearly)), e(count(paid.renewing)), e(count(paid.ending)), e(count(paid.tests)), e(rupeesText(paid.monthlyValuePaise))]],
      '',
      [],
      'figures',
    );
    const busiest = top.rows.filter((r) => r.credits30 > 0 || r.requests30 > 0);

    const busiestTable = table(
      ['Account', 'Plan', 'AI credits', 'AI requests', "AI apps' changes", 'Storage', 'Last seen'],
      busiest.map((r) => [
        accountCell(r),
        planCell(r),
        e(count(r.credits30)),
        e(count(r.requests30)),
        e(count(r.changes30)),
        e(bytesText(r.storedBytes)),
        dayCell(r.seenAt),
      ]),
      'No AI use in the last 30 days.',
      [2, 3, 4, 5],
    );
    const plansTable = table(
      ['Plan', 'Version', ...TERM_HEADS],
      plans.map((p) => [planLink(p.id), e(p.version), ...termCells(p)]),
      'No plans.',
    );
    const aiWeekTable = table(
      ['Day', 'Accounts', 'Requests', 'Credits', 'Real cost (US$)', 'Failed (US$)'],
      aiWeek.map((d) => [e(d.day), e(count(d.users)), e(count(d.requests)), e(count(d.credits)), e(usd(d.microUsd)), e(usd(d.failedMicroUsd))]),
      'No AI requests in the last 7 days.',
      [],
      'nums',
    );
    const adsTable = table(
      ['Day', 'Ads watched', 'Accounts', 'AI credits given'],
      adWeek.map((d) => [e(d.day), e(count(d.ads)), e(count(d.accounts)), e(count(d.credits))]),
      '',
      [],
      'nums',
    );
    const flaggedTable = table(
      ['Day', 'Account', 'Changes', 'Flagged'],
      flagged.map((f) => [e(f.day), `<a href="/admin/users/${encodeURIComponent(f.userId)}">${e(f.email)}</a>`, e(count(f.writes)), whenCell(f.flaggedAt)]),
      'Nothing flagged.',
    );

    const body = `
<div class="tiles lead">${tiles}</div>
${card(
  'Accounts on each plan',
  'Each account counts once, on the plan it has now: its best subscription in force, else Free. Active: the app used their sign-in (noted at most once a day) or an AI app worked in their account.',
  mix,
)}
${card(
  'How much each plan uses',
  "By the plan each account has now. Today and the last 7 and 30 days are India days. Out of AI credits: used all of today's. AI cost: what their requests really cost us, failed ones included, priced as the AI ceiling prices them (deleted accounts aren't in it). Storage: what they store of what their plans give them.",
  use + extraLine,
)}
${card('The last 30 days', '', `<div class="charts">${signUps}${aiUsers}</div>`)}
${card('Free trials', 'A trial ends when its days run out or an admin ends it. "Now" is the plan those accounts have today.', trialTable)}
${card(
  'Paid through Google Play',
  `${billingOn ? 'Payments are on.' : 'Payments are off (BILLING_PLAY), so nobody can buy a plan yet.'} List prices: the plan's monthly price, or a twelfth of its yearly one, before Google's fee and tax; the Play Console has what was really paid.`,
  paidTable,
)}
${card('Most AI use, last 30 days', '', `${busiestTable}<p class="small"><a href="/admin/users?sort=ai">Every account by AI use</a></p>`)}
${card('Plans', "Each plan's newest version: new subscriptions get it; ones already running keep theirs. Open a plan to change it.", plansTable)}
${card(
  'AI requests, last 7 days',
  "India days. Accounts, requests and credits: what students were charged for. Real cost: what every request really cost us, failed answers and profile-photo checks included, counted as the AI ceiling counts it, so this month's days add up to the spend above. Failed: the part of it that went on answers no one could use.",
  aiWeekTable,
)}
${card(
  'Ads for AI credits, last 7 days',
  `India days. Rewarded ads watched to the end on a plan with ads, as Google told the server (src/ads): ${e(plural(env.ads.rewardCredits, 'AI credit', 'AI credits'))} each, at most ${e(count(env.ads.rewardsPerDay))} a day per account (ADS_REWARDS_PER_DAY). Break ads show at most every ${e(count(env.ads.breakMinutes))} minutes (ADS_BREAK_MINUTES) and aren't counted.`,
  adsTable,
)}
${card(
  'Flagged for review',
  `Days in the last 30 when an account's AI apps (ChatGPT, Claude) made over ${e(count(env.mcp.flagWritesPerDay))} changes (MCP_FLAG_WRITES_PER_DAY). Nothing was blocked.`,
  flaggedTable,
)}
${card('What admins did', '', actionsTable(actions))}`;
    return c.html(
      shell('Overview', c.get('admin'), body, {
        where: 'overview',
        lede: `Who is on each plan, and how much they use, as of ${when(now)}.`,
        banner: c.get('banner'),
      }),
    );
  });

  // --- plans -------------------------------------------------------------------------------------

  async function planScreen(c: AdminContext, id: PlanId, { error = '', values }: { error?: string; values?: FormFields } = {}) {
    const now = new Date();
    const [history, counts, current] = await data(c, () => Promise.all([planHistory(db, id), subscriptionCounts(db, now), currentPlan(db, id)]));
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
<section class="card">
  <div class="card-head"><h2>Publish version ${current.version + 1}</h2>
  <p class="small">${e(who)} Nothing is edited: version ${current.version} stays as it is.</p></div>
  <form method="post" action="/admin/plans/${id}" class="stack">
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
      ${inputField('Users', 'maxUsers', v('maxUsers', String(current.maxUsers)), 'The main account included. 1: no added users.', 'inputmode="numeric" required')}
    </div>
    <label class="check"><input type="checkbox" name="ads"${checked('ads', 'on', current.ads)}> Ads (only a setting: the app has no ads)</label>
    <fieldset class="group"><legend>Features (nothing checks them yet)</legend>
      ${FEATURES.map((f) => `<label class="check"><input type="checkbox" name="features" value="${f}"${checked('features', f, current.features.includes(f))}> ${e(FEATURE_LABELS[f])}</label>`).join('')}
    </fieldset>
    <label>Note: why this change<textarea name="note" rows="2" maxlength="500" required>${e(values ? field(values, 'note') : '')}</textarea></label>
    <label class="check"><input type="checkbox" name="confirm" required> ${e(who)}</label>
    <button type="submit" class="primary">Publish version ${current.version + 1}</button>
  </form>
</section>
${card(
  'Versions',
  '',
  table(
    ['Version', 'Published', 'Note', ...TERM_HEADS, 'Running on it'],
    history.map((h) => [
      `${e(h.plan.version)}<span class="small">${e(h.plan.name)}</span>`,
      `${whenCell(h.createdAt)}<span class="small">${e(h.createdBy)}</span>`,
      prose(h.note ?? '—'),
      ...termCells(h.plan),
      e(id === 'free' ? '—' : inForce(h.plan.versionId)),
    ]),
    'No versions.',
  ),
)}`;
    const price = current.monthlyPaise === 0 ? '₹0' : rupeesText(current.monthlyPaise);
    return shell(`${current.name} plan`, c.get('admin'), body, {
      where: id,
      eyebrow: 'Plans',
      lede: `Now on version ${current.version}: ${price} a month, ${plural(current.dailyCredits, 'AI credit', 'AI credits')} a day, ${storageMbText(current.storageMb)} of storage.`,
      banner: c.get('banner'),
      notice: published ? `Version ${published} published.` : '',
      error,
    });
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
    // An exact email (a link, or the form before there was a list) goes straight to the account.
    const email = c.req.query('email')?.trim() ?? '';
    if (email) {
      const found = await data(c, () => accountByEmail(db, email));
      if (found) return c.redirect(`/admin/users/${encodeURIComponent(found.id)}`);
      const body = `<section class="card"><p>No account has the email ${e(email)}.</p><p><a href="/admin/users">All accounts</a></p></section>`;
      return c.html(shell('Find an account', c.get('admin'), body, { where: 'accounts', banner: c.get('banner') }), 404);
    }
    const now = new Date();
    const q = (c.req.query('q') ?? '').trim().slice(0, 200);
    // So does a whole email typed into the search; part of one lists the accounts that have it.
    if (q.includes('@')) {
      const found = await data(c, () => accountByEmail(db, q));
      if (found) return c.redirect(`/admin/users/${encodeURIComponent(found.id)}`);
    }
    const asked = { plan: c.req.query('plan'), kind: c.req.query('kind'), sort: c.req.query('sort') };
    const plan = isPlanId(asked.plan) ? asked.plan : null;
    const kind = isPlanKind(asked.kind) ? asked.kind : null;
    const sort = isAccountSort(asked.sort) ? asked.sort : 'joined';
    const pageNo = Math.min(Math.max(Number.parseInt(c.req.query('page') ?? '1', 10) || 1, 1), 100_000);
    const { rows, total } = await data(c, () => accountList(db, { q, plan, kind, sort, offset: (pageNo - 1) * PER_PAGE, limit: PER_PAGE }, now));

    /** This list's address, with `page` changed. */
    const link = (pageTo: number) => {
      const params = new URLSearchParams();
      for (const [name, value] of Object.entries({ q, plan: plan ?? '', kind: kind ?? '', sort: sort === 'joined' ? '' : sort })) if (value) params.set(name, value);
      if (pageTo > 1) params.set('page', String(pageTo));
      return `/admin/users${params.size ? `?${params}` : ''}`;
    };
    const option = (value: string, label: string, selected: boolean) => `<option value="${e(value)}"${selected ? ' selected' : ''}>${e(label)}</option>`;
    const first = (pageNo - 1) * PER_PAGE + 1;
    const shown =
      rows.length > 0
        ? `${count(first)}–${count(first + rows.length - 1)} of ${plural(total, 'account', 'accounts')}.`
        : pageNo > 1
          ? `Nothing on page ${count(pageNo)}.`
          : 'No accounts match.';
    const pages = [
      pageNo > 1 ? `<a href="${e(link(pageNo - 1))}">Previous</a>` : '',
      rows.length > 0 && first + rows.length - 1 < total ? `<a href="${e(link(pageNo + 1))}">Next</a>` : '',
      rows.length === 0 && pageNo > 1 ? `<a href="${e(link(1))}">First page</a>` : '',
    ].join('');
    const body = `
<section class="card">
  <form method="get" action="/admin/users" class="filters">
    <label>Email or name<input name="q" type="search" maxlength="200" value="${e(q)}" placeholder="All accounts"></label>
    <label>Plan<select name="plan">${option('', 'Every plan', !plan)}${PLAN_IDS.map((id) => option(id, planTitle(id), id === plan)).join('')}</select></label>
    <label>How<select name="kind">${option('', 'Any way', !kind)}${PLAN_KINDS.map((k) => option(k, KIND_FILTER[k], k === kind)).join('')}</select></label>
    <label>Sort<select name="sort">${Object.entries(ACCOUNT_SORTS).map(([value, label]) => option(value, label, value === sort)).join('')}</select></label>
    <button type="submit" class="primary">Show</button>
  </form>
</section>
<section class="card">
  <div class="card-head"><h2>${e(shown)}</h2>
  <p class="small">Plan: the one each account has now. Today and the last 30 days are India days. Last seen: the app used their sign-in (noted at most once a day) or an AI app worked in their account.</p></div>
  ${table(
    ['Account', 'Joined', 'Plan', 'Last seen', 'AI credits today', 'AI credits, 30 days', 'AI requests, 30 days', "AI apps' changes, 30 days", 'Storage'],
    rows.map((r) => [
      accountCell(r),
      dayCell(r.joinedAt),
      planCell(r),
      dayCell(r.seenAt),
      e(`${count(r.creditsToday)} of ${count(r.dailyCredits)}`),
      e(count(r.credits30)),
      e(count(r.requests30)),
      e(count(r.changes30)),
      meter(r.storedBytes, r.storageMb * MB, `${bytesText(r.storedBytes)} of ${storageMbText(r.storageMb)}`),
    ]),
    '',
    [4, 5, 6, 7],
  )}
  ${pages ? `<nav class="pages" aria-label="Pages">${pages}</nav>` : ''}
</section>`;
    return c.html(
      shell('Accounts', c.get('admin'), body, {
        where: 'accounts',
        lede: 'Every account, with its plan now and how much it uses.',
        banner: c.get('banner'),
        search: false,
      }),
    );
  });

  async function userScreen(c: AdminContext, userId: string, { error = '', values }: { error?: string; values?: FormFields } = {}) {
    const account = await data(c, () => accountById(db, userId));
    if (!account) return null;
    // Users on one plan (src/members): the main account this user was added by, or the users this account added.
    const holderId = await data(c, () => planHolderOf(db, userId));
    const mainAccount = holderId === userId ? null : await data(c, () => accountById(db, holderId));
    const addedUsers = holderId === userId
      ? await data(c, async () => Promise.all((await addedUsersOf(db, userId)).map(async (u) => ({ ...u, account: await accountById(db, u.id) }))))
      : [];
    const now = new Date();
    const [mine, balance, stored, writes, subs, actions, use] = await data(c, () =>
      Promise.all([
        planOf(db, userId, now),
        balanceOf(db, userId, now),
        usedBytes(db, userId),
        writesToday(db, userId, now),
        allSubscriptions(db, userId),
        recentActions(db, { userId, limit: 50 }),
        accountUse(db, env.ai.prices, userId, now),
      ]),
    );
    const fromOffers = await data(c, () => offersOfSubscriptions(db, subs.filter((s) => s.source === 'offer').map((s) => s.id)));
    const at = now.getTime();
    /** How the account has its plan now, a licence tester's purchase told apart from a paid one. */
    const nowSource = mine.source === 'play' && subs.some((s) => s.id === mine.subscriptionId && s.purchase?.testPurchase) ? 'test' : mine.source;
    const running = (s: (typeof subs)[number]) => !s.revokedAt && Date.parse(s.startsAt) <= at && (!s.endsAt || Date.parse(s.endsAt) > at);
    /** Whether a subscription is running, as a badge; ended early says when under it. */
    const status = (s: (typeof subs)[number]) =>
      s.revokedAt
        ? `<span class="badge bad">Ended early</span><span class="small nowrap">${e(when(s.revokedAt))}</span>`
        : running(s)
          ? '<span class="badge good">Running</span>'
          : Date.parse(s.startsAt) > at
            ? '<span class="badge info">Not started</span>'
            : '<span class="badge">Ended</span>';
    /** For a plan paid for through Google Play: whether it renews, and whether it was a tester's. */
    const how = (s: (typeof subs)[number]) => {
      const offer = fromOffers.get(s.id);
      if (offer) return `From the offer “${offer.title}”`;
      const renews = s.purchase && running(s) ? (s.purchase.autoRenewing ? ', renews' : ", doesn't renew") : '';
      return `${SOURCE_LABELS[s.source] ?? s.source}${renews}${s.purchase?.testPurchase ? ' (test purchase, no money paid)' : ''}`;
    };
    const endForm = (s: (typeof subs)[number]) => {
      if (!running(s)) return '';
      if (s.source === 'play') return '<span class="small prose">Cancel or refund it in the Play Console.</span>';
      return `<form method="post" action="/admin/subscriptions/${encodeURIComponent(s.id)}/end" class="row">${tokenField(c)}
             <input name="note" required maxlength="500" placeholder="Why" aria-label="Why end it"><button type="submit" class="secondary">End now</button></form>`;
    };
    const v = (name: string) => (values ? e(field(values, name)) : '');
    const done = c.req.query('done');
    /** How much of today's allowance is used, as a bar; nothing when there is no limit. */
    const usedBar = (used: number, limit: number | null) => (limit === null ? '' : meter(used, limit, percent(used, limit)));
    const credits = balance.plan.dailyCredits + balance.bonus + (balance.rollover ?? 0);
    const allowed = mine.plan.storageMb * MB;
    const verified = account.emailVerified ? '<span class="badge good">verified</span>' : '<span class="badge warn">not verified</span>';
    const body = `
<section class="card profile">
  ${avatar(account.name, account.email, 'lg')}
  <div class="profile-main">
    <h2>${e(account.name)}</h2>
    <p class="facts"><span>${e(account.email)}</span>${verified}<span>joined ${e(when(account.createdAt))}</span></p>
    <p class="small">Account id <code>${e(account.id)}</code></p>
    ${
      mainAccount
        ? `<p class="small prose">Added by <a href="/admin/users/${encodeURIComponent(mainAccount.id)}">${e(mainAccount.email)}</a> to their plan: it has no email or password of its own, and uses that account's plan, AI credits and storage.</p>`
        : addedUsers.length > 0
          ? `<p class="small prose">Users added to this plan: ${addedUsers
              .map((u) => (u.account ? `<a href="/admin/users/${encodeURIComponent(u.id)}">${e(u.account.name)}</a>` : e(u.id)))
              .join(', ')}. They share its plan, AI credits and storage.</p>`
          : ''
    }
  </div>
</section>
<div class="split">
<section class="card">
  <div class="card-head"><h2>Now: ${e(planLabel(mine.plan))}</h2>
  <p>${e(SOURCE_LABELS[nowSource] ?? nowSource)}${mine.endsAt ? `, until ${e(when(mine.endsAt))}` : ''}</p></div>
  ${table(
    ['Today', 'Used', 'Limit', 'Of the limit'],
    [
      ['AI credits', e(count(balance.used)), e(`${count(balance.plan.dailyCredits)}${balance.bonus > 0 ? ` (+ ${count(balance.bonus)} from ads)` : ''}${balance.rollover !== null ? ` (+ ${count(balance.rollover)} carried over)` : ''}`), usedBar(balance.used, credits)],
      ['File storage', oneLine(sizeText(stored)), oneLine(storageMbText(mine.plan.storageMb)), usedBar(stored, allowed)],
      ['Changes by ChatGPT or Claude', e(count(writes)), e(writesText(mine.plan.mcpWritesPerDay)), usedBar(writes, mine.plan.mcpWritesPerDay)],
    ],
    '',
  )}
</section>
${mainAccount ? `<section class="card">
  <div class="card-head"><h2>Give a plan</h2>
  <p class="small prose">This user has the plan of the account that added it. Give a plan to <a href="/admin/users/${encodeURIComponent(mainAccount.id)}">${e(mainAccount.email)}</a> instead.</p></div>
</section>` : `<section class="card">
  <div class="card-head"><h2>Give a plan</h2>
  <p class="small">From now, on the plan's newest version. They get the best plan they have in force; ending this one takes them back to the next best, else Free.</p></div>
  <form method="post" action="/admin/users/${encodeURIComponent(userId)}/grant" class="stack">
    ${tokenField(c)}
    <div class="grid">
      <label>Plan<select name="plan" required>${PLAN_IDS.filter((p) => p !== 'free')
        .map((p) => `<option value="${p}"${values && field(values, 'plan') === p ? ' selected' : ''}>${e(planTitle(p))}</option>`)
        .join('')}</select></label>
      ${inputField('Days', 'days', values ? field(values, 'days') : '30', 'Blank: until it is ended.', 'inputmode="numeric"')}
    </div>
    <label>Note: why<textarea name="note" rows="2" maxlength="500" required>${v('note')}</textarea></label>
    <button type="submit" class="primary">Give plan</button>
  </form>
</section>`}
</div>
<section class="card">
  <div class="card-head"><h2>Use</h2>
  <p class="small">${e(
    [
      use.seenAt ? `Last seen ${when(use.seenAt)}` : 'Not seen lately',
      `signed in on ${plural(use.signedIn, 'device or browser', 'devices or browsers')}`,
      `${plural(use.aiApps, 'AI app', 'AI apps')} (ChatGPT, Claude) connected`,
    ].join(' · '),
  )}. Last seen: the app used their sign-in (noted at most once a day) or an AI app worked in their account.</p></div>
  <div class="tiles">
    ${tile('AI credits, last 30 days', count(use.credits30), `${plural(use.requests30, 'answered request', 'answered requests')}, ${count(use.failed30)} failed`, icon('sparkles'))}
    ${tile('AI cost to us, last 30 days', usd(use.costMicroUsd30), 'failed answers included', icon('coin'))}
    ${tile("AI apps' changes, last 30 days", count(use.changes30), 'made through ChatGPT or Claude', icon('edit'))}
    ${tile('Storage', bytesText(use.storedBytes), plural(use.files, 'file', 'files'), icon('storage'))}
  </div>
  <h3>What they keep</h3>
  <p class="small">${e(
    [...KEPT_TABLES.map((t) => `${KEPT_LABELS[t]} ${count(use.kept[t])}`), `Handwriting imports ${count(use.imports)}`].join(' · '),
  )}. Counts only: nothing they wrote is shown here.</p>
  <details><summary>Day by day, last 30 days (${e(plural(use.days.length, 'day', 'days'))} with use)</summary>
  ${table(
    ['Day', 'AI credits', 'AI requests', "AI apps' changes"],
    use.days.map((d) => [e(d.day), e(count(d.credits)), e(count(d.requests)), e(count(d.changes))]),
    'No AI or AI app use in the last 30 days.',
    [1, 2, 3],
  )}
  </details>
</section>
${card(
  'Subscriptions',
  '',
  table(
    ['Plan', 'How', 'From', 'Until', 'Status', 'End it'],
    subs.map((s) => [
      `<span class="plan">${planDot(s.plan.id)}${e(planLabel(s.plan))}</span>`,
      prose(how(s)),
      whenCell(s.startsAt),
      s.endsAt ? whenCell(s.endsAt) : e('Until ended'),
      status(s),
      endForm(s),
    ]),
    'None: on Free.',
  ),
)}
${card('What admins did', '', actionsTable(actions))}`;
    const notice = done === 'granted' ? 'The plan was given.' : done === 'ended' ? 'The subscription was ended.' : '';
    return shell(account.email, c.get('admin'), body, {
      where: 'accounts',
      eyebrow: `<a href="/admin/users">${icon('back')}Accounts</a>`,
      banner: c.get('banner'),
      notice,
      error,
    });
  }

  app.get('/users/:id', guard, async (c) => {
    const html = await userScreen(c, (c.req.param('id') ?? ''));
    return html === null ? c.notFound() : c.html(html);
  });

  app.post('/users/:id/grant', guard, async (c) => {
    const userId = (c.req.param('id') ?? '');
    if (!(await accountById(db, userId))) return c.notFound();
    const form = c.get('form');
    // A user another account added has that account's plan (src/members): its own would never count.
    if ((await planHolderOf(db, userId)) !== userId) {
      return c.html((await userScreen(c, userId, { error: 'This user has the plan of the account that added it: give the plan to that account.' }))!, 409);
    }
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

  // --- offers ------------------------------------------------------------------------------------

  /** An offer's state now, as a badge; ended early says when under it. */
  const offerStatus = (o: Offer, now: Date) => {
    if (o.endedAt) return `<span class="badge bad">Ended early</span><span class="small nowrap">${e(when(o.endedAt))}</span>`;
    if (o.endsAt && Date.parse(o.endsAt) <= now.getTime()) return '<span class="badge">Ended</span>';
    if (Date.parse(o.startsAt) > now.getTime()) return '<span class="badge info">Not started</span>';
    if (placesLeft(o) === 0) return '<span class="badge warn">Full</span>';
    return '<span class="badge good">Running</span>';
  };

  async function offersScreen(c: AdminContext, { error = '', values }: { error?: string; values?: FormFields } = {}) {
    const now = new Date();
    const [offers, plans] = await data(c, () => Promise.all([allOffers(db), currentPlans(db)]));
    const nameOf = (id: string) => plans.find((p) => p.id === id)?.name ?? id;
    const v = (name: string, fallback = '') => e(values ? field(values, name) : fallback);
    const picked = (name: string, value: string, fallback: boolean) => ((values ? field(values, name) === value : fallback) ? ' checked' : '');
    const chosen = (name: string, value: string, fallback: boolean) => ((values ? field(values, name) === value : fallback) ? ' selected' : '');
    const billingOn = env.billing.play !== null;
    const running = (o: Offer) => !o.endedAt && (!o.endsAt || Date.parse(o.endsAt) > now.getTime());
    const offerCell = (o: Offer) =>
      `<strong>${e(o.title)}</strong>${o.details ? `<span class="small prose">${e(o.details)}</span>` : ''}${
        o.code ? `<span class="small">Link: <code>${e(offerLink(env.baseURL, o.code))}</code></span>` : ''
      }`;
    const givesCell = (o: Offer) =>
      prose(o.gives === 'days' ? givesText(o, nameOf(o.plan)) : `${nameOf(o.plan)} for less: Google Play offer ${o.playOfferId ?? '?'} on the ${o.playBasePlan ?? '?'} base plan`);
    const whoCell = (o: Offer & { unlocked: number }) => {
      const rules = [
        o.newBuyersOnly ? 'Accounts that never bought a plan' : '',
        o.code ? `Code ${o.code}: ${plural(o.unlocked, 'account', 'accounts')} opened it` : '',
        o.sharePercent < 100 ? `${o.sharePercent}% of accounts` : '',
      ].filter(Boolean);
      return prose(rules.length ? rules.join('; ') : 'Every account');
    };
    const periodCell = (o: Offer) =>
      `${oneLine(`From ${dayText(o.startsAt)}`)} ${oneLine(o.endsAt ? `to ${lastDayText(o.endsAt)}` : 'until ended')}`;
    const endForm = (o: Offer) =>
      running(o)
        ? `<form method="post" action="/admin/offers/${encodeURIComponent(o.id)}/end" class="row">${tokenField(c)}
             <input name="note" required maxlength="500" placeholder="Why" aria-label="Why end it"><button type="submit" class="secondary">End now</button></form>`
        : '';
    const done = c.req.query('done');
    const body = `
<section class="card">
  <div class="card-head"><h2>New offer</h2>
  <p class="small prose">Main accounts see it on Plans in the app while it runs; users they added share their plan. Nothing about an offer can be changed once made: end it and make another.</p></div>
  <form method="post" action="/admin/offers" class="stack">
    ${tokenField(c)}
    <div class="grid">
      ${inputField('Name students see', 'title', values ? field(values, 'title') : '', 'Up to 60 characters, like “Diwali offer”.', 'required maxlength="60"')}
      <label>Plan<select name="plan" required>${OFFER_PLANS.map((p) => `<option value="${p}"${chosen('plan', p, p === 'plus')}>${e(nameOf(p))}</option>`).join('')}</select></label>
    </div>
    ${inputField('A line about it (optional)', 'details', values ? field(values, 'details') : '', 'Up to 200 characters.', 'maxlength="200"')}
    <fieldset class="group"><legend>It gives</legend>
      <label class="check"><input type="radio" name="gives" value="days"${picked('gives', 'days', true)}> The plan free for some days</label>
      ${inputField('Days free', 'days', values ? field(values, 'days') : '7', 'From the moment they take it.', 'inputmode="numeric"')}
      <label class="check"><input type="radio" name="gives" value="play"${picked('gives', 'play', false)}> The plan for less: a Google Play offer</label>
      <label>Base plan<select name="playBasePlan">${OFFER_BASE_PLANS.map((b) => `<option value="${b}"${chosen('playBasePlan', b, b === 'monthly')}>${e(b === 'monthly' ? 'Monthly' : 'Yearly')}</option>`).join('')}</select></label>
      ${inputField('Offer id in the Play Console', 'playOfferId', values ? field(values, 'playOfferId') : '', 'Make it there first, eligibility “Developer determined”: its price comes from Google Play.', 'maxlength="63"')}
    </fieldset>
    ${billingOn ? '' : '<p class="small">Google Play billing is off (BILLING_PLAY): an offer of a lower price is shown to nobody until it is on.</p>'}
    <fieldset class="group"><legend>Who sees it</legend>
      <label class="check"><input type="checkbox" name="newBuyersOnly"${values ? (field(values, 'newBuyersOnly') === 'on' ? ' checked' : '') : ''}> Only accounts that have never bought a plan (a first purchase)</label>
      ${inputField('Code', 'code', values ? field(values, 'code') : '', 'Blank: no code. With one, only accounts that open its link or type it see it. A code is never used again.', 'maxlength="32" autocapitalize="characters"')}
      ${inputField('Share of accounts (%)', 'sharePercent', values ? field(values, 'sharePercent') : '', 'Blank: every account. 20: one account in five, always the same ones.', 'inputmode="numeric"')}
      ${inputField('Places', 'places', values ? field(values, 'places') : '', 'Blank: no limit. It closes when this many have taken it.', 'inputmode="numeric"')}
    </fieldset>
    <div class="grid">
      ${inputField('Starts on', 'startsOn', values ? field(values, 'startsOn') : '', 'India time. Blank: now.', 'type="date"')}
      ${inputField('Last day', 'endsOn', values ? field(values, 'endsOn') : '', 'It ends as this day does, India time. Blank: until it is ended.', 'type="date"')}
    </div>
    <label>Note: why<textarea name="note" rows="2" maxlength="500" required>${v('note')}</textarea></label>
    <button type="submit" class="primary">Make offer</button>
  </form>
</section>
${card(
  'Offers',
  'Newest first. Places: accounts that took it, free days or bought with it.',
  table(
    ['Offer', 'Gives', 'Who sees it', 'When (India time)', 'Places', 'Status', 'End it'],
    offers.map((o) => [
      offerCell(o),
      givesCell(o),
      whoCell(o),
      periodCell(o),
      e(o.places === null ? `${count(o.taken)} taken, no limit` : `${count(o.taken)} of ${count(o.places)}`),
      offerStatus(o, now),
      endForm(o),
    ]),
    'No offers yet.',
  ),
)}`;
    return shell('Offers', c.get('admin'), body, {
      where: 'offers',
      lede: 'A plan free for some days, or for less through Google Play, for the accounts each offer is for.',
      banner: c.get('banner'),
      notice: done === 'made' ? 'The offer was made.' : done === 'ended' ? 'The offer was ended.' : '',
      error,
    });
  }

  app.get('/offers', guard, async (c) => c.html(await offersScreen(c)));

  app.post('/offers', guard, async (c) => {
    const form = c.get('form');
    const checked = offerFrom(form);
    if (!checked.ok) return c.html(await offersScreen(c, { error: checked.error, values: form }), 400);
    const admin = c.get('admin');
    let made: Offer;
    try {
      made = await createOffer(db, checked.value, { by: admin.email });
    } catch (error) {
      if (!(error instanceof OfferCodeTaken)) throw error;
      return c.html(await offersScreen(c, { error: `${error.message} A code is never used twice: pick another.`, values: form }), 409);
    }
    const { id, title, plan, gives, days, playBasePlan, playOfferId, newBuyersOnly, code, places, sharePercent, startsAt, endsAt } = made;
    await logAction(db, admin, 'create_offer', null, {
      offer: id,
      title,
      plan,
      gives,
      days,
      playBasePlan,
      playOfferId,
      newBuyersOnly,
      code,
      places,
      sharePercent,
      startsAt,
      endsAt,
      note: checked.value.note,
    });
    return c.redirect('/admin/offers?done=made', 303);
  });

  app.post('/offers/:id/end', guard, async (c) => {
    const id = c.req.param('id') ?? '';
    const checked = endFrom(c.get('form'));
    if (!checked.ok) return c.html(await offersScreen(c, { error: checked.error }), 400);
    const ended = await endOffer(db, id);
    if (!ended) return c.html(await offersScreen(c, { error: 'That offer had already ended.' }), 409);
    await logAction(db, c.get('admin'), 'end_offer', null, { offer: id, title: ended.title, note: checked.value.note });
    return c.redirect('/admin/offers?done=ended', 303);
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
