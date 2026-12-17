import { Hono } from 'hono';

import type { Db } from '../db/client.ts';
import { escapeHtml } from '../html.ts';
import { currentPlans } from '../plans/service.ts';
import { offerCode, placesLeft, type Offer } from './rules.ts';
import { offerByCode } from './service.ts';

// The page an offer's link opens (GET /offer/<code>), for sharing in a chat or a post: what the offer gives and
// until when, and a button that opens it in the app (studyme://offer/<code>), or in the web app where the app
// isn't installed. Taking it needs signing in, so that happens there. No scripts.

export const OFFER_PAGE_PATH = '/offer';

/** Where an offer's link sends people on: the app, else the web app. */
export type OfferLinks = { appURL: string; appScheme: string };

/** The link of an offer with this code, to share. */
export const offerLink = (baseURL: string, code: string) => `${baseURL}${OFFER_PAGE_PATH}/${code}`;

/** The links that open an offer in StudyMeAI, for the browser that asked: on Android the app, or the web app without it. */
export function openLinks(code: string, { appURL, appScheme }: OfferLinks, userAgent: string) {
  const web = `${appURL}/offer/${code}`;
  const app = `${appScheme}://offer/${code}`;
  const open = /Android/i.test(userAgent) ? `intent://offer/${code}#Intent;scheme=${appScheme};S.browser_fallback_url=${encodeURIComponent(web)};end` : web;
  return { open, app, web };
}

const IST_DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
/** The last India day of an offer that ends at `endsAt` (it ends as that day does). */
export const lastDayText = (endsAt: string) => IST_DAY.format(new Date(Date.parse(endsAt) - 1));

const SANS = `system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', 'Helvetica Neue', Arial, sans-serif`;
const CSS = `
body { margin: 0; background: #f4f6f9; color: #1f2933; font: 16px/1.55 ${SANS}; }
main { max-width: 520px; margin: 40px auto; padding: 28px 24px; border: 1px solid #e1e5eb; border-radius: 20px; background: #fff; }
.brand { margin: 0 0 16px; color: #2f6bd8; font-size: 18px; font-weight: 800; }
h1 { margin: 0 0 8px; font-size: 26px; line-height: 1.25; }
.gives { margin: 0 0 12px; font-size: 18px; font-weight: 700; }
p { margin: 0 0 12px; }
ul { margin: 0 0 20px; padding-left: 20px; color: #5c6773; }
.button { display: inline-block; padding: 12px 18px; border-radius: 12px; background: #2f6bd8; color: #fff; font-weight: 700; text-decoration: none; }
.button:hover { background: #2455b0; }
.small { margin-top: 20px; color: #5c6773; font-size: 14px; }
code { padding: 1px 6px; border-radius: 6px; background: #eef1f5; font-weight: 700; }
@media (max-width: 600px) { main { margin: 0; border: 0; border-radius: 0; min-height: 100vh; box-sizing: border-box; } }
`;

function page({ title, description, url, body }: { title: string; description: string; url: string; body: string }) {
  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">` +
    `<title>${escapeHtml(title)} · StudyMeAI</title>` +
    `<meta name="description" content="${escapeHtml(description)}">` +
    `<meta property="og:type" content="website"><meta property="og:site_name" content="StudyMeAI">` +
    `<meta property="og:title" content="${escapeHtml(title)}">` +
    `<meta property="og:description" content="${escapeHtml(description)}">` +
    `<meta property="og:url" content="${escapeHtml(url)}"><meta name="twitter:card" content="summary">` +
    `<style>${CSS}</style></head><body><main><p class="brand">StudyMeAI</p>${body}</main></body></html>`
  );
}

/** What an offer gives, in a line ("30 days of Plus, free."). */
export function givesText(offer: Pick<Offer, 'gives' | 'days'>, planName: string): string {
  if (offer.gives === 'days') return `${offer.days} ${offer.days === 1 ? 'day' : 'days'} of ${planName}, free.`;
  return `${planName} for less, bought through Google Play in the Android app.`;
}

/** The page for an offer that can be taken, or is still to start. */
export function offerHtml(offer: Offer, { planName, url, links, now }: { planName: string; url: string; links: ReturnType<typeof openLinks>; now: Date }): string {
  const left = placesLeft(offer);
  const facts = [
    Date.parse(offer.startsAt) > now.getTime() ? `It starts on ${IST_DAY.format(new Date(offer.startsAt))}.` : '',
    offer.newBuyersOnly ? 'For accounts that have never bought a plan.' : '',
    offer.endsAt ? `Until ${lastDayText(offer.endsAt)}, India time.` : '',
    left === null ? '' : `${left.toLocaleString('en-IN')} ${left === 1 ? 'place' : 'places'} left.`,
  ].filter(Boolean);
  const gives = givesText(offer, planName);
  return page({
    title: offer.title,
    description: [gives, offer.details ?? ''].filter(Boolean).join(' '),
    url,
    body:
      `<h1>${escapeHtml(offer.title)}</h1><p class="gives">${escapeHtml(gives)}</p>` +
      (offer.details ? `<p>${escapeHtml(offer.details)}</p>` : '') +
      (facts.length ? `<ul>${facts.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ul>` : '') +
      `<a class="button" href="${escapeHtml(links.open)}">Open in StudyMeAI</a>` +
      `<p class="small">Or open StudyMeAI, sign in, go to Plans and type the code <code>${escapeHtml(offer.code ?? '')}</code>. ` +
      `Only the main account on a plan can take an offer. You can also <a href="${escapeHtml(links.app)}">open it in the app</a> ` +
      `or <a href="${escapeHtml(links.web)}">on the web</a>.</p>`,
  });
}

/** The page for a link that opens no offer now. */
export function closedHtml(why: 'missing' | 'ended' | 'full', url: string): string {
  const [title, text] =
    why === 'missing'
      ? ["This offer link doesn't work", 'Check the link, or ask whoever shared it for a new one.']
      : why === 'ended'
        ? ['This offer has ended', 'It can no longer be taken. Open Plans in StudyMeAI for the offers you can take now.']
        : ['All the places have been taken', 'This offer was for a set number of people, and it is full. Open Plans in StudyMeAI for the offers you can take now.'];
  return page({ title, description: text, url, body: `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>` });
}

const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

/** GET /:code → the offer's page: 200, or 404 when no offer has the code, 410 when it ended or is full. */
export function offerPageRoutes({ db, baseURL, links }: { db: Db; baseURL: string; links: OfferLinks }) {
  return new Hono().get('/:code', async (c) => {
    const code = offerCode(c.req.param('code'));
    const url = offerLink(baseURL, code ?? encodeURIComponent(c.req.param('code')));
    const offer = code ? await offerByCode(db, code) : null;
    const now = new Date();
    if (!offer) return c.body(closedHtml('missing', url), 404, HEADERS);
    if (offer.endedAt !== null || (offer.endsAt !== null && Date.parse(offer.endsAt) <= now.getTime())) return c.body(closedHtml('ended', url), 410, HEADERS);
    if (placesLeft(offer) === 0) return c.body(closedHtml('full', url), 410, HEADERS);
    const planName = (await currentPlans(db)).find((p) => p.id === offer.plan)?.name ?? offer.plan;
    const html = offerHtml(offer, { planName, url, links: openLinks(offer.code!, links, c.req.header('User-Agent') ?? ''), now });
    return c.body(html, 200, HEADERS);
  });
}
