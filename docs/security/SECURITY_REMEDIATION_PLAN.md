# StudyMe AI: security remediation plan

| | |
|---|---|
| Date | 2026-12-21 |
| Based on | `SECURITY_AUDIT_REPORT.md` (findings SEC-01 to SEC-22) |
| Status | **Proposed.** Item 2 (SEC-02) is merged to `main` as dba7346 (pull request #2) and is in EAS update f2f5eb2e. Item 3 (SEC-01) is merged as 0e0e666 (pull request #3) and live since 2026-12-21. Item 4 (SEC-09) is built on branch `sync-limits`, uncommitted (2026-12-22): 120 syncs a minute and 200 MB of synced data per account, the owner's numbers. Every other item waits for the owner's yes. |

## Ground rules

- One item per branch and commit, so each change can be reviewed on its own. Each item comes with regression
  tests that fail before the fix.
- No database schema change, production setting, deploy setting or secret change without the owner's approval.
  Items that need one say so below.
- App changes reach phones in one of two ways: an **EAS update** (JavaScript only) or a **new build** (native
  config such as `app.json` permissions and update signing). Each item says which.

## Order of work

### Before the Play release

| # | Finding | What to do | Kind of change | Needs the owner | Behaviour change |
|---|---|---|---|---|---|
| 1 | SEC-10 (potential High) | Search Railway logs for `Rate limiting could not determine a client IP`. Then pick: (a) `CF-Connecting-IP` with the origin closed to everything but Cloudflare, or (b) `trustedProxies`. Add a per-account limit on failed sign-ins (slower answers, no lock-out). | Server code + Railway/Cloudflare settings | Yes: the log search, and the infrastructure choice | Sign-in limits become per student. Repeated wrong passwords for one email get slower. |
| 2 | SEC-02 (Medium) | Clear `reminders` on sign-out and switch user. Cancel calendar notifications. Add a test that every synced local table is cleared. **Merged** to `main` as dba7346, with regression tests (report SEC-02). Not on phones until an EAS update. | App (JS) → EAS update | No | After sign-out the Calendar is empty until the next account syncs its own reminders. The old user's scheduled notifications are cancelled at once, and a reminder banner on the screen closes. |
| 3 | SEC-01 (Medium) | Pending app uploads expire after 1 h and the hourly sweep removes them. Sign `content-length` and `content-type` into upload URLs. Limit upload links per account per hour. | Server code (no schema change: `files.expires_at` exists) | No | An upload left unfinished for an hour is removed. Today the app finishes uploads within seconds. |
| 4 | SEC-09 (Medium) | Limit `/api/sync` per account per minute, and cap synced data per account, with a clear message. | Server code; numbers from the owner | Yes: the limits | Only very heavy or abusive accounts would ever see it. |
| 5 | SEC-03 (Medium) | Consent page shows the redirect host and "Unverified app" for unknown hosts. Refuse client names containing "StudyMe". | Server code | Yes: the list of known AI app hosts | Students see where access goes. ChatGPT and Claude look the same as now. |
| 6 | SEC-16 (release blocker) | Real AdMob app IDs and ad unit IDs. | `app.json` → new build | Yes: the AdMob account | Real ads instead of test ads. |
| 7 | SEC-15 (Low) | `android.blockedPermissions` for `SYSTEM_ALERT_WINDOW`, `READ_EXTERNAL_STORAGE` and `WRITE_EXTERNAL_STORAGE`. | `app.json` → new build | No | None: the app doesn't use them. |
| 8 | SEC-21 (compliance) | A public "delete my account" request page on the server (email → confirmation link, reusing the `delete_account` token). Update the data inventory for ads. | Server code + docs | Yes: the wording, and the B6 legal text | Users without the app can ask for deletion. |

### Soon after launch

| # | Finding | What to do | Kind of change | Needs the owner |
|---|---|---|---|---|
| 9 | SEC-13 | EAS Update code signing (`expo-updates` certificate, private key kept offline), Expo two-factor sign-in, pinned `eas-cli` | `app.json` → new build | Yes: key custody, and the Expo account |
| 10 | SEC-14 | TOTP second factor for admin accounts; recent sign-in needed for admin changes | Server code + a Better Auth migration (new table) | Yes: schema change |
| 11 | SEC-08 | Anti-framing, CSP and referrer headers on the OAuth, reset and account pages | Server code | No |
| 12 | SEC-11 | Global 1 MB `bodyLimit` on `/api/*`, keeping the larger existing limits | Server code | No |
| 13 | SEC-04 | Per-IP limit on `/offer/:code` (after item 1), or long random offer codes | Server code | No |
| 14 | SEC-05, SEC-06 | Same-origin check for `next`; require `ACCESS_CODE` (no default), or remove the gate at launch | Cloudflare Worker | Yes: keep or remove the gate |
| 15 | SEC-07 | Email verification at sign-up (also allows a generic duplicate answer) | Server + app | Yes: product decision (offered before) |
| 16 | SEC-17 | Refuse to start in production with a `BETTER_AUTH_SECRET` under 32 characters | Server code | Check the current length first; never change it without a plan |
| 17 | SEC-18 | `npm audit fix` (no `--force`) in both folders, then full test suites | Lockfiles | No |
| 18 | SEC-19, SEC-22 | `USER node` in the Dockerfile; actions pinned by SHA; crash reports limited per IP after item 1 | Build config | Docker change tried on Railway by the owner |
| 19 | SEC-12 | Try `allowFileAccessFromFileURLs: false` and a CSP for the DOM reader | App → new build if native props change | No |

## How each Critical or High item will be verified

Only one item is High, and it is still potential.

**SEC-10**:

- Before: a test that sends sign-ins with two-address `X-Forwarded-For` headers from two "students" shows that
  they share one bucket.
- After: they are limited separately, and a spoofed header can't give an attacker a fresh bucket.
- In production: the Railway log no longer shows the WARN after a deploy.

## What the fixes will not touch without approval

- Database schemas. Only item 10 needs a migration.
- Railway, Cloudflare, Supabase, R2, Expo or AdMob settings.
- Production secrets. Nothing is rotated or changed.
- How students sign in. Methods and session length stay the same.
