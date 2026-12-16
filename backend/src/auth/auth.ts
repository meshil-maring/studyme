import { expo } from '@better-auth/expo';
import { mcp } from '@better-auth/mcp';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { haveIBeenPwned, jwt } from 'better-auth/plugins';
import { eq } from 'drizzle-orm';

import { signInAlert } from '../account/emails.ts';
import { passwordProblem } from '../account/password.ts';
import { describeDevice } from '../account/sessions.ts';
import { createThrottle } from '../ai/throttle.ts';
import type { Db } from '../db/client.ts';
import * as schema from '../db/schema.ts';
import { createMailer, passwordResetEmail, type Mailer } from '../email.ts';
import type { Env } from '../env.ts';
import { isAddedUserEmail } from '../members/household.ts';
import { keepParentAlive, membersPlugin } from '../members/switch.ts';
import { startTrial } from '../plans/trial.ts';

/** Better Auth routes that take a new password, and the body field it is in. */
const NEW_PASSWORD_FIELDS: Record<string, string> = {
  '/sign-up/email': 'password',
  '/reset-password': 'newPassword',
  '/change-password': 'newPassword',
};

/**
 * Better Auth routes the app doesn't call directly: the account service (src/account) does these
 * through auth.api, with its own checks, rate limits, notices and audit log. Closing them over HTTP
 * means those checks can't be skipped (e.g. setting the profile picture to any URL with /update-user).
 */
const ACCOUNT_SERVICE_PATHS = [
  '/update-user',
  '/change-password',
  '/change-email',
  '/delete-user',
  '/list-sessions',
  '/revoke-session',
  '/revoke-sessions',
  '/revoke-other-sessions',
];

/** Where the sign-in and allow-access pages for AI apps are served (see src/mcp/pages.ts). */
export const OAUTH_SIGN_IN_PAGE = '/oauth/sign-in';
export const OAUTH_CONSENT_PAGE = '/oauth/consent';
/** Where a password reset link lands to choose the new password (see src/auth/pages.ts). */
export const RESET_PASSWORD_PAGE = '/account/reset-password';
/** Where a sign-in that went wrong lands, with ?error=<code> (see src/auth/pages.ts). */
export const SIGN_IN_PROBLEM_PAGE = '/account/sign-in-problem';

/**
 * Password reset emails one account is sent in an hour. Better Auth limits the requests only by IP
 * address (3 a minute), so without this anyone could keep a student's inbox filling up, and use up
 * the email service's quota (docs/pilot-checklist.md, B4). The same as ACCOUNT_SENSITIVE_PER_HOUR's
 * default, so a signed-in student asking for a password link meets that limit, which says so, first.
 */
export const RESET_EMAILS_PER_HOUR = 5;

/**
 * Sign-in for the app: email + password, and Google / Microsoft / Facebook when they are set up.
 * It is also the OAuth server that AI apps (ChatGPT, Claude) use to connect to the MCP server
 * at {BETTER_AUTH_URL}/mcp: they register themselves, the user signs in and allows access,
 * and the app gets a token that only works for that user's MCP server.
 */
export function createAuth(db: Db, env: Env, mailer: Mailer = createMailer(env)) {
  const trustedOrigins = [...env.corsOrigins, `${env.appScheme}://`];
  const resetEmails = createThrottle(RESET_EMAILS_PER_HOUR, 60 * 60 * 1000);
  if (env.isDev) {
    // Expo Go and dev builds open links like exp://192.168.1.5:8081/--/…
    trustedOrigins.push('exp://', 'exp://**');
  }
  return betterAuth({
    baseURL: env.baseURL,
    secret: env.secret,
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    trustedOrigins,
    emailAndPassword: {
      enabled: true,
      // Every new password follows the rules in account/password.ts (the hook below). Existing shorter
      // passwords still sign in: signing in doesn't check the length.
      minPasswordLength: env.account.passwordMinLength,
      maxPasswordLength: env.account.passwordMaxLength,
      // Forgot password: the email's link checks the token, then opens our page to choose a new
      // password (always ours, whatever the app asked for). The link works once, for an hour.
      resetPasswordTokenExpiresIn: 60 * 60,
      sendResetPassword: async ({ user, token }) => {
        // A user a main account added (src/members) has no email or password of its own.
        if (isAddedUserEmail(user.email)) return;
        // Past the limit nothing is sent, and the answer is the same as ever (it never says whether the
        // email has an account). The links already sent keep working for their hour.
        if (!resetEmails.take(user.id)) {
          console.warn(`Password reset email not sent: an account asked for more than ${RESET_EMAILS_PER_HOUR} in an hour.`);
          return;
        }
        const page = encodeURIComponent(`${env.baseURL}${RESET_PASSWORD_PAGE}`);
        const url = `${env.baseURL}/api/auth/reset-password/${token}?callbackURL=${page}`;
        // Not awaited, so the answer takes as long whether or not the email has an account.
        void mailer.send(passwordResetEmail(user.email, user.name, url)).catch((error: unknown) => {
          console.error('Could not send the password reset email:', error);
        });
      },
      // After a reset, every device is signed out, in case someone else knew the old password.
      revokeSessionsOnPasswordReset: true,
    },
    socialProviders: {
      ...(env.social.google && { google: env.social.google }),
      ...(env.social.microsoft && {
        microsoft: { ...env.social.microsoft, tenantId: env.microsoftTenantId, prompt: 'select_account' as const },
      }),
      ...(env.social.facebook && { facebook: env.social.facebook }),
    },
    // Signing in with Google using the same email as an existing (verified) account adds that
    // sign-in to it, instead of failing: Google only gives addresses it has confirmed. Microsoft
    // and Facebook join an existing account only when their sign-in says the email is verified,
    // else it is refused (account_not_linked). A work or school Microsoft account's email is
    // whatever its organisation typed, so trusting it would let anyone sign in as anyone.
    account: { accountLinking: { enabled: true, trustedProviders: ['google'] } },
    // The session of a user switched to on a device names the main account's session there (src/members/switch.ts).
    session: { additionalFields: { parentSessionId: { type: 'string', required: false, input: false } } },
    // A sign-in with Google, Microsoft or Facebook that fails (refused as above, cancelled, too slow)
    // ends on our page, which says why in plain words. Better Auth's own page is for developers,
    // and in production it sends the browser to this server's / instead, which is a 404.
    onAPIError: { errorURL: `${env.baseURL}${SIGN_IN_PROBLEM_PAGE}` },
    // The JWT plugin's own /token route would clash with OAuth; OAuth tokens come from /oauth2/token.
    disabledPaths: ['/token', ...ACCOUNT_SERVICE_PATHS],
    hooks: {
      // New passwords: long enough and not one everybody tries first (account/password.ts).
      before: createAuthMiddleware(async (ctx) => {
        const field = NEW_PASSWORD_FIELDS[ctx.path];
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        const value = field ? body[field] : undefined;
        if (typeof value !== 'string') return;
        const about = ctx.path === '/sign-up/email' ? { email: String(body.email ?? ''), name: String(body.name ?? '') } : {};
        const problem = passwordProblem(value, { min: env.account.passwordMinLength, max: env.account.passwordMaxLength }, about);
        if (problem) throw new APIError('BAD_REQUEST', { message: problem, code: 'WEAK_PASSWORD' });
      }),
    },
    databaseHooks: {
      user: {
        create: {
          // Every new account starts its one free trial (src/plans/trial.ts), however it signed up. This
          // runs once the account is saved; if it fails, the sign-up still works and the hourly sweep
          // starts the trial instead.
          after: async (created) => {
            try {
              await startTrial(db, created.id, env.plans.trialDays);
            } catch (error) {
              console.error('Could not start a free trial:', error);
            }
          },
        },
      },
      session: {
        create: {
          // Sign-in alerts, for students who turned them on (Account → Privacy & notifications).
          after: async (session) => {
            try {
              const [profile] = await db
                .select({ alerts: schema.userProfiles.signInAlerts })
                .from(schema.userProfiles)
                .where(eq(schema.userProfiles.userId, session.userId));
              if (!profile?.alerts) return;
              const [owner] = await db
                .select({ email: schema.user.email, name: schema.user.name })
                .from(schema.user)
                .where(eq(schema.user.id, session.userId));
              if (!owner) return;
              void mailer
                .send(signInAlert(owner.email, owner.name, describeDevice(session.userAgent), new Date(session.createdAt)))
                .catch((error: unknown) => console.error('Could not send a sign-in alert:', error));
            } catch (error) {
              console.error('Could not check sign-in alerts:', error);
            }
          },
        },
        update: {
          // A switched-to user's session keeps the main account's sign-in on the device alive with it.
          after: async (updated) => {
            try {
              await keepParentAlive(db, updated.id);
            } catch (error) {
              console.error('Could not keep the main account signed in:', error);
            }
          },
        },
      },
    },
    plugins: [
      // Refuses new passwords found in data breaches (PASSWORD_BREACH_CHECK). Only the first 5
      // characters of the password's SHA-1 hash leave the server (k-anonymity).
      haveIBeenPwned({ enabled: env.account.passwordBreachCheck }),
      expo(),
      // Switching between the users on one plan on a device (src/members).
      membersPlugin(db),
      // Signs the access tokens AI apps get, so the MCP route can check them without a database read.
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        resource: env.mcpResource,
        loginPage: OAUTH_SIGN_IN_PAGE,
        consentPage: OAUTH_CONSENT_PAGE,
        scopes: ['openid', 'profile', 'email', 'offline_access'],
        // ChatGPT and Claude register themselves (RFC 7591) the first time a user adds the connector.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultScopes: ['openid', 'profile', 'email', 'offline_access'],
        // Clients that come back to http://localhost or a custom scheme (MCP Inspector, desktop apps)
        // register as native apps; the rest (ChatGPT, Claude.ai) as web apps with https callbacks.
        clientRegistrationDefaultApplicationType: 'infer',
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
