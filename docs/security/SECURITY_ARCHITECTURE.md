# StudyMe AI: security architecture (as built, 2026-12-21)

This describes the controls that exist in the code at 8914e32. Open gaps are in `SECURITY_AUDIT_REPORT.md`.
The wider design is in `docs/architecture/07_SECURITY_AND_PRIVACY_ARCHITECTURE.md`.

## 1. The parts and how they connect

```
Phone app (Expo, Android/iOS)        Web app (Cloudflare Worker + static files, behind an access code)
  │  session cookie from SecureStore       │  HttpOnly session cookie, CORS to the app's origins only
  └───────────── HTTPS ───────────────┬────┘
                                      ▼
                     Cloudflare  →  Railway: Hono server (Node 22, Docker)
                                      │  TLS with certificate checks
               ┌──────────────────────┼──────────────────────┬──────────────────────┐
               ▼                      ▼                      ▼                      ▼
     Supabase Postgres        Cloudflare R2           OpenRouter (AI)          Resend (email)
     (row data, sessions)     (files, by signed URL)   (server-side key)
AI apps (ChatGPT, Claude) ── OAuth 2.1 + JWT ──► /mcp on the same server
```

The phone talks only to the server and, for file bytes, to R2 through short-lived signed URLs. No third-party
key is in the app. Ads come from the AdMob SDK. Over-the-air JavaScript updates come from Expo
(`u.expo.dev`).

## 2. Identity and sessions

**Sign-in** (Better Auth 1.7, `backend/src/auth/auth.ts`):

- Email and password, and Google.
- Microsoft and Facebook only when configured. Account linking trusts only Google, whose emails are verified.

**Passwords** (`account/password.ts`):

- A minimum length and a list of common passwords.
- A Have I Been Pwned k-anonymity check in production.
- A reset signs every device out and is limited to 5 emails per account per hour.

**Sessions**:

- Database sessions, 7 days, renewed when used.
- The phone keeps the cookie in `expo-secure-store` (Android Keystore). The web gets an HttpOnly cookie.
- Better Auth's routes for changing the user are switched off over HTTP. The account service performs those
  changes instead, with re-authentication, rate limits, notices and an audit log (`account/`).

**Changes that need an emailed link**: email changes and account deletion. The links use 32-byte single-use
tokens, stored as SHA-256 hashes (`account/tokens.ts`).

**Users on one plan** (`members/switch.ts`):

- A switched-to user gets a child session tied to the main account's session on that device.
- Added users have no sign-in of their own.

**AI apps**:

- OAuth with dynamic registration and a consent page.
- Access tokens are JWTs for the `/mcp` audience.
- Every MCP request re-checks the consent and the client, so disconnecting takes effect at once.
- Each user has per-minute limits and daily write quotas.

**Admins** (`admin/pages.ts`):

- A verified email listed in `ADMIN_EMAILS`.
- Server-rendered pages with a per-session HMAC form token, CSP, no framing and no caching.

## 3. Authorization and data isolation

- **Who the user is**: the server never takes a user id from the request. It comes from the session or the
  token.
- **Synced data**: rows live in `synced_rows`, keyed by `(user_id, table_name, row_id)`. Each user's writes are
  serialised with an advisory lock.
- **Files**: keys are `u/<user id>/<attachment id>`. Download links are given only for the user's own finished
  uploads.
- **Public reads**: only through random tokens (shared notes, 144 bits) or HMAC-signed links (upload page),
  each with an expiry or a way to revoke it.
- **Plans, credits and limits**: all decided and counted on the server, so the app can't grant itself
  anything. Rewarded-ad credits come only from Google-signed AdMob callbacks.

## 4. Data protection

**In transit**:

- HTTPS everywhere.
- Android release builds refuse cleartext.
- The database connection checks certificates (`db/connection.ts:32`).

**At rest, server**:

- Supabase and R2 encryption at rest (provider-managed).
- Row-level security on every table, and Supabase's API roles revoked, so Supabase's public API serves nothing
  (`drizzle/0003_lock_down_supabase_api.sql`; `test/database.test.ts` fails for a new table without it).
- Account tokens stored only as hashes.

**At rest, phone**:

- The session is in SecureStore.
- Study data is in the app-private SQLite database. It isn't encrypted (Android's file-based encryption
  applies) and isn't backed up to the cloud.
- Sign-out and switch user clear the account's tables. At 8914e32, `reminders` was missing from that list
  (SEC-02). The fix, merged as dba7346, clears every synced table, cancels the old user's
  scheduled notifications, and closes any reminder banner on the screen. A test fails if a synced table is
  ever left uncleared.

**Deletion**: deleting an account removes its rows, files and sessions. AI spend is kept only as daily totals
with no account link (`account/deletion.ts`, `ai/log.ts`).

## 5. Input handling and server-side safety

- Zod schemas on request bodies. Body limits on sync (10 MB), AI, handwriting, account and MCP.
- SQL through Drizzle with bound parameters only.
- HTML pages escape every value. The share, upload, offer and admin pages send CSP and anti-framing headers.
- Formulas are rendered by KaTeX with `trust: false`. Note content is drawn by React, so it is escaped.
- The image downloader for AI apps:
  - accepts https only;
  - refuses private and reserved addresses when the DNS answer arrives (rebinding-safe);
  - re-checks every redirect;
  - enforces size limits.
- Uploaded images are checked by their bytes, not their declared type (`files/images.ts`).
- Crash reports are length-limited, and control characters are removed before logging.

## 6. App platform controls (Android)

- One exported activity (launcher and `studyme://` links). The app declares no services, receivers or
  providers.
- R8 and Hermes bytecode in release builds. Not debuggable. WebView debugging only in development builds.
- WebViews:
  - The code sandbox runs on its own made-up origin, with no navigation and no pop-ups.
  - The textbook reader is an Expo DOM component; links leave it only as `http(s)` through the app.
- Ads: Google UMP consent first, non-personalised requests only, content rating PG.

## 7. Build, deploy and operations

- **CI**: GitHub Actions runs typecheck, lint and tests on every push, with read-only permissions and no
  secrets.
- **Deploys**: Railway deploys `main`. Its "Wait for CI" setting is still off.
- **Secrets**: kept in Railway variables and EAS/Cloudflare settings. The repository holds only `.env.example`
  files, checked over its whole history.
- **Logs**: the server writes no passwords or tokens. App crash reports go to the Railway log without IP
  addresses.

## 8. Known gaps (summary)

| ID | Gap |
|---|---|
| SEC-10 | Client IP for rate limits behind Cloudflare (potential High) |
| SEC-01, SEC-09 | Storage and database growth per account |
| SEC-02 | Reminders left on the device after sign-out (fixed in `main` as dba7346, not on phones until an EAS update) |
| SEC-03 | Consent page doesn't show where AI-app access goes |
| SEC-13 | Over-the-air updates aren't code-signed |
| SEC-14 | Admins have no second factor |

The full list and plan are in `SECURITY_AUDIT_REPORT.md` and `SECURITY_REMEDIATION_PLAN.md`.
