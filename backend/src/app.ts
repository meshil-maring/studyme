import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { cors } from 'hono/cors';

import { accountLinkPages } from './account/pages.ts';
import { adminPages } from './admin/pages.ts';
import { adRoutes } from './ads/routes.ts';
import { googleRewardKeys, type RewardKeys } from './ads/verify.ts';
import { accountRoutes } from './account/routes.ts';
import type { Moderator } from './account/moderation.ts';
import { createCeiling, type Ceiling } from './ai/ceiling.ts';
import { createModel, type AiModel } from './ai/model.ts';
import { aiRoutes } from './ai/routes.ts';
import { appErrorRoutes } from './app-errors/routes.ts';
import type { Auth } from './auth/auth.ts';
import { accountPages } from './auth/pages.ts';
import { createPlay, playRoutes, type Play } from './billing/routes.ts';
import type { Db } from './db/client.ts';
import { createMailer, type Mailer } from './email.ts';
import { SOCIAL_PROVIDERS, type Env } from './env.ts';
import { fileRoutes, localFileRoutes } from './files/routes.ts';
import { fetchImage as defaultFetchImage, type ImageFetcher } from './files/fetch-image.ts';
import { defaultDiagramSearch } from './handwriting/diagrams.ts';
import { handwritingRoutes } from './handwriting/routes.ts';
import { createImportWorker, type ImportWorker } from './handwriting/worker.ts';
import { diskStorage, LOCAL_FILES_PATH, r2Storage, type FileStorage } from './files/storage.ts';
import { uploadPageRoutes } from './files/upload-page.ts';
import { UPLOAD_PAGE_PATH } from './files/uploads.ts';
import { connectionRoutes } from './mcp/connections.ts';
import { oauthPages } from './mcp/pages.ts';
import { mcpRoutes } from './mcp/routes.ts';
import { MCP_TOOL_NAMES } from './mcp/tools.ts';
import { membersRoutes } from './members/routes.ts';
import { OFFER_PAGE_PATH, offerPageRoutes } from './offers/page.ts';
import { offerRoutes } from './offers/routes.ts';
import { planRoutes } from './plans/routes.ts';
import { SHARE_PAGE_PATH, sharedNoteRoutes, sharePageRoutes, shareRoutes } from './share/routes.ts';
import { syncRoutes } from './sync/routes.ts';

/**
 * OAuth endpoints an AI app calls directly (not pages the user's browser opens): registering,
 * getting and revoking tokens, and the keys and metadata. Authorize and consent are not here:
 * they use the user's session cookie, so they keep the app-only CORS rules.
 */
const OAUTH_CLIENT_ENDPOINTS = new Set([
  '/api/auth/oauth2/register',
  '/api/auth/oauth2/token',
  '/api/auth/oauth2/revoke',
  '/api/auth/oauth2/introspect',
  '/api/auth/oauth2/userinfo',
  '/api/auth/jwks',
]);

const STARTED_AT = new Date().toISOString();

function isOAuthClientEndpoint(path: string): boolean {
  return OAUTH_CLIENT_ENDPOINTS.has(path) || path.startsWith('/api/auth/.well-known/');
}

/** R2 when it is set up, else a folder on this machine. */
export function createStorage(env: Env) {
  if (env.files.r2) return { storage: r2Storage(env.files.r2), disk: null };
  const disk = diskStorage(env.files.dir, env.baseURL, env.secret);
  return { storage: disk, disk };
}

export function createApp({
  db,
  auth,
  env,
  files = createStorage(env),
  fetchImage,
  aiModel = createModel(env.ai, env.baseURL),
  importWorker,
  mailer = createMailer(env),
  moderator,
  ceiling = createCeiling(db, env.ai),
  play = createPlay(env.billing.play),
  adKeys = googleRewardKeys(),
}: {
  db: Db;
  auth: Auth;
  env: Env;
  files?: { storage: FileStorage; disk: ReturnType<typeof diskStorage> | null };
  /** Downloads image links for upload_image; tests pass one that doesn't use the network. */
  fetchImage?: ImageFetcher;
  /** Answers the in-app AI assistant's requests; tests pass a fake one. */
  aiModel?: AiModel;
  /** Reads handwriting imports in the background; the server passes its own to pick up stopped ones. */
  importWorker?: ImportWorker;
  /** Sends account emails (the same one Better Auth was given); tests pass one that keeps them. */
  mailer?: Mailer;
  /** Checks profile photos; by default the one MODERATION_PROVIDER sets up (src/account/moderation.ts). */
  moderator?: Moderator;
  /** The AI ceiling (src/ai/ceiling.ts); the server passes the one its import worker and alerts use. */
  ceiling?: Ceiling;
  /** Google Play billing (src/billing), or null while it is off; the server passes the one its hourly check uses. */
  play?: Play | null;
  /** Google's keys for AdMob's reward callbacks (src/ads/verify.ts); tests pass their own. */
  adKeys?: RewardKeys;
}) {
  const app = new Hono();
  const imports =
    importWorker ??
    createImportWorker({
      db,
      storage: files.storage,
      model: aiModel,
      env,
      search: defaultDiagramSearch(env),
      fetchImage: fetchImage ?? defaultFetchImage,
      ceiling,
    });

  // The app (web build) calls the API with its session cookie, so only its own origins may.
  const appCors = cors({
    origin: env.corsOrigins,
    credentials: true,
    // Idempotency-Key: an AI request sent again with the same key is not charged twice (src/ai/credits.ts).
    allowHeaders: ['Content-Type', 'Authorization', 'Cookie', 'expo-origin', 'Idempotency-Key'],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // The web app is on another subdomain: let the browser remember the answer to its
    // preflight check, instead of asking again before every sync.
    maxAge: 24 * 60 * 60,
  });
  // AI apps (MCP clients) call these from their own servers, or from a browser for tools like the
  // MCP Inspector, so they are open to any origin. They never use cookies.
  const openCors = cors({
    origin: '*',
    allowHeaders: ['Content-Type', 'Authorization', 'Mcp-Session-Id', 'Mcp-Protocol-Version', 'Last-Event-ID'],
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    exposeHeaders: ['WWW-Authenticate', 'Mcp-Session-Id'],
  });
  app.use('/api/*', (c, next) => (isOAuthClientEndpoint(c.req.path) ? openCors(c, next) : appCors(c, next)));
  app.use('/mcp', openCors);
  app.use('/.well-known/*', openCors);
  // Sync answers are repetitive JSON (notes, cards), so they shrink a lot.
  app.use('/api/sync', compress());
  app.use('/api/ai/*', compress());
  app.use('/api/handwriting/*', compress());

  // Shows what is running, to check that a deploy went out: the commit Railway built
  // (it sets RAILWAY_GIT_COMMIT_SHA; the Dockerfile keeps it as GIT_COMMIT), when this
  // server started, and the tools AI apps see.
  app.get('/health', (c) =>
    c.json({
      ok: true,
      commit: (process.env.RAILWAY_GIT_COMMIT_SHA || process.env.GIT_COMMIT || 'unknown').slice(0, 7),
      startedAt: STARTED_AT,
      mcpTools: MCP_TOOL_NAMES,
    }),
  );

  /** What the sign-in screen should offer. */
  app.get('/api/config', (c) =>
    c.json({
      providers: SOCIAL_PROVIDERS.filter((provider) => env.social[provider] !== undefined),
      passwordMinLength: env.account.passwordMinLength,
    }),
  );

  // Errors in the app (an error screen, or a crash), written to the log for searching: "App crash", "App error".
  app.route('/api/app-errors', appErrorRoutes());

  // Asking an AI app's sign-in for the MCP server's token works even when the app leaves out
  // `resource` (RFC 8707): without it, Better Auth would hand out a token the MCP route can't check.
  app.get('/api/auth/oauth2/authorize', async (c, next) => {
    const url = new URL(c.req.url);
    if (url.searchParams.has('resource')) return next();
    url.searchParams.set('resource', env.mcpResource);
    return auth.handler(new Request(url, c.req.raw));
  });

  app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw));
  // OAuth discovery: /.well-known/oauth-authorization-server/api/auth and
  // /.well-known/oauth-protected-resource/mcp, served by the Better Auth plugins.
  app.get('/.well-known/*', (c) => auth.handler(c.req.raw));
  app.route('/api/sync', syncRoutes(db, auth, files.storage, env.sync));
  if (files.disk) app.route(LOCAL_FILES_PATH, localFileRoutes(files.disk, env.files));
  app.route('/api/files', fileRoutes(db, auth, files.storage, env.files));
  app.route('/api/ai', aiRoutes(db, auth, env.ai, aiModel, ceiling));
  app.route('/api/plans', planRoutes(db, auth, { selling: play !== null }));
  app.route('/api/billing/play', playRoutes(db, auth, play));
  // Offers (src/offers): the ones an account sees, opening one by its code, taking one; and an offer link's page.
  app.route('/api/offers', offerRoutes(db, auth, { selling: play !== null }));
  app.route(OFFER_PAGE_PATH, offerPageRoutes({ db, baseURL: env.baseURL, links: { appURL: env.mcp.appURL, appScheme: env.appScheme } }));
  // Break ads and rewarded ads on plans that show them (src/ads), and AdMob's reward callback.
  app.route('/api/ads', adRoutes(db, auth, env.ads, adKeys));
  app.route('/api/handwriting', handwritingRoutes({ db, storage: files.storage, env, auth, worker: imports, ceiling }));
  const imageDeps = { db, storage: files.storage, config: env.files };
  app.route('/api/connections', connectionRoutes(db, auth));
  app.route(
    '/mcp',
    mcpRoutes(db, auth, env, {
      ...imageDeps,
      baseURL: env.baseURL,
      secret: env.secret,
      fetchImage,
      links: { appURL: env.mcp.appURL, appScheme: env.appScheme },
      draftHours: env.mcp.draftHours,
      flagWritesPerDay: env.mcp.flagWritesPerDay,
    }),
  );
  app.route(UPLOAD_PAGE_PATH, uploadPageRoutes(imageDeps, env.secret));
  // Links to notes: sharing one (signed in), the shared note for the app, and its page for anyone.
  const shareDeps = { db, storage: files.storage, baseURL: env.baseURL, links: { appURL: env.mcp.appURL, appScheme: env.appScheme } };
  app.route('/api/shares', shareRoutes(shareDeps, auth));
  app.route('/api/shared', sharedNoteRoutes(shareDeps));
  app.route(SHARE_PAGE_PATH, sharePageRoutes(shareDeps));
  app.route('/oauth', oauthPages(db, auth, env));
  app.route('/api/account', accountRoutes({ db, auth, env, storage: files.storage, mailer, model: aiModel, moderator, play: play?.client ?? null }));
  app.route('/api/members', membersRoutes({ db, auth, env, storage: files.storage }));
  app.route('/account', accountPages(env.account.passwordMinLength, env.mcp.appURL));
  app.route('/account', accountLinkPages());
  // Plans, giving someone a plan, accounts flagged for review: only for ADMIN_EMAILS (src/admin/).
  app.route('/admin', adminPages({ db, auth, env, ceiling }));

  return app;
}
