# StudyMe AI: security audit report (Phase 1, initial assessment)

| | |
|---|---|
| Date | 2026-12-21 |
| Code audited | `main` at 8914e32 (server `backend/`, app `mobile/`, web gate `mobile/worker/`, CI `.github/`) |
| Kind of audit | Read-only code review, plus local checks. No production system was tested. |
| Fixes made | SEC-02: merged to `main` as dba7346 (pull request #2, 2026-12-21). It reaches phones with an EAS update, not sent yet. The rest wait for approval (see `SECURITY_REMEDIATION_PLAN.md`). |

## 1. Summary

The app and server are in better shape than most apps before launch. Every data route checks the signed-in
account, uploads go through short-lived signed links, AI apps' access is re-checked on every request, the server's
image downloader is protected against SSRF, and no secrets are in the repository or its history.

The audit found **no Critical vulnerabilities**. One **potential High** issue needs a log check to confirm.

| Severity | Confirmed | Potential (needs verification) | Improvement |
|---|---|---|---|
| Critical | 0 | 0 | 0 |
| High | 0 | 1 (SEC-10) | 0 |
| Medium | 4 (SEC-01, 02, 03, 09) | 0 | 2 (SEC-13, 14) |
| Low | 5 (SEC-04, 05, 06, 07, 08) | 2 (SEC-11, 12) | 5 (SEC-15, 17, 18, 19, 22) |
| Informational | 0 | 0 | 3 (SEC-16, 20, 21) |

What matters most before the Play release:

1. **SEC-10**: sign-in rate limits behind Cloudflare and Railway probably put every user in one shared bucket,
   or per Cloudflare address, not per user. Check the Railway log first (section 4).
2. **SEC-02**: signing out or switching user leaves the last user's reminders and exams on the phone. This was
   reproduced with a test. It is fixed in `main`, with regression tests, but isn't on phones until an EAS update.
3. **SEC-01, SEC-09**: one free account can grow file storage and the database without limit (cost, and a
   database outage for everyone).
4. **SEC-03**: the "Allow this AI app" page shows a name the app chose itself, so a fake "StudyMeAI Backup"
   app could ask students for access to their notes.
5. **SEC-16**: `app.json` still has Google's sample AdMob app ID. This blocks the release but isn't a
   vulnerability.

There are no institutions or tenants in this codebase. The data boundary is the account, plus the users on one
plan (household). Section 6 lists how each was checked.

## 2. Scope and method

What was read:

- **Server**: Hono app wiring, Better Auth setup and plugins (switch user, MCP/OAuth), sync, files and storage,
  sharing, members, offers, ads (AdMob SSV), admin pages, account service (email change, deletion tokens),
  handwriting imports, MCP route, image fetcher, env checks, Dockerfile.
- **App**: sign-in client and token storage, API address choice, local SQLite schema and sign-out clearing,
  WebViews (code sandbox, DOM textbook reader), KaTeX rendering, link opening, deep-link routes, ads consent,
  logging, notifications.
- **Android**: there is no `android/` folder (Expo prebuild makes it at build time). The resolved manifest was
  read with `npx expo config --type introspect`, and Gradle defaults from Expo's own template
  (`node_modules/expo/template.tgz`).
- **Dependencies**: `npm audit` in both folders.
- **Secrets**: tracked files and all 314 commits in git history.

How findings were checked:

- **Confirmed** means shown by a test or a local run, or by code whose behaviour is certain. Each finding says
  which.
- **Potential** means it depends on something this audit couldn't see (production headers, build output).

What was NOT done, and why:

- **No production tests, and no TLS or header checks of `api.studymeai.com`**: the brief allows testing only
  against development or staging, and there is no staging server.
- **No MobSF, JADX, APKTool, Frida, ZAP or Burp**: there is no built APK or AAB to inspect, the tools aren't
  installed, and building one needs the owner's EAS account.
- **No OSV Scanner or OWASP Dependency-Check** (not installed). `npm audit` was run instead.

## 3. Findings

Each finding lists: severity, status, location, explanation, impact, reproduction, fix, implementation status
and verification.

---

### SEC-01: File uploads that are never completed are never cleaned up, and their real size is never checked

- **Severity**: Medium. **Status**: Confirmed (code). Live reproduction not run: it would upload large files to
  the production R2 bucket.
- **Where**:
  - `backend/src/files/routes.ts:47-68`: `POST /api/files/uploads` saves the declared `size`, with
    `uploadedAt` null and no `expiresAt`.
  - `backend/src/files/storage.ts:203-212`: the presigned PUT signs neither `Content-Length` nor
    `Content-Type`.
  - `backend/src/files/uploads.ts:183-196`: `removeExpiredUploads` only removes rows with an `expiresAt`.
- **What happens**: the real size is checked only in `POST /api/files/uploads/complete`. A client that never
  calls it keeps whatever it PUT to R2. An S3-style presigned PUT accepts up to 5 GiB per object. The quota
  counts only the declared size, so one byte can be declared for each upload. Each new attachment id gives a new
  key. There is no per-hour limit on this route, and no sweep removes rows with `uploadedAt IS NULL`.
- **Impact**: any account, including a free one made in seconds, can store unlimited data in the R2 bucket at
  the owner's cost. Nobody can download these objects (download links need `uploadedAt`), so the risk is cost
  and abuse of storage, not data exposure.
- **Reproduction (safe, on a local server with R2 test credentials only)**:
  1. Sign in.
  2. Send `POST /api/files/uploads {"id":"<new uuid>","size":1,"mimeType":"image/png"}`.
  3. PUT a 50 MB body to the returned `url`. It succeeds.
  4. Don't call `/complete`.
  5. Check that the `files` row says `size=1` and that the object is in the bucket.
  6. Repeat with new ids.
- **Fix**:
  - Give pending app uploads an `expiresAt` (for example 1 hour) and let the hourly sweep delete them.
  - Sign `content-length` (and `content-type`) into the presigned URL, so R2 refuses a body of another size.
  - Add a per-account hourly limit to `POST /uploads`.
- **Implementation**: not started. **Verification**: none yet. A regression test should show that a pending
  upload is removed after it expires, and that the signed URL names `content-length`.

### SEC-02: Signing out or switching user leaves the last user's reminders and exams on the device

- **Severity**: Medium. **Status**: Confirmed (reproduced). **Fixed** in `main` (dba7346, pull request #2):
  not on phones until an EAS update.
- **Where** (on `main` at 8914e32, before the fix):
  - `mobile/src/data/sync.ts:406-438`: `clearAccountData`.
  - Used by sign-out and switch user: `mobile/src/providers/account.tsx:119` and `:139`, and also `:54`.
- **What happens**: `clearAccountData` deletes 24 tables but not `reminders`. `reminders` is a synced table
  (server `SYNCED_TABLES`; local schema `mobile/src/data/db.ts:570`) that holds exam and reminder titles,
  details, times and links. The outbox is cleared, so nothing is uploaded at once. But the rows stay in the
  local database:
  - The next person to sign in on the device, or the next user switched to on a family plan, sees them in the
    Calendar.
  - Any edit to one of these rows (tick, snooze, change) goes into the outbox and is synced into the new
    account.
  - The reminders' scheduled notifications probably keep firing. This is likely but wasn't checked on a phone.
- **Impact**: one student's exams, reminders and their details are shown to another user of a shared device,
  and may be copied into the other account. The "Users on one plan" feature makes shared devices the expected
  case. The code's own comment says "Nothing from this user may be shown to the next".
- **Reproduction (run)**: a temporary Jest test (deleted after the run) created a deck and an exam reminder,
  called `clearAccountData`, and listed both. Output: `after sign-out: decks=0, reminders=1 (Student A:
  Chemistry final)`. See `SECURITY_TEST_RESULTS.md` T-05.
- **Fix** (as built):
  - `clearAccountData` deletes every table in the app's `SYNCED_TABLES`, children before parents (the list in
    reverse), plus `sync_outbox` and `sync_state`. The deletes still run as one statement list inside one
    transaction. A table added to the sync list is cleared without a second list to update.
  - A new `forgetAccount` in `mobile/src/providers/account.tsx` is used in all three places: sign-out, switch
    user, and another account's data found on the device. After the rows and files are gone, it:
    - plans the phone's notifications again from what is left (`refreshStudyAlerts`). This cancels the old
      user's scheduled Calendar and "Recall me" notifications, and the streak and review ones made from their
      history. Before, that happened only when the app next went to the background.
    - tells the in-app reminder and recall banners to look again (`remindersChanged`, `recallsChanged`), so a
      banner already on the screen closes.
  - Switch user does all of this before the session changes to the other user.
  - The two tables that aren't synced were reviewed:
    - `study_log` no longer exists. A migration moved it into `study_days` and dropped it.
    - `settings` holds this device's preferences and ids, not the account's content. It is kept on purpose,
      and a test checks that.
- **Implementation**: commit 51684a2, merged to `main` as dba7346 (pull request #2). Changed: `mobile/src/data/sync.ts`,
  `mobile/src/providers/account.tsx`, the tests below and `mobile/TESTING.md`.
- **Verification** (`SECURITY_TEST_RESULTS.md` T-10 and T-11):
  - `mobile/src/data/__tests__/clear-account-data.test.ts` (new):
    - fills every synced table, then checks each one is empty;
    - checks a Calendar exam goes;
    - checks device settings stay;
    - checks that the tables with sync triggers are exactly `SYNCED_TABLES`, so a new synced table can't be
      left out.
  - `mobile/src/__tests__/screens/account.test.tsx`:
    - sign-out, switch user, and another account's data each remove an exam;
    - the notifications are planned again once it is gone (for switch user, before the session changes);
    - on sign-out, the banners are told to look again once the exam and a "Recall me" card are gone.
  - A mutation check broke the fix in 9 ways, one at a time. The tests caught every one.
  - Not checked on a phone yet. A manual check is in `mobile/TESTING.md`.

### SEC-03: The "Allow access" page for AI apps shows only the name the app chose for itself

- **Severity**: Medium. **Status**: Confirmed (code). Not reproduced against production.
- **Where**:
  - `backend/src/auth/auth.ts:198-210`: open dynamic client registration
    (`allowUnauthenticatedClientRegistration: true`).
  - `backend/src/mcp/pages.ts:24-29, 112-141`: the consent page shows `oauth_client.name` (the first 40
    characters).
- **What happens**: anyone can register an OAuth client with any name (for example "StudyMeAI Official Sync")
  and a `redirect_uri` on their own server. They then send a student an authorize link. The student signs in on
  the real StudyMeAI page and sees "Allow StudyMeAI Official Sync to use StudyMeAI?". Nothing shows where the
  access goes. If the student clicks Allow, the attacker gets a token that can read, change and delete the
  student's decks, notes, paths and reminders over MCP.
- **Impact**: account data theft or tampering through consent phishing. The student must click Allow, but the
  page gives them no way to tell a real app from a fake one. Open registration is needed for ChatGPT and
  Claude, so it can't simply be turned off.
- **Reproduction (local)**:
  1. `POST /api/auth/oauth2/register {"client_name":"StudyMeAI Official","redirect_uris":["https://attacker.example/cb"]}`.
  2. Open `/api/auth/oauth2/authorize?client_id=…&redirect_uri=https://attacker.example/cb&response_type=code&code_challenge=…`
     while signed in.
  3. The consent page names only "StudyMeAI Official".
- **Fix**:
  - Show the redirect host ("Access will be sent to attacker.example").
  - Mark apps whose redirect host isn't a known AI app (claude.ai, chatgpt.com, …) as "Unverified".
  - Refuse or flag client names that contain "StudyMe".
- **Implementation**: not started. **Verification**: test that the consent page shows the host and
  "Unverified" for an unknown client.

### SEC-04: The public offer page lets anyone test offer codes without limit

- **Severity**: Low. **Status**: Confirmed (code).
- **Where**: `backend/src/offers/page.ts:116-128` (`GET /offer/:code`, no sign-in, no limit). Compare
  `backend/src/offers/routes.ts:12-13, 75` (20 tries an hour per account).
- **What happens**: the page answers 200 for a live code and 404 for an unknown one, so it works as a free
  oracle that gets around the in-app limit. Codes are typed by an admin, like `WELCOME50`, so a word list finds
  them.
- **Impact**: anyone who finds a code can take free plan days, up to the offer's places.
- **Fix**: limit `/offer/*` per IP (once SEC-10 is solved), or make codes long and random, or open the page
  only through a link token.
- **Implementation**: not started.

### SEC-05: Open redirect in the web app's access-code gate

- **Severity**: Low. **Status**: Confirmed (run).
- **Where**: `mobile/worker/index.js:70` (`safeNext`).
- **What happens**: `next` must start with `/` and not `//`, but `/\evil.example` passes, and browsers read
  it as `//evil.example`.
- **Reproduction (run)**: `new URL(safeNext('/\\evil.example'), 'https://app.studymeai.com').href` gives
  `https://evil.example/`. See T-06.
- **Impact**: after a visitor enters the correct access code, the gate can send them to another site. This
  needs a crafted link, and the gate is temporary.
- **Fix**: parse `next` with `new URL(next, request.url)` and require the same origin, or refuse `\`.
- **Implementation**: not started.

### SEC-06: The web gate has a 5-digit default access code in the source

- **Severity**: Low. **Status**: Confirmed (code).
- **Where**: `mobile/worker/index.js:8` (`DEFAULT_CODE = '24480'`) and `:40` (a 1 s pause per wrong try, which
  doesn't stop parallel tries).
- **Impact**: the gate only hides the web app's files. The API has its own sign-in, so no student data is
  exposed. If `ACCESS_CODE` isn't set on Cloudflare, anyone who reads the repository, or tries 100,000 codes in
  parallel, gets in.
- **Fix**: require `ACCESS_CODE` (refuse every request without it), or remove the gate at launch. A longer code
  and a Cloudflare rate-limit rule would also help.
- **Implementation**: not started.

### SEC-07: Sign-up reveals whether an email has an account, and email sign-ups are never verified

- **Severity**: Low. **Status**: Confirmed (code: Better Auth 1.7.28 `api/routes/sign-up.mjs:155, 210`).
- **What happens**:
  - With `requireEmailVerification` off, signing up with an existing email answers 422
    `USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL`.
  - Any address can be registered without proving it, so someone can hold a student's email before they do.
    The real owner can recover it with a password reset.
- **Impact**: anyone can find out which addresses have accounts, and squat on an address.
- **Fix**: this is a product decision. Email verification at sign-up has been offered before. With
  verification on, Better Auth answers duplicates generically.
- **Implementation**: not started; waits for the owner's decision.

### SEC-08: Sign-in, consent and account pages send no anti-framing or CSP headers

- **Severity**: Low. **Status**: Confirmed (code).
- **Where**: `backend/src/mcp/pages.ts` (`/oauth/sign-in`, `/oauth/consent`), `backend/src/auth/pages.ts`
  (`/account/reset-password`, `/account/sign-in-problem`), `backend/src/account/pages.ts` (verify email, cancel,
  delete).
- **Compare**: admin, upload, share and offer pages all send `frame-ancestors 'none'` and a CSP.
- **Impact**: limited. Better Auth's session cookie is `SameSite=Lax`, so a page framed by another site doesn't
  get the student's session. The headers are still a cheap extra layer for the pages that give out access.
- **Fix**: add `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'; base-uri 'none'`
  and `Referrer-Policy: no-referrer` to those routes.
- **Implementation**: not started.

### SEC-09: Sync has no row or size limit per account

- **Severity**: Medium. **Status**: Confirmed (code). No load test was run.
- **Where**: `backend/src/sync/routes.ts:13` (10 MB a request), `backend/src/sync/sync.ts:79-115` (any number
  of rows a request is allowed to add).
- **What happens**: each request may add up to 1,000 rows of free-form JSON, and nothing limits requests per
  minute or rows per account. Storage plans count files only, not synced rows.
- **Impact**: one account can grow the Postgres database (Supabase) until its disk quota stops writes for every
  student. That is an outage for everyone, plus cost.
- **Fix**:
  - A per-account request limit on `/api/sync` (for example 60 a minute).
  - A cap on rows and bytes per account (for example `pg_column_size` summed when written), with a clear error.
  - Alerting on database size.
- **Implementation**: not started; the limits need the owner's numbers.

### SEC-10: Sign-in rate limits probably can't tell users apart behind Cloudflare and Railway

- **Severity**: High if confirmed. **Status**: Potential (needs the Railway log check below).
- **Where**:
  - `backend/src/auth/auth.ts:73-212`: no `advanced.ipAddress` setting.
  - Better Auth `@better-auth/core/dist/utils/ip.mjs:185-235` and `better-auth/dist/api/rate-limiter/index.mjs:235-248`.
- **What happens**: Better Auth limits sign-in (3 per 10 s), sign-up and password reset (3 per 60 s) per client
  IP. It reads only `X-Forwarded-For`, and trusts it only when it holds exactly one address. Otherwise every
  request falls into one shared bucket per path (`no-trusted-ip`), and the log shows a WARN once.
  - Through Cloudflare, `X-Forwarded-For` usually has more than one address. An attacker can always make it so
    by sending their own header.
  - So either every student shares one bucket (a few sign-ins in 10 s block everyone, and an attacker can keep
    sign-in blocked), or the bucket is per Cloudflare or Railway edge address.
  - There is no per-account limit on failed sign-ins either way.
- **Impact**: sign-in and password reset can be made unavailable for all students (denial of service). Spread
  over many addresses, password guessing faces only the per-IP limit.
- **How to confirm**: search the Railway logs for `Rate limiting could not determine a client IP`. One hit since
  the last deploy means the shared bucket is in use.
- **Fix**: needs an infrastructure decision, explained before any change.
  1. Read `CF-Connecting-IP`, and accept traffic only through Cloudflare. The `*.up.railway.app` address must
     not be reachable, or must need a secret header that Cloudflare adds.
  2. Or set `trustedProxies` to Cloudflare's and Railway's ranges.
  3. Either way, add a per-account limit on failed sign-ins (slow down rather than lock out).
- **Implementation**: not started.

### SEC-11: Some routes read request bodies with no size limit

- **Severity**: Low. **Status**: Potential (not tested).
- **Where**: `/api/files`, `/api/shares`, `/api/offers`, `/api/members`, `/api/plans` call `c.req.json()`
  without `bodyLimit`. Better Auth's routes read bodies under its own rules, which weren't checked.
- **Impact**: a very large body is read into memory and could crash the server. Most of these routes need a
  sign-in first (`requireSession` answers before the body is read), so the exposure is mainly through signed-in
  accounts.
- **Fix**: a global `bodyLimit` (for example 1 MB) on `/api/*`, with the existing larger limits where needed.

### SEC-12: The textbook reader's WebView may read local files

- **Severity**: Low (hardening). **Status**: Potential; no XSS path was found.
- **Where**: `mobile/src/components/textbook/textbook-reader.tsx:1` (`'use dom'`), and Expo's defaults in
  `node_modules/expo/src/dom/webview-wrapper.tsx:124-127` (`allowFileAccess`, `allowFileAccessFromFileURLs`,
  `originWhitelist: ['*']`).
- **What happens**: note content (written by students, AI apps or shared notes) is drawn in a `file://` page.
  React escapes text, KaTeX runs with `trust: false` (`mobile/src/components/textbook/math.tsx:29-38`), and
  links open only `http(s)` (`mobile/src/lib/note-html.ts:41`). So no injection path was found. If one appeared,
  script in this WebView could read the app's private files.
- **Fix**: keep KaTeX and React updated. Pass `allowFileAccessFromFileURLs: false` through `dom={{…}}` if Expo
  DOM still works without it (test first). Add a strict CSP in the DOM page.

### SEC-13: Over-the-air app updates are not code-signed

- **Severity**: Medium (improvement). **Status**: Confirmed (config).
- **Where**:
  - `mobile/app.json`: the `updates` block has no `codeSigningCertificate`.
  - The manifest checks for updates on every launch (`EXPO_UPDATES_CHECK_ON_LAUNCH=ALWAYS`).
  - `mobile/scripts/publish-update.mjs:28` runs `eas-cli@latest`.
- **Impact**: anyone who gets the Expo account or an `EXPO_TOKEN` can push any JavaScript to every installed
  app. The unpinned `eas-cli@latest` adds risk from the npm supply chain at publish time.
- **Fix**:
  - Turn on EAS Update code signing. The private key stays offline, and the app refuses unsigned updates. This
    needs a new build.
  - Use two-factor sign-in on the Expo account.
  - Pin the `eas-cli` version.

### SEC-14: Admin pages have no second factor

- **Severity**: Medium (improvement). **Status**: Confirmed (code).
- **Where**: `backend/src/admin/pages.ts:131-133`: an admin is a verified email in `ADMIN_EMAILS`, with a
  normal 7-day session.
- **Impact**: whoever gets an admin's password or session can grant plans, end subscriptions and see account
  details. Form tokens, CSP and framing protection are already in place.
- **Fix**: Better Auth's `twoFactor` plugin (TOTP) required for admins, and a recent sign-in (for example
  within 12 hours) for admin changes.

### SEC-15: Android template permissions the app doesn't use

- **Severity**: Low. **Status**: Confirmed (`expo config --type introspect`, see T-04).
- **What happens**: the release manifest asks for `SYSTEM_ALERT_WINDOW` ("display over other apps"), and for
  `READ_EXTERNAL_STORAGE` and `WRITE_EXTERNAL_STORAGE` (up to API 32). These come from Expo's template. The app
  never uses them. It picks files with the system pickers, which need no permission.
- **Fix**: add `"blockedPermissions": ["android.permission.SYSTEM_ALERT_WINDOW",
  "android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE"]` to `app.json`
  `android`. Check `VIBRATE` against notification behaviour before removing it. Needs a new build. The final
  merged manifest (with library permissions such as `AD_ID`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`)
  can only be checked in a built AAB.

### SEC-16: The release uses Google's sample AdMob app ID

- **Severity**: Informational (release blocker, not a vulnerability). **Status**: Confirmed.
- **Where**: `mobile/app.json:73-74`, `ca-app-pub-3940256099942544~…`.
- **Fix**: put the real AdMob app IDs in before the Play build. The ad units in `src/lib/ad-sdk.ts` fall back to
  `TestIds` too.

### SEC-17: The server checks the auth secret's presence but not its length

- **Severity**: Low. **Status**: Confirmed (code).
- **Where**: `backend/src/env.ts:532-535`.
- **Fix**: also refuse to start in production when `BETTER_AUTH_SECRET` is shorter than 32 characters.
  Don't change the production value without a plan: changing it signs everyone out and breaks the stored JWKS
  keys.

### SEC-18: Dependency advisories

- **Severity**: Low. **Status**: Confirmed (`npm audit`, T-03).
- **What was found**:
  - `cross-spawn` 7.0.6 is flagged critical: command injection on Windows only. It comes in through
    `@modelcontextprotocol/sdk`'s stdio client, which the server never uses (it serves Streamable HTTP on Linux),
    and through the app's build and test tools.
  - Everything else is moderate and in development tools only: drizzle-kit's esbuild, and jest's glob and
    minimatch.
  - No advisory affects code that runs on phones or on the production server.
- **Fix**: `npm audit fix` without `--force` (a patch update of `cross-spawn` to 7.1.x), then run both test
  suites. Leave the major-version suggestions alone; they are downgrades.

### SEC-19: Build and run hardening

- **Severity**: Low. **Status**: Confirmed (code).
- **What was found**:
  - The server container runs as root (`backend/Dockerfile`, no `USER`).
  - GitHub Actions are pinned by tag (`@v7`), not by commit SHA.
  - `/health` shows the commit and the MCP tool names (Informational).
- **Fix**: `USER node` in the Dockerfile, after checking that the image's file permissions work. Pin actions by
  SHA.

### SEC-20: TLS, HSTS and the web app's CSP were not checked

- **Severity**: Informational. **Status**: Not checked, because production probing is out of scope.
- **What is known**:
  - The release manifest allows no cleartext traffic (the Android default for the target SDK; only the debug
    manifest allows it).
  - The production profiles use `https://api.studymeai.com`.
  - The web app's `_headers` sets no CSP and no HSTS. Cloudflare may add HSTS.
- **To check**: the owner runs `curl -sI https://api.studymeai.com/health` and
  `curl -sI https://<web app>/` and looks for `strict-transport-security`.

### SEC-21: Privacy and Play items to check

- **Severity**: Informational. **Status**: Confirmed gaps (code and docs).
- **What was found**:
  - Account deletion works only in the app, signed in. Play also requires a web page where users can ask for
    deletion, and the web app is behind the access gate.
  - The data inventory (`backend/docs/legal/data-inventory.md`) must cover the ads now in the app (AdMob,
    advertising ID, consent).
  - The privacy policy and terms are still placeholders (B6).
- **Fix**: see `GOOGLE_PLAY_SECURITY_CHECKLIST.md`.

### SEC-22: Anyone can post crash reports

- **Severity**: Low. **Status**: Confirmed (code).
- **Where**: `backend/src/app-errors/routes.ts:74`. The limit is 30 a minute for everyone together.
- **Impact**: anyone can write junk lines to the log and crowd out real crash reports. Control characters are
  removed, so the log can't be forged.
- **Fix**: accept reports from signed-in apps first, or limit per IP once SEC-10 is solved.

## 4. Checked and found sound

Each item below is backed by the code cited.

| Area | What was checked | Evidence |
|---|---|---|
| Data isolation | Sync, files, shares, members, handwriting imports, AI, MCP: every query is limited to the session's user (or the plan holder for pooled counts) | `sync/sync.ts:98-152`, `files/routes.ts:95-100`, `share/routes.ts:48-93`, `members/service.ts:142,155`, `handwriting/jobs.ts:235-240` (`ownedImport`) |
| File keys | Keys are `u/<user id>/<id>`; removal refuses keys outside the user's folder; keys can't contain `..` | `files/routes.ts:21`, `uploads.ts:170`, `storage.ts:185-189` |
| Shared notes | 144-bit random tokens; pictures only from the shared note, owner's files only; page CSP with a nonce, no framing, noindex | `share/routes.ts:28-29, 121-176` |
| AI app access (MCP) | JWT checked for the `/mcp` audience; consent and client re-checked on every request; per-user limits; audit log | `mcp/routes.ts:31-90` |
| SSRF | Image downloads: https only, DNS answers checked for private ranges when connecting (rebinding-safe), redirects re-checked, size limit | `files/fetch-image.ts` |
| Account takeover paths | Only Google is trusted for account linking (Microsoft unverified-email hole closed); email change needs re-auth and a single-use link; tokens stored as SHA-256 | `auth/auth.ts:118`, `account/email-change.ts`, `account/tokens.ts` |
| Passwords | Minimum length, common-password check, HIBP k-anonymity check in production, sessions revoked on reset, 5 reset emails an hour per account | `auth/auth.ts:78-105, 129-137, 192` |
| Switch user | Only users on the caller's plan; an added user can't link a sign-in or sign up with a stand-in address; child sessions end with the parent | `members/switch.ts` |
| Admin | Verified email in `ADMIN_EMAILS`; HMAC form token per session; CSP, `X-Frame-Options`, `no-store`; values escaped | `admin/pages.ts:131-145, 383-420` |
| Rewarded ads | AdMob SSV signature checked with Google's keys; signed part only | `ads/verify.ts:64-83` |
| SQL injection | Server: Drizzle with bound parameters, no `sql.raw`. App: interpolated names are fixed table and column names; synced columns are checked against `PRAGMA table_info` | `git grep` (T-07), `mobile/src/data/sync.ts:140-200` |
| Secrets | No keys or credentials in tracked files or in any of 314 commits; `.env` ignored in both folders; only placeholders in `.env.example` | T-01, T-02 |
| Token storage (app) | Better Auth session kept in `expo-secure-store` (Android Keystore) | `mobile/src/services/auth-client.ts:9-18` |
| Android backup | `allowBackup=true`, but SecureStore's rules back up only shared preferences, minus SecureStore. The SQLite database and files are not in cloud backup or device transfer | T-04; `expo-secure-store/android/src/main/res/xml/*.xml` |
| Exported components | One exported activity (launcher plus `studyme://` and `exp+flashcards://` links); no app-declared services, receivers or providers. Library components are added when the AAB is built (verify there) | T-04 |
| Release build | R8 on (`android.enableMinifyInReleaseBuilds=true`), Hermes bytecode, release not debuggable, WebView debugging only in dev | Expo template `gradle.properties:32`, `webview-wrapper.tsx:117` |
| WebViews | Code sandbox: own origin `https://sandbox.invalid`, no navigation, no new windows, messages parsed as data only | `mobile/src/components/paths/code-sandbox.tsx:59-69`, `lib/sandbox-client.ts:57-67` |
| Logging | No tokens, cookies, passwords or emails in app logs; crash reports send no cookies and no IP is stored | T-08; `services/crash-reports.ts` |
| Ads privacy | UMP consent first; non-personalised ads only; content rating PG | `mobile/src/lib/ad-sdk.ts:51-71` |
| CI | Workflow has `contents: read` and uses no secrets | `.github/workflows/tests.yml` |

## 5. Not applicable

- **Institution or tenant isolation**: the data model has no institutions. The boundaries are the account and the
  plan's users (household), and both were checked above.
- **Push notifications**: the app schedules only local notifications. There are no push tokens and no FCM
  server key.
- **Certificate pinning**: not used, and not recommended. Cloudflare rotates its edge certificates, and pinning
  would risk locking every phone out. HTTPS with normal certificate checks is in place.
- **Root or tamper detection**: not present. Security doesn't depend on the client: credits, plans and limits
  are all enforced on the server. Play Integrity could later protect rewarded-ad credits from automated abuse.
  That is optional.
- **Native code and JavaScript bridges**: the app has no custom native modules. The DOM reader's callbacks are
  plain React props: open a note, open an `http(s)` link, select text.

## 6. Data isolation: how it was checked

The brief asks for institution-level isolation. The equivalent here is account isolation:

1. **Data routes**: every route under `/api/sync`, `/api/files`, `/api/shares`, `/api/members`,
   `/api/handwriting`, `/api/ai`, `/api/account` and `/mcp` takes the user id from the server-side session or
   token, never from the request.
2. **Queries by id**: every lookup by an id the client sends (`noteId`, `importId`, file `key`, member `id`,
   `clientId`) also filters by that user id. An unfiltered lookup either returns 404 or checks the owner right
   after (`handwriting/jobs.ts:235-240`).
3. **Public routes**: these read data only through a random token (`/s/:token`, `/api/shared/:token`,
   `/upload/:token`). Upload links are HMAC-signed with a user and attachment id and an expiry.
4. **Existing tests**: the server's suite already covers cross-account refusal for sync, files, shares, members
   and MCP. See T-09 for the baseline run.
