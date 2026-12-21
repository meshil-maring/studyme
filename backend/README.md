# StudyMeAI server

Sign-in (email + password, Google, Microsoft, Facebook), backup/sync for the StudyMeAI app, and the MCP server that
lets AI apps (ChatGPT, Claude) read and add decks, cards and notes in a user's account.

Stack: Node 22 + TypeScript (run with tsx), Hono, Better Auth (+ its OAuth provider / MCP plugins), Drizzle,
Postgres, MCP TypeScript SDK.

## Run it

```bash
cd backend
npm install
cp .env.example .env   # then set BETTER_AUTH_SECRET
npm run dev            # http://localhost:4000
```

With `DATABASE_URL` empty the server uses an embedded Postgres (PGlite) in `data/pglite/`, so no database
install is needed for development. Set `DATABASE_URL=postgres://…` for a real Postgres (Supabase in production).
Tables are created/upgraded on start-up.

When a real Postgres drops a connection (it or its pooler restarting, a network blip), the server logs
`A database connection dropped` and carries on: a request running on that connection fails, and the next one
opens a new connection. Opening a connection gives up after 10 seconds (`CONNECT_TIMEOUT_MS` in
`src/db/client.ts`), so a database that doesn't answer fails requests instead of keeping them waiting.

`npm run dev` starts only on a database on this computer: PGlite, or a Postgres on `localhost`. On any other it
says why and stops. Starting would bring that database's tables up to date and run the server's background work
on it (free trials, reminder emails, deletions), which is how production's database got this release's migrations
before the deploy (docs/pilot-checklist.md B2). To develop on another database on purpose, never production's,
set `DEV_DATABASE_HOST` to its host name. `npm start`, which production runs, doesn't check.

Point the app at the server with `EXPO_PUBLIC_API_URL` in `mobile/.env` (see `mobile/.env.example`).

## Deploys

Railway deploys `main` to `api.studymeai.com`. On each deploy it starts the new server and sends it the traffic,
then sends the old one SIGTERM. The old server refuses new connections and lets the requests in progress finish
(an AI answer can take up to 3 minutes). It stops the handwriting imports it is reading at once; the new server
picks them up again within a few minutes and doesn't read the pages already done again. Then it closes the
database and exits (`src/shutdown.ts`). Its log says `SIGTERM: stopping.` and then `Stopped in … seconds.`

How long Railway waits before it kills the old server is `RAILWAY_DEPLOYMENT_DRAINING_SECONDS`, in Railway's
Variables. Unset it is 0, which cuts off every request in progress, and the server warns about that when it
starts. Set it to `200`: the server gives requests 3 seconds less than that, to close the database before Railway
kills it. Without it (on a computer) requests get 10 seconds; a second Ctrl-C stops the server at once.

Railway sends the new server traffic only once it is up, with the health check set to `/health` (Healthcheck Path,
in the service's Settings). The server answers `/health` only after it has connected to the database
and run any new migrations, so a deploy that can't start never gets traffic: Railway marks it failed after 5
minutes and the old server keeps running. Without the check, Railway sends traffic as soon as the container
starts. Railway calls it from the host `healthcheck.railway.app`, on `PORT`, and only during a deploy; it doesn't
watch the server afterwards. It is set in the dashboard, not in a `railway.json`: Railway stops reading those
files on 2027-01-01.

## Folders

```
src/
  server.ts       starts the server
  app.ts          the Hono app: CORS, health, mounts the routes below
  env.ts          settings from environment variables
  auth/           Better Auth setup, requireSession middleware
  account/        account & profile management: /api/account routes (routes.ts), profile and display names
                  (profile.ts), profile photos (avatar.ts) and their moderation (moderation.ts), email changes
                  (email-change.ts), passwords (password.ts), devices (sessions.ts), deleting the account
                  (deletion.ts), emailed links (tokens.ts, pages.ts, emails.ts), the audit log (audit.ts)
  members/        users on one plan (Pro, Pro Max): who is on whose plan (household.ts), /api/members to add,
                  rename and remove them (routes.ts, service.ts), switching user on a device (switch.ts)
  offers/         offers of a plan: who sees one (rules.ts), /api/offers to list, open by code and take them
                  (routes.ts, service.ts, which also makes and ends them for the admin pages), and the page an
                  offer's link opens, /offer/<code> (page.ts)
  ai/             the in-app AI assistant: /api/ai routes (routes.ts), what it can do (actions.ts),
                  the provider + retries (model.ts), AI credits: prices (credit-prices.ts, price-list.ts),
                  charges, refunds and rollover (credits.ts), the India day (usage.ts); what requests really
                  cost us (pricing.ts), the per-minute throttle (throttle.ts), the request log, answer cache,
                  spend and cost reports (log.ts), output caps (output-caps.ts), handwriting drawn as PNG
                  pictures for the model to read (ink-image.ts)
  sync/           POST /api/sync: request checks (routes.ts) and the sync itself (sync.ts)
  files/          attachment files: R2 and dev-folder storage (storage.ts), upload/download links (routes.ts),
                  images from AI apps: checks (images.ts), safe link downloads (fetch-image.ts), storing,
                  upload links and clean-up (uploads.ts), the /upload/<token> page (upload-page.ts)
  mcp/            the MCP server: /mcp route (routes.ts), tools (tools.ts), study statistics for AI apps
                  (stats.ts, behind get_study_stats), reading/writing the user's
                  rows (store.ts), images on notes (note-images.ts), and the sign-in / allow-access
                  pages AI apps open (pages.ts)
  share/          links to notes: /api/shares, /api/shared and /s routes (routes.ts), what a link shows
                  (shared-note.ts), the page it opens (page.ts), and copies of the app's note renderer (app/)
  app-errors/     POST /api/app-errors: error reports from the app, each one line in the log (routes.ts)
  handwriting/    importing handwritten notes (photos, PDFs): /api/handwriting routes (routes.ts), imports in
                  the database (jobs.ts), the background reader (worker.ts), file checks and PDF pages
                  (files.ts), photo clean-up (images.ts), the AI steps (reading.ts, organize.ts, extras.ts,
                  diagrams.ts), checks (checks.ts), AI credits (ai.ts, estimate.ts)
  db/             Drizzle: connection + migrations (client.ts), tables (schema.ts, auth-schema.ts)
drizzle/          generated SQL migrations
test/             API tests (Vitest, in-memory Postgres)
```

## Sign-in providers

Email + password always works. Google, Microsoft and Facebook each turn on when both their client id and secret
are in `.env`, and the app then shows a "Continue with …" button for them. Restart the server after changing `.env`.

Every provider asks for a redirect (callback) URI. Use `{BETTER_AUTH_URL}/api/auth/callback/<provider>`, e.g.
`http://localhost:4000/api/auth/callback/google`. Add your production URL too when you deploy.

| Provider | Where | Notes |
| --- | --- | --- |
| Google | [Google Cloud console](https://console.cloud.google.com/apis/credentials) → Create credentials → OAuth client ID → *Web application* | Set up the OAuth consent screen first. While it is in "Testing", only the test users you add can sign in. |
| Microsoft | [Microsoft Entra admin center](https://entra.microsoft.com) → App registrations → New registration | Choose "Accounts in any organizational directory and personal Microsoft accounts", platform *Web*. Make a secret under Certificates & secrets. `MICROSOFT_TENANT_ID=common` lets school, work and personal accounts in; a school's tenant id allows only that school. |
| Facebook | [Meta for Developers](https://developers.facebook.com/apps) → Create app → add *Facebook Login* | Put the callback in "Valid OAuth Redirect URIs". App ID = client id, App secret = client secret. |

The browser sign-in page sends the phone back to the app through the `flashcards://` scheme (Expo Go uses `exp://`
while developing), which the server already trusts. On a real phone, `BETTER_AUTH_URL` must be an address the
phone can reach (your computer's LAN address, or the deployed server), and the provider must list that callback.

If someone signs in with Google, Microsoft or Facebook using the email of an account they already have, the sign-in
is added to that account only when the email is confirmed on both sides:
- by the provider: Google always is (it only gives addresses it has confirmed); Microsoft and Facebook only when their
  sign-in says the email is verified. A work or school Microsoft account's email is whatever its organisation typed,
  so trusting it would let anyone sign in as anyone; Facebook rarely says;
- by the account: one made with Google (or another sign-in that confirmed the email), or whose email was changed
  through the emailed link. An email-and-password sign-up never confirms its email, so no other sign-in joins it.

Otherwise the sign-in is refused (`account_not_linked`) and that person signs in the way they first did
(`test/auth.test.ts` checks each case). Signing up with any of them works as before.

A sign-in with a provider that fails (refused, cancelled at the provider, too slow) ends on
`/account/sign-in-problem` on this server (`src/auth/pages.ts`), which says why in plain words and links back to the
web app; on a phone it shows in the sign-in window, which the student closes. Better Auth's own error page is for
developers, and in production it sends the browser to this server's `/`, which is a 404.

## Forgot password

**Sign in → Forgot password?** in the app emails a link (Better Auth's `request-password-reset`). The link checks
its token and opens `/account/reset-password`, a page on this server, where the new password is chosen. It works
from any email app, on a phone or a computer. Links work once, for an hour. Changing the password signs the
account out on every device.

An account is sent at most 5 reset emails an hour (`RESET_EMAILS_PER_HOUR` in `src/auth/auth.ts`). Past that the
request gets the usual answer and nothing is sent, so nobody can keep a student's inbox filling up. Better Auth
also allows 3 requests a minute from one IP address, which it reads from `X-Forwarded-For`.

Emails are sent with [Resend](https://resend.com): set `RESEND_API_KEY` (Resend → API Keys) and `EMAIL_FROM`.
Until your own domain is verified in Resend, `onboarding@resend.dev` can only send to your Resend account's email.
In production the server warns at start while `EMAIL_FROM` is that address (an unset `EMAIL_FROM` means it). An
`EMAIL_FROM` that isn't `email@example.com` or `Name <email@example.com>` gets a warning too, and then no email is
sent at all: Resend would refuse each one, and the trial reminders would take that for a bad address.
**Without a key, while developing, the email is printed in the server's terminal**: open the link from there.

## Account & profile

Signed-in students manage their own account in the app (**Account → Profile / Security / Privacy & notifications /
Account management**). The rules live in `src/account/` (one service per job: `profile.ts`, `avatar.ts`,
`moderation.ts`, `email-change.ts`, `password.ts`, `sessions.ts`, `deletion.ts`); `routes.ts` only checks request
shapes. Better Auth stays the owner of sign-in: names and emails are written through its adapter, passwords through
its `change-password`, and its own `update-user`, `change-password`, `change-email`, `delete-user` and session
routes are closed over HTTP (`ACCOUNT_SERVICE_PATHS` in `src/auth/auth.ts`) so their checks can't be skipped.

- **Display name**: 2–50 characters after trimming, letters of any language, apostrophes, hyphens and full
  stops; names that pretend to be StudyMeAI or its staff ("StudyMe Support", "Adm1n", Cyrillic look-alikes) are
  refused. There are no usernames. Changing it changes the session, so the app and AI apps see it at once.
- **Profile photo**: JPG, PNG or WebP, judged by the file's bytes; up to `AVATAR_MAX_MB`, at least
  `AVATAR_MIN_SIDE` pixels. The server decodes it fully (damaged files are refused), turns it upright, crops it to
  the circle the student chose (sent as fractions, so it can't fall outside the photo), and re-encodes it as a
  512 px WebP plus a 128 px copy, which drops EXIF and anything hidden in the file. Photos are stored at
  `a/<user id>/<photo id>` (not in `files`, so no other route hands out links to them); the app gets 15-minute
  links to its own photo only. Old files are removed when a photo is replaced or removed.
- **Moderation** (`src/account/moderation.ts`): every photo is checked before it is stored, for sexual content,
  sexual content involving minors (stricter threshold), graphic violence, self-harm, hate symbols, threats and
  abuse. A category at or above `MODERATION_REJECT_AT` rejects it (nothing is kept; the student sees a short,
  respectful reason, never scores); at or above `MODERATION_REVIEW_AT` a second model (`MODERATION_SECOND_MODEL`)
  looks again, and if it is unsure too the photo waits, hidden, for a person. When moderation can't run (no AI
  key, provider down) photos are refused, never let through. Prompts tell the model not to identify anyone.
  Decisions and scores go to `avatar_moderation`, which no API reads.
  - `MODERATION_PROVIDER=ai` (default) uses the vision model through `AI_PROVIDER` (logged in `ai_requests` as
    `avatar-moderation`, not charged to the student). `openai` uses OpenAI's free moderation API
    (`OPENAI_MODERATION_API_KEY`); `ai+openai` uses both and keeps the higher score.
  - **Human review**: only people with the server's `.env` can review. `npm run avatar:review` lists photos
    waiting; `-- save <id>` writes one to `./review/` to look at; `-- approve <id> "<your name>"` publishes it;
    `-- reject <id> "<your name>"` throws it away. Unreviewed photos are dropped after `MODERATION_REVIEW_DAYS`.
  - **Checks cut off by thinking** (found 2026-12-11): on production, 7 of 10 checks on the free vision model
    (`nvidia/nemotron-3.5-super-vl:free`) stopped at their 4000-token limit with no answer, and the photo was
    refused as if moderation were down. A thinking model's reasoning counts against the limit.
    `npm run moderation:probe` sends this check (`checkRequest`) to a free model as it is, with its thinking
    turned down (OpenRouter's `reasoning` setting) or with a higher limit. It uses ten pictures it draws itself,
    or yours with `-- --images <folder>`, and prints how each did: answered, cut off, no scores, refused.
    Without `-- --yes` it only says what it would send. It sends at most 30 requests, to `:free` models only,
    stops after 3 failures in a row (printing what the provider answered), and logs nothing
    (`src/account/moderation-probe.ts`).
    `MODERATION_REASONING_EFFORT` (none, minimal, low, medium or high) sends that level with both models'
    checks, exactly as the probe's `effort-*` runs send it; unset, the checks are sent as before. Only
    OpenRouter gets it. A value not in that list, or `AI_PROVIDER=openai`, leaves it off, and the server says
    so at start. If the provider refuses the level, every check fails and photos are refused, so set it on
    staging and upload a photo there first.
- **Email change**: needs the current password (or, for Google/Microsoft/Facebook-only accounts, a sign-in in
  the last day). The new address gets a single-use link (1 hour) to `/account/verify-email`, a page whose button
  confirms it (mail scanners that open links can't use it up); the old address gets a notice with a link to stop
  the change (`/account/cancel-email-change`), and is told once it is done. Only then does the account's email
  change, marked verified. An address that already has an account gets the same answer (no enumeration); only
  that address is told, and it can never be confirmed. Links are 32 random bytes, stored as sha256
  (`account_tokens`); a new request replaces the old link.
- **Password**: at least `PASSWORD_MIN_LENGTH` (12) characters, at most `PASSWORD_MAX_LENGTH`, any characters
  (passphrases welcome, no composition rules); common and guessable passwords and the account's own email are
  refused, on sign-up, reset and change alike (a Better Auth `before` hook). `PASSWORD_BREACH_CHECK` (on in
  production) also refuses passwords from data breaches through Have I Been Pwned; only the first 5 characters
  of the password's SHA-1 leave the server. Changing it needs the current password, can sign out other devices
  while keeping this one, and emails a notice. Existing shorter passwords still sign in. Accounts without a
  password get a "set a password" link (the forgot-password email).
- **Devices**: lists the account's sessions (device, last active, IP; never tokens) and signs out one or all
  others. Sessions live only in the `session` table (no cookie cache), so a removed one stops working at once.
- **Privacy**: there are no public profiles; shared notes don't show the owner. Students can turn on sign-in
  alerts (an email per sign-in). Notices about email or password changes and deletion are always sent.
- **Deleting the account**: type `DELETE` and re-authenticate in the app → a single-use link (1 hour) to
  `/account/delete-account`, whose button deletes. Stored files (attachments, imported pages, photos) are removed
  from storage, then the user row, which removes everything else through `ON DELETE CASCADE`, the plan and AI
  credits included. The audit log (`account_audit_log`, `ACCOUNT_AUDIT_DAYS`) keeps that it happened (no email or
  content), and any storage keys that couldn't be removed, for clean-up by hand. `test/account.test.ts` searches
  every table afterwards: the account's id is left only there and in its profile photos' checks
  (`avatar_moderation`). Its AI requests go too, their cost first added to each day's total in `deleted_ai_spend`,
  which holds nothing about the account, so the AI ceiling and the admin overview still count it (see "AI ceiling").
  A Google Play subscription that renews is stopped, so nobody is charged for an account that is gone (the app says
  so first; if Google can't be reached, the hourly check tries again). What was bought stays in `play_purchases`,
  without whose it was.
- **Limits**: `ACCOUNT_SENSITIVE_PER_HOUR` email/password/deletion requests and `AVATAR_UPLOADS_PER_HOUR` photos
  per user per hour (in memory, like `AI_PER_MINUTE`). Better Auth's own rate limit covers `/api/auth/*`.
- **Audit**: every change (name, photo, email, password, sessions, deletion) is written to `account_audit_log`,
  with ids and counts only, never passwords, tokens or addresses.

**Deploying it**: migration `0011_account` adds four tables (safe while the old version runs). Set
`RESEND_API_KEY`/`EMAIL_FROM` (the flows depend on email), an AI key (or `OPENAI_MODERATION_API_KEY` with
`MODERATION_PROVIDER=openai`) for photo uploads to work, and check that the vision model takes images. The
in-app API also needs `PATCH` and `DELETE` through CORS (already allowed).

## API

| Route | What it does |
| --- | --- |
| `GET /health` | `{ ok: true }` |
| `GET /api/config` | `{ providers: ['google', 'microsoft', 'facebook'], passwordMinLength }`, the sign-in providers that are set up |
| `POST /api/app-errors` | An error report from the app, no sign-in → 204, once it is a line in the log (see "App error reports"). `400` when it isn't one, `413` over 16 KB, `429` over 30 a minute from all apps together |
| `/api/auth/*` | Better Auth: `sign-up/email`, `sign-in/email`, `sign-in/social`, `get-session`, `sign-out`, … |
| `POST /api/sync` | Signed-in only. Body `{ cursor, changes[] }` → `{ cursor, changes[], more }` |
| `POST /api/files/uploads` | Signed-in only. `{ id, size, mimeType }` → `{ key, url }`: PUT the file to `url` with that `Content-Type` and exactly `size` bytes. `413 { error, code: 'storage_full', usedBytes, limitBytes }` when it doesn't fit in the plan's storage, `429` over `FILE_UPLOADS_PER_HOUR` links an hour |
| `POST /api/files/uploads/complete` | Signed-in only. `{ id }` → `{ key }`, once the server has checked the uploaded file |
| `POST /api/files/download-urls` | Signed-in only. `{ keys[] }` → `{ urls: { key: url } }`, for the user's own files |
| `GET /api/ai` | Signed-in only. `{ enabled, actions[], prices, usage: { used, limit, left, rollover, resetsAt } }`, in AI credits: `prices` gives each action's price on each model it can use, `{ smart?, fast? }` (see "AI credits") |
| `POST /api/ai/<action>` | Signed-in only. Runs one AI action → its result plus `usage` (and `cached: true` for a kept answer, `replayed: true` for an answer given again for its `Idempotency-Key`; at the AI ceiling, `usage.ceiling`), or `{ error }` to show the student. `?fresh=1` skips kept answers, `?model=fast` asks for the lighter version |
| `/api/handwriting/*` | Signed-in only. Importing handwritten notes from photos and PDFs (see "Importing handwritten notes") |
| `GET /api/plans` | `{ currency: 'INR', plans[] }`: every plan's current terms, cheapest first, for anyone (see "Plans") |
| `GET /api/plans/mine` | Signed-in only. `{ plan, source, endsAt, usage }`: the plan the user has now (`source` is `free`, `trial`, `grant`, `offer` or `play`; a `play` one also has `renews` and `period`), `usage.storage` = `{ usedBytes, limitBytes }` (and `keptUntil` once a date is set, see "File storage"), `usage.mcp` = `{ writesToday, limit, resetsAt }` and `usage.ai` = `{ used, limit, left, rollover, resetsAt }` |
| `POST /api/billing/play/purchases` | Signed-in only. `{ purchaseToken }` → the plan, as `GET /api/plans/mine` gives it. `409 purchase_other_account`, `422 purchase_not_active` or `unknown_product`, `502 play_unreachable`; `503 billing_off` while `BILLING_PLAY` is off (see "Buying a plan") |
| `POST /api/billing/play/notifications` | Google Pub/Sub only (checked): a purchase changed → 204 |
| `GET /api/offers` | Signed-in only. `{ offers[] }`: the offers the account sees now, the soonest to end first; none for a user a main account added (see "Offers") |
| `POST /api/offers/unlock` | Signed-in only. `{ code }` → `{ offer }`: opens an offer by its code, so it shows on Plans. `404 no_such_code`, `429` after 20 codes in an hour, or why it can't be taken (as below) |
| `POST /api/offers/<id>/take` | Signed-in only. Takes an offer of free days → the plan, as `GET /api/plans/mine` gives it. `403 added_user` or `bought_before`, `404 no_such_offer`, `409 not_started`, `taken`, `has_it`, `billing_off` or `buy_it` (a Google Play offer is taken by buying), `410 ended` or `full` |
| `GET /offer/<code>` | The web page an offer's link opens: what it gives, until when, and a button that opens it in the app. `404` for no such code, `410` once it ended or is full |
| `POST /mcp` | MCP (Streamable HTTP, stateless). Needs an OAuth access token from the flow below |
| `GET /.well-known/oauth-protected-resource/mcp` | Where AI apps find the authorization server (RFC 9728) |
| `GET /.well-known/oauth-authorization-server/api/auth` | Authorization server metadata (RFC 8414) |
| `/api/auth/oauth2/*` | OAuth: `register` (dynamic client registration), `authorize`, `consent`, `token`, … |
| `GET /oauth/sign-in`, `/oauth/consent` | The pages a user sees while connecting an AI app |
| `GET /account/reset-password` | Choose a new password (from a forgot-password email) |
| `GET`, `PATCH /api/account/profile` | Signed-in only. The profile (name, email, photo links, sign-in methods, choices); `{ name }` changes the display name |
| `PATCH /api/account/privacy` | Signed-in only. `{ signInAlerts }` |
| `POST`, `DELETE /api/account/avatar` | Signed-in only. POST the photo's bytes, `?x=&y=&size=` the crop (fractions) → `200 approved`, `202 review` or `422 rejected` with a message. DELETE removes it |
| `POST /api/account/email/change` | Signed-in only. `{ newEmail, password? }` → emails a confirmation link |
| `POST /api/account/email/verify` | `{ token }` from the email (no session) → the new email is the account's |
| `POST /api/account/email/cancel` | `{ token }` from the old address's notice, or signed in with no token |
| `POST /api/account/password/change` | Signed-in only. `{ currentPassword, newPassword, confirmPassword, signOutOtherDevices }` |
| `POST /api/account/password/reset` | Signed-in only. Emails the user a link to set or reset their password |
| `GET /api/account/security` | Signed-in only. Sign-in methods, devices, a waiting deletion |
| `GET /api/account/sessions`, `DELETE /api/account/sessions/<id>`, `POST /api/account/sessions/revoke-others` | Signed-in only. Devices signed in to the account |
| `POST /api/account/delete/request`, `/delete/cancel` | Signed-in only. `{ confirmation: "DELETE", password? }` → emails a deletion link |
| `POST /api/account/delete/confirm` | `{ token }` from the email (no session) → deletes the account |
| `GET`, `POST /api/members` | Signed-in only. Who is on the plan: `{ users[], plan: { name, maxUsers }, manage, canAdd, addProblem }`. POST `{ name }`, main account only: adds a user → `201` with `added` (its id), or `403 plan_locked`, `409 plan_full` or `name_taken` (see "Users on one plan") |
| `PATCH`, `DELETE /api/members/<id>` | Main account only. `{ name }` renames a user it added; DELETE removes one, and everything in theirs |
| `POST /api/auth/members/switch` | Signed-in only. `{ userId }` → `{ user }`, with the session cookie for that user on this device. `404 NOT_ON_PLAN`, `403 SIGN_IN_MAIN`, `401 MAIN_SIGNED_OUT` |
| `GET /account/verify-email`, `/account/cancel-email-change`, `/account/delete-account` | The pages account emails link to; a button on each does the change |
| `GET`, `POST /upload/<token>` | One-time page to upload an image an AI app asked for (see "Images in notes") |
| `GET /api/shares/<note id>` | Signed-in only. `{ link }`: the note's share link, or `null` (see "Shared notes") |
| `POST /api/shares` | Signed-in only. `{ noteId }` → `{ link }`, made the first time. `409 { error: 'not_synced' }` until the note has synced |
| `POST /api/shares/stop` | Signed-in only. `{ noteId }` → `{ stopped }`. The link stops working for good |
| `GET /api/shared/<token>` | The shared note as a StudyMe file (JSON), for "Save to my notes" in the app. `404` when the link is gone |
| `GET /s/<token>` | The web page a share link opens. `/s/<token>/files/<id>` sends its pictures on to a short-lived storage link |

## App error reports

The app reports its errors to this server, with no outside service (`src/app-errors/routes.ts`; the app's side is
`mobile/src/services/crash-reports.ts`). It reports each error that shows an error screen, and each one nothing
caught, which on a phone closes the app: that report goes first, and the app waits 1.5 seconds at most for it.
Each report is one line in the server's log. To find them, search Railway's log for `App crash` (the app closed)
or `App error`:

```
App crash (not caught, android 1.0.1, update 0667dbdc-… on preview, at /note/[id]): TypeError: … | at … | at …
```

In brackets: what caught it (`one screen`: that screen's error screen showed; `whole app`: the app's; `not
caught`), the platform and the app's version, `development` for a development build, the EAS update and its
channel, and the screen by its file, never which note. Then the error and the top 10 lines of its stack. Nothing
says whose app it was: no account, IP address or device. An error's message could still quote something the
student wrote (see docs/legal/data-inventory.md).

A report is at most 16 KB, and the server logs 30 a minute from all apps together, refusing the rest. The app sends
each error once, and 20 at most before it is opened again. Stacks from phones are places in the compiled app
(`index.android.bundle:1:2345`), not files and lines: the source maps that would translate them aren't kept.
Not reported: errors in the phone's own (native) code, promises that fail with nothing to catch them, and errors
on a phone that is offline at the time.

## Plans

What each plan gives, in one place (`src/plans`). Prices are in rupees, kept in paise:

| Plan | Monthly | Yearly | AI credits a day | MCP changes a day | Storage | Also |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Free | ₹0 | – | 3 | 10 | 100 MB | ads (see "Ads") |
| Starter | ₹79 | ₹490 | 10 | 50 | 200 MB | study music, background sounds, themes |
| Plus | ₹159 | ₹1,590 | 15 | unlimited | 300 MB | Starter's, and learning paths, Memories, advanced reminders |
| Pro | ₹499 | ₹4,990 | 100 | unlimited | 1 GB | Plus's, and advanced AI; up to 3 users |
| Pro Max | ₹1,999 | ₹19,990 | 500 | unlimited | 10 GB | Pro's; up to 5,000 unused credits carry over; up to 5 users |

All plans: unlimited notes and flashcards. "Unlimited" MCP changes means no daily limit; the per-minute limits
(`MCP_PER_MINUTE`, `MCP_WRITES_PER_MINUTE`) still apply to everyone.

- **Versions.** The `plan_versions` table keeps every version of every plan; migration `0013_plans` put in the
  price list above as version 1 (the same as `LAUNCH_PLANS` in `src/plans/catalog.ts`; `test/plans.test.ts` checks
  the database, the code and `GET /api/plans` against it). A change is the plan's next version
  (`publishPlanVersion`, which refuses terms that can't be sold); a version row is never edited or deleted.
- **Who has which plan.** `subscriptions` holds a user's plans with a start, an optional end and a revoked time:
  a free trial, a plan given by hand (`addSubscription`) or one bought through Google Play. `planOf(db, userId)` gives the
  highest plan in force (and of the same plan, the one that runs longest); with none, Free. A subscription keeps the
  version it started on, so a price rise doesn't change a running period; Free users always get Free's newest version.
- **Free trial** (`src/plans/trial.ts`). Every account gets 7 days of Starter (`TRIAL_DAYS`; 0 = no new trials)
  once, ever, with no card: a `trial` subscription, and a unique index (`subscriptions_one_trial_idx`) refuses a
  second one, even after the first ended or was revoked.
  - It starts at sign-up, however the account was made (Better Auth's user-created hook). If that fails, the sign-up
    still works and the hourly sweep starts the trial instead.
  - The same sweep, which also runs each time the server starts, gives a trial to every user who never had one. So
    **accounts made before trials existed start theirs the first time the new server runs**, on launch day.
  - When it ends the account is on Free again. Nothing is deleted. What doesn't fit Free's limits stays: files
    over 100 MB can all still be opened, but nothing new is stored until there's room.
- **Trial reminder emails**, through Resend (see "Forgot password"). The hourly sweep sends them:
  - "ends in 3 days" on day 5 and "ends tomorrow" on day 7, with the end time in India time and what Free gives
    instead;
  - not when the trial was revoked or another plan carries on when it ends;
  - a missed one is skipped once the next is due.

  A row in `subscription_emails`, written just before sending, keeps two servers from sending the same one. Each run
  sends at most 1,000, 0.6 s apart, to stay under Resend's rate limit.
  - An email Resend refuses for good (400/422, usually a bad address) isn't tried again; its error is kept in that
    row.
  - Any other failure (Resend down, its rate or daily limit, a key it doesn't accept) stops the run, and the next
    hour tries again while the reminder is due. So does an `EMAIL_FROM` the server can't read (nothing goes to
    Resend), rather than every reminder being refused for good.
  - In production without `RESEND_API_KEY` the reminders wait: none is marked sent.

  **Existing users' trials all start in the same hour, so their reminders all fall due together on day 5 and day 7:
  check your Resend plan's daily limit.** There's no way to buy a plan yet: once billing exists, the emails need a
  "keep Starter" button (marked PLACEHOLDER in `trialReminderEmail`).
- **What reads them so far.** Storage comes from the plan (see "File storage"), and so do AI apps' daily changes
  (see "Daily changes" under MCP) and the AI credits a day, with Pro Max's rollover (see "AI credits"), and two of
  the features (below). Nobody can buy a plan yet; plans are given on the admin pages (see "Admin").
- **Feature locks** (`src/plans/features.ts`). Two features are checked: **learning paths** and **Memories** (Plus
  and up at launch; the admin pages can change which plans have them). Below a plan with them:
  - **No new learning path.** The `path_plan` AI action (a new path's roadmap) answers 403
    `{ error, code: 'feature_locked', feature: 'learning_paths' }` before anything is asked, kept or charged; AI apps'
    `generate_learning_path` and `create_learning_path` are refused with the same message.
  - **No questions newly put in Memories.** A quiz tab from an AI app (`add_note_tab`) or a handwriting import is
    saved out of Memories; `in_memories: true` on a quiz that isn't in Memories is refused.
  - **What the student already has keeps working**, so nobody loses anything on launch day (the trial is Starter,
    which has neither): their paths go on (lessons, practice, calendar, reminders, every other path tool and action),
    and a quiz already in Memories stays in, edited or not, until they take it out.
  - The message names the cheapest plan that has it ("needs Plus or higher; this account is on Starter") and what
    still works. The app checks the same (mobile README, "Plans and AI credits").
  - **Study music and background sounds** (Starter and up, the free trial included; migration
    `0026_themes_and_sounds`) are checked by the app alone: its study sounds are files on the website, which no
    server check stands in front of. Free sees them locked (mobile README, "Plans and AI credits").
  - **Themes** for notes and flashcards (Starter and up) aren't built yet; the feature is there so they can be
    locked from the start. Advanced reminders and advanced AI are in the plans but checked nowhere: they aren't
    defined yet.
- **Buying a plan** (`src/billing`, [docs/billing-design.md](docs/billing-design.md)): the server's side of Google
  Play billing is built and **off** (`BILLING_PLAY`), and the app has no Buy button. It waits for the Play Console
  account.
  - The server asks Google about every purchase the app or a notification names, and trusts neither. A purchase is a
    row in `play_purchases`, and gives its buyer a `play` subscription that ends when the paid period does.
  - Each renewal moves that end on; a payment on hold, a pause or a refund ends it at once.
  - The hourly sweep asks again about purchases near their end, ones Google wasn't told about yet, and every other
    live one once a day, in case a notification was lost.
  - The terms, the privacy policy and tax are placeholders, listed in [docs/legal/README.md](docs/legal/README.md);
    search the code for `PLACEHOLDER (Gate 4`.
- **Before the pilot**: [docs/pilot-checklist.md](docs/pilot-checklist.md) (blockers, deploy order, checks by hand,
  what to watch, rolling back) and [docs/pilot-test-report.md](docs/pilot-test-report.md) (the test results).
- **Undo.** Deploy the previous version (it doesn't read these tables), then run the SQL in the header of
  `drizzle/0013_plans.sql`.

### Users on one plan

Pro is for up to 3 people and Pro Max for up to 5, the main account included: `maxUsers` in each plan's terms (1 on
the others; the admin pages change it with the rest). Like profiles: one plan, and everyone's own notes.

- **Who they are** (`src/members/household.ts`). The main account, the one that signs in and has the plan, adds users
  by name. Each is an account of its own, a `user` row with its own notes, decks, quizzes, files and study history,
  linked to the main account in `account_members`. It has no email: a stand-in, `<id>@users.studymeai.invalid`, that
  can never receive mail (the mailer refuses it too). It has no password and no sign-in of its own: linking Google,
  Microsoft or Facebook to it is refused, and nobody can sign up with an address like it.
- **What they share.** Everything about the plan goes by the main account, the plan holder: which plan it is, and one
  pool, for everyone on it, of AI credits (rewarded ads' included, with one daily limit), file storage (and the
  files kept over Free after a paid plan, "How long files over the limit are kept") and AI apps' changes a day.
  Subscriptions and free trials are only ever the main account's: an added user gets no trial and can't buy a plan,
  and the admin pages give plans to main accounts only.
- **Switching** (`src/members/switch.ts`). A device signs in as the main account. `POST /api/auth/members/switch`
  makes the device's session another user's on the plan: a session whose `parent_session_id` is the main account's
  session there, which stays as it was. Switching back puts that session back, so re-authentication, which goes by
  when the main account signed in, isn't fooled.
  - An added user's session ends with its parent (the foreign key): signing out (which signs the whole device
    out), the main account signing that device out from another, a password reset, deleting the account.
  - While it is in use, its parent is kept alive with it.
  - The app switches as it would sign out and in: it syncs, removes the user's data from the device, switches, and
    downloads the other user's (mobile README, "Users on one plan").
- **What only the main account does.** Adding, renaming and removing users. Email, password, devices, privacy
  choices and deleting the account are the main account's: those `/api/account` routes answer an added user 403
  `added_user`. An added user changes its own name and photo.
- **Room.** Only adding needs room. Users added before a plan got smaller (or ended) stay and go on working, as
  people's files and study history stay when a plan gets smaller.
- **Removing.** The main account removes a user, which deletes everything in theirs, as deleting an account does,
  and signs out a device where they are the one using the app. Deleting the main account deletes its users first;
  the database refuses the other order.
- **Admin pages.** Accounts, sign-ups and the numbers per plan count main accounts, with their users' use. An
  account's page says who added a user, or lists the users a main account added.
- **Undo**, only while nobody has added a user: deploy the previous version, then run the SQL in the header of
  `drizzle/0024_plan_users.sql`.

### Ads

On a plan whose terms have `ads` (Free at launch), the phone app shows two kinds of Google AdMob ads (`src/ads`;
the app's side is in mobile/README.md, "Ads"). Both are kept away from studying:

- **Break ads**: one full-screen ad at most every `ADS_BREAK_MINUTES` (120), and only when the app is at a break
  (leaving a study session, a quiz or a review), with an ad already loaded. The app asks `POST /api/ads/break`, which
  says yes only when the last one was at least that long ago, and then sets it to now (`ad_breaks`), so two phones
  or a reinstall don't bring them sooner. A new account's first is a whole interval after the app first asks, and
  watching a rewarded ad starts the interval again.
- **Rewarded ads**: the student chooses to watch one for `ADS_REWARD_CREDITS` (1) AI credit, up to
  `ADS_REWARDS_PER_DAY` (3, 0 = none) a day. The credits add to that India day's allowance only (`bonus` in the
  usage, counted in `left`; never carried over). **Only Google gives them:** when an ad is watched to the end,
  AdMob calls `GET /api/ads/reward` with a callback signed with its key (server-side verification). The server
  checks the signature against Google's keys (`src/ads/verify.ts`, kept a day, loaded again for a new key at most
  every 5 minutes), then adds one `ad_rewards` row per transaction id, so a callback sent again pays nothing. The
  day's limit is checked with the student's `ad_breaks` row locked. A signed callback answers 200 whatever it gave
  (or Google sends it again); a bad signature 403.
- `GET /api/ads` (signed in) gives `{ ads: false }`, or `{ ads: true, breaks: { everyMinutes, nextAt }, rewards: {
  perDay, today, left, credits } }`.
- **To switch it on in AdMob:** on the rewarded ad unit, turn on server-side verification with the callback URL
  `https://api.studymeai.com/api/ads/reward`, and press Verify URL (it answers 200). Without it the ads still show,
  but no credits arrive.
- The app user id AdMob passes back is the account id: Google learns which StudyMeAI account watched the ad.
  Account deletion removes both tables' rows.
- **Admin:** the overview's "Ads for AI credits, last 7 days" counts ads watched, accounts and credits given a day;
  an account's page shows today's credits from ads next to its plan's. Break ads aren't counted (only the last one's
  time is kept).

### Offers

Admins make offers on the admin pages (`/admin/offers`), and the app shows each main account the ones that are for it,
on Plans (`src/offers`; the app's side is in mobile/README.md, "Offers").

- **What one gives.** Either its plan free for 1 to 366 days from when the account takes it: a subscription with
  source `offer`, on the plan's newest version, that counts like any other (the best plan in force wins; when it ends
  the account is on its next best plan, else Free). Or a Google Play offer that sells the plan for less: its base plan
  (monthly or yearly) and its id in the Play Console, where its price and how long that lasts are set. That kind is
  taken by buying the plan with it, so it shows only while plans can be bought (`BILLING_PLAY`), and needs the app's
  Buy button, which isn't built ([docs/billing-design.md](docs/billing-design.md), "Offers").
- **Who sees it**, each as the admin picks it, together:
  - **a first purchase**: only accounts that never bought a plan through Google Play (a test purchase counts);
  - **a link or a code** (3 to 32 letters, digits and hyphens, in any case): only accounts that opened its link,
    `<server>/offer/<code>`, or typed the code on Plans. The link's page says what it gives, and opens it in the app
    on Android, else in the web app. A code is never used for a second offer. An account can try 20 codes an hour;
  - **a share of accounts** (1 to 100%): the same accounts every time, picked by a hash of the offer's and the
    account's ids, so two offers for 20% don't go to the same fifth. Not with a code: a code is for whoever has it;
  - **places**: it closes once that many accounts took it, and shows how many are left. They are counted with the
    offer's row locked, so two at once never take more than there are;
  - **dates**: from a day until the end of a day, India time (blank: from now, until an admin ends it).
- **For every offer.** Only main accounts see and take offers: a user a main account added gets none and is told to
  switch to the main account, and what the main account takes is for everyone on its plan. An account takes an offer
  once. An offer is hidden when it would give nothing: free days of a plan the account already has, or a better one,
  for at least as long; a lower price for a plan it already pays for, or a better one, through Google Play.
- **Bought with a Google Play offer** (`src/billing/play.ts`): Google says which offer a purchase used. When it is one
  of ours on the same plan and base plan, the buyer takes a place (of several offers on the same Play offer, the one
  they opened by its code, else the newest live one), even past the places or when it wasn't shown to them: Google
  charged its price all the same. So make the offer in the Play Console with "Developer determined" eligibility,
  for the app alone to decide who is offered it.
- **Kept.** `offers` (made and ended by admins, never edited) and `offer_claims`, per offer and account: when it
  opened the link or typed the code, when it took the offer, and the subscription or purchase that gave. Making and
  ending one are rows in `admin_actions`. Deleting an account deletes its claims; the places it took stay taken.
- **Not stopped:** someone making new accounts to take an offer of free days again. Places and dates limit what that
  can cost.
- **Undo**, only while no offer has been taken: deploy the previous version, then run the SQL in the header of
  `drizzle/0025_offers.sql`.

## Admin

Pages at `/admin` for seeing who is on which plan and how much they use, changing plans and giving them by hand
(`src/admin`), server-rendered like the sign-in pages.
Only accounts whose **verified** email is in `ADMIN_EMAILS` (commas between; case doesn't matter) can open them;
anyone else signed in gets "can't open the admin pages", and someone signed out is sent to `/admin/sign-in` (email
and password, or Google, Microsoft or Facebook when they're set up). **Without `ADMIN_EMAILS` the pages don't exist (404).**

- **Every page** has the pages in a column on the left (Overview, Accounts and each plan; along the top on a phone),
  with who is signed in and Sign out; a box to find an account by email or name (the Accounts page has its own
  filters); then this month's AI spend against the AI ceiling (see "AI ceiling") with a bar, amber from 80% and red
  once it is reached. Light or dark as the computer is set (`src/admin/look.ts`); the style, logo and icons are all
  in the page, as its Content Security Policy allows nothing from anywhere else.
- **Overview** (`/admin`), its numbers in `src/admin/stats.ts`. Each account counts once, on the plan `planOf` gives
  it now; days are India days. At the top: accounts (and how many are new in the last 7 days), active in the last 7
  and 30 days, and AI credits used today; then paying, on a free trial, given a plan, from an offer and on Free. Then:
  - **accounts on each plan**, and how they have it: a free trial, given by an admin, free days from an offer, paid
    through Google Play, or a licence tester's test purchase (no money); with how many were active in the last 7 days;
  - **how much each plan uses**: today's AI credits against what the plan gives, accounts out of them today, accounts
    that used AI in the last 7 days; AI credits, requests, what their AI really cost us (failed answers included,
    priced as the AI ceiling prices them; deleted accounts aren't in it) and AI apps' changes in the last 30 days;
    and storage against what the plans give, with accounts 80% full or more and over it;
  - sign-ups and accounts that used AI on each of the last 30 days, as charts (hover or arrow keys for a day's
    number), with every number in a table under each;
  - free trials: running, ending in the next 3 days, and ended in the last 30 days, with what those accounts are on
    now; plans paid through Google Play: monthly or yearly, renewing or not, test purchases apart, and what they
    come to a month at list prices (the Play Console has what was really paid);
  - the 10 accounts that used AI most in the last 30 days; each plan's newest version; AI requests for the last 7
    days (accounts, requests and credits charged; what every request really cost us, failed answers and
    profile-photo checks included, and how much of it was failed answers, counted as the AI ceiling counts it, so
    this month's days add up to the spend at the top); accounts flagged in the last 30 days for over
    `MCP_FLAG_WRITES_PER_DAY` changes from AI apps (flagged only, never blocked); and the last 20 things admins did.

  **Active** and **last seen**: the app used the account's sign-in (Better Auth notes it at most once a day) or an
  AI app worked in it (`mcp_audit_log`, kept `MCP_AUDIT_DAYS`).
- **Accounts** (`/admin/users`): every account, 50 a page, with when it joined, its plan now and how it has it,
  when it was last seen, today's AI credits, its AI credits, requests and AI apps' changes in the last 30 days, and
  its storage. Find one by part of its email or name; show one plan, or one way of having it; sort by newest, last
  seen, AI credits, storage or AI apps' changes. A whole email address, searched for or as `?email=`, goes
  straight to the account.
- **A plan** (`/admin/plans/free` … `/admin/plans/pro_max`): its versions, and a form for its next one: name, monthly
  and yearly price (₹, up to 2 decimals), AI credits a day, AI apps' changes a day (blank: no daily limit), storage,
  rollover, ads and features. Nothing is edited: publishing adds the next version (`publishPlanVersion`). Plans given
  from then on get it; **subscriptions already running keep theirs**, and the page shows how many each version has.
  **Free is different: everyone on Free gets a new Free at once**, so its page says so. Each change needs a note
  and a ticked box saying who gets it; unchanged terms, terms that can't be sold and a form made from an older
  version (someone published meanwhile) are refused, and nothing is published.
- **An account** (`/admin/users/…`, from the list or `?email=…`): its plan, today's AI credits, changes from AI apps
  and storage; its use: when it was last seen, devices and browsers signed in, AI apps connected, AI credits,
  requests, failed requests and what they cost us in the last 30 days, AI apps' changes, files, and how many notes,
  cards and other records it keeps (counts only: nothing it wrote is shown), with each day of the last 30 that had
  use; and all its subscriptions, including ended ones. **Give a plan** (Starter to Pro Max, for 1 to 3,660 days or until it is
  ended) or **end one early** (it is revoked; the account falls back to its next plan, else Free). Both need a note.
  A plan paid for through Google Play says whether it renews, and can't be ended here: Google would go on charging.
  Cancel or refund it in the Play Console, and it ends here by itself. Free days from an offer say which offer.
- **Offers** (`/admin/offers`; see "Offers" under "Plans"): a form for a new one (its name and a line for students,
  its plan, free days or a Google Play offer, who sees it, places, its first and last day, and a note), and every
  offer, newest first: what it gives, who sees it (with how many accounts opened its code), when, places taken, and
  whether it runs, with **End now** (a note again). Nothing about an offer is changed once made: end it and make
  another. Its link is under its name, to copy.
- **Kept.** Every publish, plan given, plan ended, offer made and offer ended is a row in `admin_actions`: who, when, which account, what it
  was before and after, and the note. Rows stay when the admin's account is deleted (the admin's email is kept with
  them) and go with the account they were about.
- **Timing.** Every page an admin opens carries a `Server-Timing` header (`src/admin/timing.ts`): the browser's
  developer tools (Network, then the page's Timing) show how long the signed-in check, this month's AI spend, the
  page's database queries and building the page took on the server. Nobody else gets it, nor does a form's answer.
- **Safety.** Every form carries a token made from the admin's session (HMAC with `BETTER_AUTH_SECRET`), so another
  site can't post one; a form from before the admin signed in again says "This form has expired". The pages are never cached,
  indexed or shown in a frame (`Cache-Control: no-store`, `X-Robots-Tag`, `X-Frame-Options`,
  `Content-Security-Policy`). Everything typed or stored is escaped.
- **Not here yet**: prices for Google Play (Gate 4, billing), refunds, and changing an account's email or deleting it
  (the account's own settings do that).
- **Undo.** Remove `ADMIN_EMAILS` to switch the pages off (and the AI ceiling's emails with them). To take the table away too, deploy the previous version,
  then run the SQL in the header of `drizzle/0017_admin.sql`.

### Launch check

`npm run launch:check` says whether plans, AI credits and the free trial came up as they should on a database
(`src/admin/launch-check.ts`): on staging during the rehearsal, and on production right after the deploy
(docs/pilot-checklist.md). One line a check, PASS, WARN, FAIL or INFO, and it exits 1 on a FAIL:

- **Migrations**: how many of the code's migrations ran, as the server judges it (the newest one recorded in
  `drizzle.__drizzle_migrations`); FAIL while some haven't, WARN when the database has met newer code.
- **Plans**: every plan has a version, with its AI credits a day.
- **Free trials**: every account has had one, and how many are running; WARN for accounts without one (the server
  starts them when it starts and every hour, none while `TRIAL_DAYS` is 0).
- **AI credits**: no charge held longer than the stale-charge sweep allows (30 minutes); WARN otherwise.
- **For information**: the last 24 hours' AI requests (answered, failed, cut off, kept answers) and trial reminder
  emails (sent, refused for good).

It reads only: it doesn't bring the tables up to date, asks no AI and sends no email. A check that can't run (a
table not there yet, a refused connection) is a FAIL that says why. It uses `DATABASE_URL` and `DATABASE_CA_CERT`
like the server, from `.env` or, winning over it, set in the terminal for the one command: set both for the database
you mean (a certificate for another database, or for none, makes the connection fail).

## AI assistant

The app's own AI assistant (separate from connecting ChatGPT or Claude below) writes notes, improves
them, and makes flashcards, key points and practice questions. It goes through
[OpenRouter](https://openrouter.ai), so the model can be changed without touching code:

```
OPENROUTER_API_KEY=sk-or-…                     # https://openrouter.ai/keys; without it the app says "coming soon" (the server warns at start in production)
AI_MODEL=anthropic/claude-sonnet-5.5           # writes and improves notes
AI_FAST_MODEL=anthropic/claude-haiku-5.5       # flashcards, key points, questions
AI_VISION_MODEL=                               # reads handwriting from pictures; must take images (default: AI_MODEL)
AI_MODEL_PRICES=                               # $ prices of models not built in, for what requests really cost us: model=input/output, ...
AI_PER_MINUTE=10                               # requests per user per minute (0 = no cap)
AI_CACHE_HOURS=24                              # how long kept answers are reused (0 = never)
```

**Another provider.** `AI_PROVIDER=openai` with `AI_API_KEY` and `AI_BASE_URL` uses any
OpenAI-compatible API instead (OpenAI, Groq, Together, a local Ollama at `http://localhost:11434/v1`, …);
`AI_MODEL` / `AI_FAST_MODEL` are then that provider's model names. (`AI_API_KEY` / `AI_BASE_URL` also
work for OpenRouter, in place of the `OPENROUTER_` names.) Only OpenRouter reports cost; with another
provider, tokens are logged and cost is left empty. The provider is behind one function type
(`AiModel` in `src/ai/model.ts`), so adding one that isn't OpenAI-compatible is one function there.

Only signed-in users can use it (guests are asked to sign in), and each request costs **AI credits** (see
"AI credits" below). What a request really cost us is worked out separately, for margins only: the cost the
provider reported (OpenRouter does), else its tokens at the model's price. Claude Haiku 5.5 and Sonnet 5.5 have
US dollar prices built in (`src/ai/pricing.ts`, Anthropic's published rates); `AI_MODEL_PRICES` adds others, and
a model without one is priced at the dearest (the server warns at startup). Each request's `max_tokens` is the
action's own limit, lowered to a measured cap per action and model in `src/ai/output-caps.ts` (`npm run ai:caps`
below). On the way, each request:

1. is checked against the action's input schema (400 with a message if not);
2. counts towards a per-minute cap kept in the server's memory (429 with `Retry-After` when over);
3. for actions marked `cache`, is answered from `ai_cache` if the same user made the same request
   within `AI_CACHE_HOURS` (no AI credits used, `cached: true`; the app sends `?fresh=1` for a new
   one). Kept answers are per user, and removed hourly once older than that;
4. has its price in AI credits taken (or is refused, see "AI credits"), then goes to the provider. A busy
   provider (429), a network failure, a 5xx or an empty answer is retried once after a short wait; a timeout
   or a cut-off answer is not;
5. is written to `ai_requests`: action, model, outcome (`ok`, `cached` or `error` with the message
   shown), tokens, cost in dollars as the provider reported it, time taken, and the currency the student's
   plan is priced in (`INR` for every plan). The student's text is not stored, and nor is where the student
   is: `country` stays empty until Google Play billing reports it (`docs/billing-design.md`). An answer that
   came back but couldn't be used (cut off, empty, unreadable) is logged as an error with its tokens and
   cost, since the provider charged for it, and a try that was retried gets its own row; the student pays
   nothing for any of them.

### AI credits

Each plan gives AI credits a day (see "Plans": Free 3, Starter 10, Plus 15, Pro 100, Pro Max 500), reset at
midnight India time (IST). Every AI request, in the assistant or a handwriting import, costs a **set price in
AI credits** for its action and model, whatever it really cost us: provider tokens and dollars are never what a
student pays (`src/ai/credits.ts`, `src/ai/credit-prices.ts`).

- **Prices.** `CREDIT_PRICES` in `src/ai/credit-prices.ts`: action → model (as named in `AI_MODEL`,
  `AI_FAST_MODEL`, `AI_VISION_MODEL`) → whole credits. **Decided 2026-12-11: production runs every request on
  the free model `nvidia/nemotron-3.5-super-vl:free`, and every request on it costs 1 credit.** It costs us
  nothing; what runs out is OpenRouter's quota for free models, shared by every student: 20 requests a minute,
  and 50 a day, or 1,000 once the account has bought US$10 of credits (OpenRouter's "Limits" page, read
  2026-12-11). A request on any other model has no price yet and costs the placeholder, `UNPRICED_CREDITS`:
  1 credit on `AI_FAST_MODEL` and 20 on any other. For a paid model, price each action from `npm run ai:caps`
  (below). The server warns at startup while any request in use has no price, and
  won't start with a price that isn't a whole number of 0 or more. A request costs its price once for every
  started 20,000 input tokens (`INPUT_BLOCK_TOKENS`, estimated from its messages on the high side: 1 token per
  3 plain characters, 1 per other character, 5,000 per picture or PDF page), so pasting in a book costs more
  than a page; nearly every request is one block. Changing a price is a code change and a deploy.
- **Charge.** Before the AI is asked, the price is taken from today's allowance, then (on Pro Max) from the
  credits carried over. The user's `credit_balances` row is locked meanwhile, so two requests at once can't both
  take the last credits. If it doesn't fit, the AI isn't asked: `429` with `code: "out_of_credits"`, the credits
  `needed` and `left`, `resetsAt`, and, for an action that normally uses the smart model, `lighter: { model:
  "fast", needed }` when its Haiku version would fit (sent again with `?model=fast`). The `error` text leaves the
  lighter version out: every app build shows it as it is, and builds from before 2026-12-10 can't ask for it.
  Newer builds offer it from `lighter`.
- **Kept or given back.** An answered request keeps its price; one that fails, or whose answer can't be used,
  gets all of it back, to where it came from. A charge left by a server that stopped mid-request is given back
  by the hourly sweep after 30 minutes. A request running past midnight counts on the day it started.
- **Ledger.** Every movement is a row in `credit_ledger`: each charge (`held` while it runs, then `charged` or
  `refunded`) with its action, model and what the request really cost us (`cost_micro_usd`, never charged to
  anyone), and each day's credits carried over. `ai_usage` keeps each user's India day: requests answered
  (`count`), credits taken (`credits`, running requests included) and their real cost (`micro_usd`). Both costs
  are of charged requests only, kept for margins, and nothing reads them: the AI ceiling, the admin pages and
  `npm run ai:caps` count `ai_requests`, which has every request's cost, failed answers included.
- **Retries.** A request sent with an `Idempotency-Key` header (1 to 100 characters, made by the app once per
  request) is charged once: sent again with the same key, action, model asked (`?model=fast` or not; the AI
  ceiling's fast model doesn't change it) and input within a day, it gets the first answer back (`replayed: true`, nothing charged), `409` (`code: "still_running"`) while the first is
  still being answered, and `422` (`code: "key_reused"`) for a different request. A key whose request failed is
  free again; keys, and the answers kept with them, are let go after a day. The app sends one with every request
  and keeps it for an hour when the answer never came, for its Try again (mobile/README.md, "Plans and AI credits").
- **Rollover (Pro Max).** Each finished day's unused credits on a plan with rollover are carried over, up to the
  plan's `rolloverCap` (5,000); today's credits are spent first. Credits carried over can be spent only on a plan
  with rollover: moving to another plan keeps them, unspendable, until the user is back on one. Days are carried
  over the next time the user's credits are looked at (a year back at most), each by the plan the user had at
  the day's end.

Answers carry `usage: { used, limit, left, rollover, cost, resetsAt }`: credits used and left of today's
allowance (`limit`), credits carried over (`null` on a plan without rollover), this request's price, and when
the allowance resets. `GET /api/ai` gives `usage` without `cost`, and `prices`: each action's price on each
model it can use (`smart`, its normal model; `fast`, its lighter version or only model), for input up to one
block.

**What it costs.** `npm run ai:costs` (or `npm run ai:costs -- 7` for the last 7 days) prints each
user's requests, tokens and cost from `ai_requests`, most expensive first, and the total, then what deleted
accounts' requests cost over those days (kept only as day totals, see "AI ceiling"). It only reads: on a
database without `deleted_ai_spend` yet (production before this release's deploy) it leaves that line out.

**Output caps and credit prices.** `npm run ai:caps` (or `-- 7` for 7 days) prints, from `ai_requests`, each
action's output tokens by model (50th and 99th percentile, most) with a suggested cap (25% over the 99th
percentile, in steps of 500), as lines for `OUTPUT_CAPS` in `src/ai/output-caps.ts`; and what a request really
cost us, by action and model (mean, 90th percentile, most; the provider's reported cost, else the tokens at the
model's price), with a suggested price in AI credits, as lines for `CREDIT_PRICES`. A suggested price covers the
answered and failed requests' cost over the blocks of input charged, at $0.0003 a credit (`CREDIT_MICRO_USD`),
rounded up, at least 1. It has no margin: the margin is what a credit sells for in each plan. It only reads:
like every script, it doesn't bring the tables up to date, and it makes no AI requests. A cap
lowers what a request may write, and so what it can cost us; an answer that would run past it is cut off, which
is an error the student isn't charged for. Answers cut off this way are logged as errors with their tokens and
cost: they are in the failed cost and so in the suggested prices, but not in the output tokens, which count answered
requests only. Rows logged before migration `0019` have no tokens for them. The first table also counts them ("cut
off", found by the message the student was shown, so older rows count too), and an action with cut-off answers only
is listed as well. Where more than 1% of an action's requests on a model were cut off, its 99th percentile
understates what answers need, so no cap is suggested for it: it is listed apart, to find out why the answers ran
long. A cap can only lower the action's own limit, so one that needs more room needs that limit raised in code.
An action whose requests on a model all failed gets no suggested price, and is listed apart with what the failures
cost. Last, it lists every request in use (the server's startup warning, `src/ai/price-list.ts`) that would still
have no price once its lines are in, under the configured model names: those keep the placeholder until priced by
hand or measured. Each action on the smart model can also run on the fast one (the lighter version, and the AI
ceiling), so it needs a fast price too, even with few requests there to measure. Then it shows what a day's credits
buy on each plan at those prices (and the placeholder): how many of each request, today's credits only. The plans
come from `plan_versions`, or from the launch plans in `src/plans/catalog.ts` on a database without that table yet
(production before migration `0013`).

**Requests at once.** `npm run credits:race -- --yes` checks, on a real Postgres database, that AI credits hold
up when requests come at the same moment (`src/ai/credit-race.ts`): charges against a few credits, charges where
only one fits, one request sent many times with the same `Idempotency-Key`, and one refund sent many times. The
tests can't show this, because PGlite has a single connection. It makes a few throwaway accounts
(`credit-race-…@example.invalid`) and deletes them with all their rows; it touches no other account, makes no AI
requests and doesn't change the tables. It reads `DATABASE_URL` (and `DATABASE_CA_CERT`) from the environment
only, never `.env`, and without `--yes` it only says what it would do. `--requests=2..9` sets how many go at once
(8 by default). Exit code 0 when every line says PASS.

The server only returns text: the
app shows it to the student to check, then saves it on the device and syncs it like anything else,
with "StudyMeAI AI" as its author.

| Action | Body | Answer |
| --- | --- | --- |
| `make_note` | `{ topic, source?, level?, length: short\|medium\|detailed, instructions? }` | `{ title, body }` |
| `enhance_note` | `{ title, body, mode: improve\|simplify\|expand\|shorten\|fix\|examples\|custom, instructions? }` | `{ body }` |
| `ask_selection` | `{ title, body?, passage, request }` (`passage` = selected text, `body` = context, `request` = what the student typed) | `{ kind: 'rewrite', text }`, `{ kind: 'answer', text }` or `{ kind: 'flashcards', cards }` |
| `summarize` | `{ title, body, format: quick\|detailed\|exam\|key_points\|definitions\|last_minute, length: short\|medium\|long, source: note\|folder, instructions? }` | `{ body }`. Kept in the cache, so the same request gives the same summary without using a daily request (`cached: true`); `?fresh=1` for a new one. Quick, detailed and exam use `AI_MODEL`, the rest `AI_FAST_MODEL` |
| `quiz` | `{ title, body, source: note\|folder\|notes, types: [mcq\|true_false\|fill_blank\|short_answer\|long_answer\|conceptual], count (3–30), difficulty: easy\|medium\|hard, instructions? }` | `{ questions, dropped }`. Every question is checked first (`checkQuestions`): right shape for its kind, one clear answer (4 different options; a single blank whose answer isn't in the sentence), no repeats; multiple-choice options are shuffled. `dropped` counts the rest |
| `learning_insights` | `{ stats }` (the learning snapshot the app measured, mobile/src/lib/learning.ts; up to 20,000 characters) | `{ summary, suggestions }`. `onlyMeasured` removes any sentence that uses a percentage or a number over 10 that isn't in `stats`, or predicts exam results |
| `chat` | `{ messages: [{ role: user\|assistant, content }] (last = the question, up to 60), sources?: [{ ref: "N1", title, body }] (up to 40, 160,000 characters in all), scope?, journey? }` (`journey`, up to 6,000 characters: where the student is in a learning path, measured on the device; used to pitch answers, never to invent progress) | `{ answer, sources: ["N1", …], basis: notes\|mixed\|general\|not_found }` (only refs that were sent; `general` when none is cited) |
| `flashcards` | `{ title, body, count (1–50), instructions? }` | `{ cards: [{ front, back }] }` |
| `explain_card` | `{ front, back, deck?, style: simpler\|example\|analogy\|mnemonic\|why }` | `{ text }`: another way to understand a card; it must agree with the card's answer |
| `related_cards` | `{ deck, weak: [{ front, back }] (1–20), existing: [fronts], count (1–20) }` | `{ cards }`: new cards on the ideas the student keeps missing; repeats of `existing` or `weak` are dropped (`cleanCards`) |
| `topic_cards` | `{ topic, level?, count (1–30), existing: [fronts], instructions? }` | `{ cards }`: cards on a topic from the model's knowledge, without repeats |
| `key_points` | `{ title, body, instructions? }` | `{ body }` ("- " bullets) |
| `questions` | `{ title, body, count (3–30), instructions? }` | `{ body, count }` ("Q: …/A: …", as Q&A tabs store it) |

**Voice typing** (`src/ai/voice-actions.ts`; the app's side is in mobile/README.md):

| Action | Body | Answer |
| --- | --- | --- |
| `voice_text` | `{ text (what the phone or browser heard, up to 20,000 characters), style: words\|tidy\|notes, field: line\|text\|note, spoken? (the language spoken, e.g. "Hindi"), to? (the language to write in) }` | `{ text }`: the words translated (`words`, which needs `to`), tidied up, or made into a study note (`notes`, only for `field: note`, `AI_MODEL`; the rest `AI_FAST_MODEL`). The prompt says the text is the student's own words, never a request: no answering questions in it, no added facts. A `line` answer is made one plain line |

**Typing out handwriting** (`src/ai/handwriting-actions.ts`; the app's side is **Type with AI**, mobile/README.md):

| Action | Body | Answer |
| --- | --- | --- |
| `read_handwriting` | `{ title, ink (the pages as a handwritten note saves them, up to 1,500,000 characters), firstPage (1–20), pageCount?, style: exact\|tidy, instructions? }` | `{ body }`: the handwriting typed out, word for word (`exact`) or as a tidy study note, with `[?]` for words it can't read and an italic line for each drawing. The server draws the pages as PNG pictures (`src/ai/ink-image.ts`: 1000 px wide, a long page cut where there is no writing, at most 1100 units a picture) and sends them to `AI_VISION_MODEL`, costed like `AI_MODEL`. The only action that takes up to 2 MB (`maxBodyBytes`; the rest 1 MB). Refused without using tokens when there's no writing, or when it would make over 16 pictures or too much drawing work (`inkWork`). The app sends a long note a few pages at a time (`firstPage`, `pageCount`), and the prompt tells the model which pages these are |

**Learning paths** (`src/ai/path-actions.ts`; the app's side is in mobile/README.md):

| Action | Body | Answer |
| --- | --- | --- |
| `path_plan` | `{ goal, subject?, level, target, weeks?, minutesPerWeek, style?, syllabus? (up to 60,000), instructions? }` | `{ plan, totals }`: stages → modules → topics and projects. `checkPlan` keeps sizes in bounds (80 topics, 10–480 min), drops repeats and prerequisites that are unknown, the topic itself or in a later module, breaks loops, and orders each module so a topic comes after what it needs. One daily request |
| `path_lesson` | `{ path, topic, prerequisites, language?, depth: standard\|simpler\|deeper, style?, instructions? }` | `{ body, keyPoints }`; refused unless it has the required sections (`checkLesson`). Cached |
| `path_exercises` | `{ path, topic, language?, kinds: [mcq\|coding\|problem\|assignment\|mini_project\|project], count (1–10), difficulty, lesson?, avoid, focus?, instructions? }` | `{ exercises, dropped }`. `checkExercises`: coding ones need a function name, 3+ tests that call it with JSON answers, some visible and some hidden, and a solution the prompt and starter code don't give away. The app then runs each solution against its tests and keeps only those that pass |
| `path_code_review` | `{ exercise, code, run: { ran, testsRun, testsPassed, failures, error? }, attempt }` | `{ summary, issues, improvements }`: the run results are stated as facts; code blocks over 6 lines are removed (`withoutSolutions`) so it never hands over the answer |
| `path_review_answer` | `{ exercise: { kind, title, prompt, rubric }, answer }` | `{ met, score, passed, feedback, improvements }`: the AI only says which rubric points are met; the score (and pass at 70%) is worked out here |
| `path_insights` | `{ snapshot }` (measured on the device, up to 20,000 characters) | `{ summary, suggestions }`, filtered by `onlyMeasured` like `learning_insights` |

**Calendar** (`src/ai/reminder-actions.ts`; the app's side is the Calendar's **Plan with AI**, mobile/README.md):

| Action | Body | Answer |
| --- | --- | --- |
| `plan_reminders` | `{ request (up to 1,000 characters: what the student typed), today (the phone's YYYY-MM-DD), now? (minutes after midnight), day? (the day open on the Calendar), things: [{ kind: deck\|note\|folder\|quiz\|path, id, title }] (up to 400) }` | `{ reminders, message, dropped }`: reminders and exams shaped like the app's `ReminderDraft`, plus an exam's `revisionDaysBefore` and `revisionMinute`. The model gets the next 28 days with their weekdays (so "next Friday" lands right) and the student's things as numbers, never their ids; `checkPlanned` drops one-offs on days that have passed and anything without a title or a real date, keeps repeats and alerts in bounds, and links only to things that were sent. `message` is the AI's note to the student, or its question when it planned nothing. `AI_FAST_MODEL` |

To add an action, add it to `ACTIONS` in `src/ai/actions.ts` (or `PATH_ACTIONS` in `src/ai/path-actions.ts`,
`REMINDER_ACTIONS` in `src/ai/reminder-actions.ts`, `VOICE_ACTIONS` in `src/ai/voice-actions.ts`,
`HANDWRITING_ACTIONS` in `src/ai/handwriting-actions.ts`; `src/ai/registry.ts` lists them all) with its input schema, prompt, how to read the answer and `fast` or
`smart` model, then call it from the app with `runAi` (mobile/src/services/ai-api.ts). `tier` may be a
function of the input, and `cache: true` lets the same request be answered from the cache. `vision: true`
sends it to `AI_VISION_MODEL` (its messages may then carry pictures as `image_url` parts), and
`maxBodyBytes` lets it take a bigger body than 1 MB.

### AI ceiling

The most a month's AI may cost us, every user together: `AI_MONTHLY_BUDGET_USD`, in US dollars (`src/ai/ceiling.ts`).
Months are India months, like the days of AI credits. Unset, there is no ceiling, and in production the server warns
when it starts. The month's spend is what `ai_requests` says its answered and failed requests cost us (what the
provider reported, else the tokens at `AI_MODEL_PRICES`; kept answers cost nothing), read at most once a minute.
Deleted accounts' requests count too: when an account is deleted, what its requests cost is added to each India day's
total in `deleted_ai_spend` (`forgetRequests` in `src/ai/log.ts`, in the same statement that deletes them), which
holds nothing about the account, so deleting an account doesn't lower the month's spend or the admin overview's days.
Once it reaches the ceiling, until the month ends:

- **AI on the free plan pauses**: `POST /api/ai/<action>` answers 503 with `code: 'ai_paused'`, `resumesAt` (the
  next month's first midnight in India) and `usage`, before anything is charged, asked or logged. The app shows the message.
  A kept answer to the same request (a summary asked for before, see "AI assistant") is still given, since it costs
  nothing, and so is a request answered before the pause and sent again with its `Idempotency-Key` (or `409
  still_running` while it is being answered). While paused, the per-minute limit doesn't count requests.
- **Reading handwriting pauses for everyone** (`read_handwriting`, and handwriting imports: making, starting and
  retrying one answer the same 503; one being read stops with `errorCode: 'ai_paused'`, keeping the pages read so
  far, and finishes without its summary or redrawn drawings if it was past them). It needs the vision model, which
  has no cheaper version.
- **Everyone else** (free trials, plans given by an admin) **gets the fast model**, at its price in AI credits, whatever
  they asked for.
- Profile photo checks are never paused (they keep the app safe), but what they cost counts. AI apps (MCP) ask no AI.

The student is told: every `usage` (`GET /api/ai`, `GET /api/handwriting`, `POST /api/handwriting/estimate`, and
each AI answer or refusal that has one) carries `ceiling: { kind: 'fast' | 'paused', message, resumesAt }`, what the
ceiling does to their AI other than reading handwriting, and has none the rest of the time. The app shows `message`
under the AI credits line on each AI screen; app versions before it show nothing.

`ADMIN_EMAILS` get one email when the spend reaches 80% and one at 100% (only the 100% one when both are reached at
once). The server checks every hour, and keeps what it sent in `ai_ceiling_alerts`, so a restart or a second server
doesn't send it again; an email that can't go out is tried again the next hour. After `AI_MONTHLY_BUDGET_USD` changes,
both alerts can come again that month. Emails need `RESEND_API_KEY` in production. Every admin page shows the spend.

Because the spend is read once a minute, and requests already being answered aren't stopped, the month can end a
little over the budget. **PLACEHOLDER:** once payments exist, the ceiling is meant to be 40% of last month's kept
revenue (revenue × 0.72); see docs/billing-design.md. To switch the ceiling off, remove `AI_MONTHLY_BUDGET_USD`.

## Importing handwritten notes

In the app: **Create → Import handwritten notes**. The student picks photos (or takes them with the camera)
and PDFs, puts the pages in order, chooses how they become a note, and the server reads them in the
background. The app shows each page next to what was read, with the words the AI wasn't sure of
highlighted; the student checks and corrects it, then saves it like any other note (on the device, then
sync), into the folder they chose, with the extra tabs and, if they want, the original pages attached.

```
HANDWRITING_MAX_PAGES=20          # pages in one import
HANDWRITING_MAX_FILES=20          # files in one import
HANDWRITING_IMPORTS_PER_HOUR=10   # imports one user may start an hour
HANDWRITING_ACTIVE_IMPORTS=2      # imports one user may have being read at once
HANDWRITING_CONCURRENCY=2         # imports this server reads at the same time (3 pages each at once)
HANDWRITING_KEEP_DAYS=7           # days an unsaved import and its files are kept
HANDWRITING_WEB_DIAGRAMS=1        # reference pictures of drawings from Wikimedia Commons (0 = off)
AI_VISION_FALLBACK_MODEL=         # optional: tried once when AI_VISION_MODEL can't read a page
```

Photos (JPG, PNG, WebP) can be up to `MAX_IMAGE_MB`, PDFs up to `MAX_FILE_MB` (and 300 pages), and
both count towards the user's plan storage, like attachments.

**The steps.** Each import is a row in `handwriting_imports`; its files are in `handwriting_import_files`
and its pages, in the student's order, in `handwriting_import_pages`.

1. *Upload.* Files go straight to storage through a 15-minute link, as attachments do, under
   `u/<user>/<file id>`, with a `files` row (so they count towards plan storage and are cleaned up). When
   the app says one is uploaded, the server reads it and checks what it really is, never trusting its
   name or type (`files.ts`): a JPEG, PNG or WebP that opens, or a PDF that opens without a password;
   anything else is removed and refused (`415`).
2. *Preparing.* A photo is turned upright (from its orientation tag), cut to the sheet of paper when it
   clearly lies on a darker background (`findPageBox`), its contrast stretched, and made at most 2000 px
   (`images.ts`, with sharp). A PDF page is taken out as a one-page PDF (pdf-lib) and sent as a PDF
   (OpenRouter passes it to the model, which reads it itself).
3. *Reading* (`reading.ts`, `AI_VISION_MODEL`, a few pages at once): the model types out exactly what is on
   the page, with LaTeX for formulas (`\ce{}` for chemistry), marks `[[?guess]]` where it isn't sure, `[?]`
   where it can't read, and `[[DIAGRAM n]]` where a drawing is, which it describes (and boxes) in a JSON part
   of its answer. The answer is in sections (`===META===`, `===TEXT===`), so LaTeX never has to survive
   JSON escaping; the JSON is checked with a schema.
4. *Organizing* (`organize.ts`, `AI_MODEL`, 4 pages a request): the pages become a note in the chosen mode —
   `exact` (no AI here: the note is the transcription), `structured` (headings, lists, definitions,
   examples, tables, Q&A, in the student's words), `clean` (spelling, shorthand and grammar fixed) or `exam`
   (definitions, key points, formulas and worked examples set out for revision). Its marks must be kept:
   guesses it wrote out without their brackets are marked again (`keepMarks`).
5. *Checking* (`checks.ts`, no AI): each page's note is compared with what was read — guesses that lost
   their mark, unreadable parts or content that went missing, numbers that weren't on the page — and
   formulas with a guess in them or that look broken are listed. With the AI's own notes (smudged,
   cut off, hard to read) these are what the student is asked to check.
6. *Finishing*: in one request (`extras.ts`, `AI_MODEL`, JSON) a title, a short revision summary, and the
   note's tabs when the note has enough for them — Key points, Questions & answers, and a Quiz (multiple
   choice, true or false, fill in the blank; checked by `checkQuestions`). Nothing in them may use an
   uncertain part. Then each drawing (`diagrams.ts`, up to 4): the student's own drawing is cut out of the
   photo and kept in its place, and next to it goes a reference picture from Wikimedia Commons whose title
   fits, credited ("Provided by Wikimedia Commons (author, licence)", with its page as the image's source
   link; only pictures on `upload.wikimedia.org` whose page is an https link on wikimedia.org are used) — or,
   if none fits, the AI redraws the student's drawing as SVG, captioned as redrawn by AI.
   Nothing is made up: a drawing with neither keeps the student's drawing or its description.

**Background work** (`worker.ts`). Starting an import only queues it (`202`); the server reads up to
`HANDWRITING_CONCURRENCY` imports at a time, each taken with `FOR UPDATE SKIP LOCKED`. Everything is saved as
it is done, so an import that stops — cancelled, out of AI credits, the AI down, or the server restarted —
carries on from there when retried, and no page is read or paid for twice. A running import updates
`heartbeat_at`; every minute the server queues again imports whose heartbeat stopped two minutes before (a
restart or deploy). A page the AI can't read after two tries is reported and the rest of the note is kept;
when no page can be read, or the AI is down, the import fails with a message and `errorCode`
(`out_of_tokens`, `ai_paused` (the AI ceiling, see "AI ceiling"), `ai_unavailable`, `unreadable`, `internal`).
Cancelling aborts its AI requests.

**AI credits.** Each AI request is paid for like the assistant's (`ai.ts`, see "AI credits"): its set price
taken first (the import stops, `out_of_tokens`, when the next request's price doesn't fit; a page whose price
doesn't fit while other pages are being read waits for them instead, in case one fails and gives its credits
back), kept once the answer has been read and checked, given back if it fails, and logged in `ai_requests` as
`handwriting-import:read`, `:organize`, `:extras` or `:draw` (also their keys in `OUTPUT_CAPS` and
`CREDIT_PRICES`). A page read on `AI_VISION_FALLBACK_MODEL` costs the vision model's price. Before starting (and
retrying), the server estimates the cost in credits from the page count, mode and options (`estimate.ts`: pages
read; batches organised, one per 4 pages or, for dense pages, one per page; the extras; up to 4 drawings) and
refuses with `429` (`code: "out_of_credits"`, the estimate, `needed`, `left`, `resetsAt`) when the student has
less left today than the low estimate or the first request's price. The import's `tokensUsed` is what its
requests cost, in AI credits (column `credits`; `cost_micro_usd` is what its answered requests really cost us,
which nothing reads: `ai_requests` has every request's cost).

**Security.** Every route needs a signed-in user and finds only that user's imports and files (another
user's import is "not found"); ids are the app's UUIDs, and one already used by someone else is refused.
Files are reached only through short-lived signed links; the AI key and storage keys never leave the
server. Limits: pages and files per import, imports an hour and at once, file sizes, the plan's storage, the
daily AI credits, 64 KB request bodies. Unsaved imports, and their files, are removed after
`HANDWRITING_KEEP_DAYS`; saving keeps the files the note uses for good and removes the rest.

| Request | Body | Answer |
| --- | --- | --- |
| `GET /api/handwriting` | | `{ enabled, modes, limits: { maxPages, maxFiles, maxImageBytes, maxPdfBytes, webDiagrams }, usage }` |
| `POST /api/handwriting/estimate` | `{ pages, mode, options }` | `{ estimate: { low, high }, usage }` |
| `GET /api/handwriting/imports` | | `{ imports }`: the user's recent unsaved imports, newest first, to pick one up again: `{ id, status, stage, mode, title, folderId, pageCount, pagesDone, error, createdAt, updatedAt }` |
| `POST /api/handwriting/imports` | `{ id, title?, folderId? }` | the import (the same one when asked again with its id). `429` over `HANDWRITING_IMPORTS_PER_HOUR` |
| `GET /api/handwriting/imports/<id>` | | the import: `status` (`draft`, `queued`, `processing`, `ready`, `failed`, `cancelled`, `saved`), `stage` (`preparing`, `reading`, `organizing`, `checking`, `finishing`), `pagesDone`/`pageCount`, `error`, `errorCode`, `tokensUsed`, `files`, `pages`, and once ready `result`: `{ title, summary, tabs, diagrams, checks, pages: [{ number, fileId, pdfPage, text, … }], originals }` |
| `POST /api/handwriting/imports/<id>/files` | `{ id, name, size, mimeType }` | `{ file, upload: { key, url } }`: PUT the file to `url`. Draft imports only |
| `POST /api/handwriting/imports/<id>/files/<fileId>/complete` | | `{ file }` with `kind` (`image`, `pdf`), size or `pageCount`; `415` when it isn't a photo or PDF |
| `POST /api/handwriting/imports/<id>/files/<fileId>/remove` | | `{ ok }` |
| `POST /api/handwriting/imports/<id>/start` | `{ pages: [{ fileId, pdfPage? }], mode, options: { summary, keyPoints, qa, quiz, formulas, diagrams, keepPages }, title?, folderId? }` | the import, `202` (or `200` when it had started already). `429` when the AI credits left or imports at once don't allow it, `503` when the AI isn't set up |
| `POST /api/handwriting/imports/<id>/cancel` | | the import |
| `POST /api/handwriting/imports/<id>/retry` | | the import, queued again from where it stopped (failed or cancelled ones) |
| `POST /api/handwriting/imports/<id>/saved` | `{ noteId, keepFiles: [file ids] }` | the import, `saved`. Keeps the listed files for good (pages, drawings, pictures), removes the rest |
| `POST /api/handwriting/imports/<id>/discard` | | `{ ok }`: the import and its files are removed (a saved import's files stay with its note) |

## Connect an AI app (MCP)

The connector URL is `{BETTER_AUTH_URL}/mcp`. The app shows it under **More → Connect AI**.

**Learning paths through ChatGPT** (create, preview, approve, schedule, exercises, progress, updates), the
security around it (revocation, rate limits, audit log) and ChatGPT plan requirements:
[docs/chatgpt-learning-paths.md](docs/chatgpt-learning-paths.md).

How connecting works: the AI app calls `/mcp`, gets a 401 pointing to the metadata above, registers itself
(dynamic client registration), and opens `/oauth/sign-in` in the browser. The user signs in, taps **Allow** on
`/oauth/consent`, and the AI app gets a short-lived JWT access token (plus a refresh token) that only works for
`/mcp` and only for that user. The token's client name ("ChatGPT", "Claude") is saved on the notes it writes.

Tools: `list_decks`, `get_deck`, `create_deck`, `add_cards`, `list_folders`, `list_notes`, `get_note`,
`create_note`, `add_good_to_know`, and for images `upload_image`, `attach_image_to_note`,
`create_note_with_images`, `list_note_attachments`, `remove_note_attachment` (below). To change what is
there: `update_deck` (name, description, rename or delete card groups), `delete_deck`, `update_cards`,
`move_cards`, `delete_cards`, `update_note` (only the fields given; `tags` and `good_to_know` replace),
`move_notes`, `delete_notes`, `rename_folder`, `move_folder`, `delete_folder` (`src/mcp/edits.ts`). They follow
the app's rules: deleting marks rows deleted, a deck takes its cards and groups and a folder everything inside
it, folder names in one place differ, a folder can't go inside itself, a note has at most 3 tags. Each call
saves all or nothing. Changing and deleting tools are marked destructive, so AI apps ask the user first.
What the tools write goes into `synced_rows` like a device's changes, so the app picks it up on its next sync.
`GET /health` lists them, to check what a deploy serves.

**Calendar** (`src/mcp/reminder-tools.ts`, the work in `src/mcp/reminders.ts`): `list_reminders` (those still to
come with the next day each falls on, or with `from`/`to` the days in a range, or `include_past`), `add_reminders`
(up to 20: reminders and exams on a day, at a time or all day, repeating daily, on weekdays or monthly until a day,
reminding some minutes before, opening a deck, note, folder, quiz or learning path by id or by name, or the due
flashcards or Memories; an exam's `revision_days_before` plans "Revise for …" reminders before it; kind
`study_session` is a study session from `time` to `end_time`, the app's kind `study` with `end_minute`),
`update_reminders` (only the fields given; a study session moved without `end_time` keeps its length; `done_on` ticks days off; `revision_days_before` plans an exam's revision
days again, replacing those still to come) and `delete_reminders` (an exam takes its revision days with it). Rows
are the app's own (`mobile/src/data/calendar-reminders.ts`), with the AI app's name in `created_by`, and follow the
app's rules (`mobile/src/lib/calendar-reminders.ts`). Days and times are the student's local ones: the tools take
`time_zone` (remembered, like the learning path tools) to know the student's today, refuse a one-off on a day that
has passed ("check the year"), and don't add the same reminder twice when an AI app retries. Things to ask:

- "Using StudyMeAI, my chemistry exam is on 15 January at 9:00. Put it on my calendar and plan revision 7, 3 and
  1 days before it at 17:00, opening my Chemistry deck. My time zone is Asia/Kolkata."
- "Remind me to study my Biology deck every weekday at 17:00 until the end of next month."
- "Every evening at 20:30, remind me to revise my due flashcards."
- "What's on my StudyMe calendar this week?"
- "Move my chemistry exam to the 20th and plan the revision again."
- "I did today's Biology session, tick it off."
- "Delete the reminder to read my Photosynthesis note."

### Daily changes

How many changes AI apps may make in a day is the plan's `mcpWritesPerDay`: 10 on Free, 50 on Starter, no daily
limit from Plus up (see "Plans"). The rules are in `src/mcp/quota.ts`, counted in `mcp_usage`:

- **Reads never count.** These 12 tools only read: `get_study_stats`, `list_decks`, `get_deck`, `list_folders`,
  `list_notes`, `get_note`, `list_note_attachments`, `get_user_learning_preferences`, `generate_learning_path` (its
  draft is not saved to the account), `preview_learning_path`, `get_learning_progress`, `list_reminders`. The other
  29 change something and count: creating, editing, moving and deleting decks, cards, notes, tabs, attachments,
  folders, learning paths and reminders, and `upload_image`.
- **One call is one change**, however many records it touches: `add_cards` with 200 cards, or `delete_notes` with 50,
  counts once. Each call in a JSON-RPC batch counts on its own.
- **Only changes that work count.** A change is counted before it runs, so two at once can't both take the last one,
  and given back when it fails (an error answer or an exception).
- **Retries.** Every changing tool takes an optional `idempotency_key`. Sent again with the same key (for a day), a
  change gets its first answer back without being made or counted again, even when the day's changes are used up;
  the same key with other arguments, or for another tool, is refused. A change that failed lets its key go, so it
  can be tried again. Sent again while the first is still being made, it is told so; a key whose answer was never
  saved (the server stopped mid-change, or saving the answer failed after the change was made) is free again after
  10 minutes. Keys live in `mcp_idempotency` and are removed after a day by the hourly sweep.
- **When the day's changes are used up** the tool answers with an error the AI app can relay: "Today's 10 changes
  from AI apps on the Free plan are used up, so this change was not made. Reading still works, and changes can be
  made again after midnight India time (in …)." It is logged as `refused` with `{ reason: 'daily_limit' }`.
- **Days start at midnight India time**, like AI credits. `GET /api/plans/mine` gives `usage.mcp` =
  `{ writesToday, limit, resetsAt }` (`limit: null` = no daily limit).
- **No daily limit is not no limit.** `MCP_PER_MINUTE` and `MCP_WRITES_PER_MINUTE` apply on every plan. A paid
  plan's day with more than `MCP_FLAG_WRITES_PER_DAY` changes (default 2,000) is flagged for review
  (`mcp_usage.flagged_at`, and a line in the server log); nothing is blocked.

### Try it with ChatGPT or Claude on your computer

ChatGPT and Claude call the server from the internet, so `localhost` won't do. Open a tunnel and use its https
address as the server's public URL:

```bash
cloudflared tunnel --url http://localhost:4000    # or: ngrok http 4000
# prints e.g. https://quiet-river-1234.trycloudflare.com
```

1. In `backend/.env` set `BETTER_AUTH_URL=https://quiet-river-1234.trycloudflare.com` and restart `npm run dev`.
   (Sign-in providers need `{that URL}/api/auth/callback/<provider>` added too, if you want them on the sign-in page.)
2. **ChatGPT** (a paid plan): Settings → Apps & Connectors → Advanced settings → turn on Developer mode, then
   Create. Server URL `https://quiet-river-1234.trycloudflare.com/mcp`, authentication OAuth.
   **Claude**: Settings → Connectors → Add custom connector, same URL.
3. Sign in on the page that opens and tap **Allow**. In a chat, turn on StudyMeAI and ask for a deck or a note.
4. Open the app signed in to the same account; the new items arrive on the next sync (or tap Sync now).

The quick tunnel's address changes each time it starts; then update `BETTER_AUTH_URL` and the connector.
To try the tools without an AI app or a tunnel: `npx @modelcontextprotocol/inspector`, transport
"Streamable HTTP", URL `http://localhost:4000/mcp`, then Connect (it runs the same sign-in and Allow pages).

### Images in notes

An AI app adds a picture to a note in two steps: **upload** it (`upload_image` → an `attachment_id`), then
**attach** it (`attach_image_to_note` for an existing note, `create_note_with_images` for a new one). Only PNG,
JPEG and WebP, up to `MAX_IMAGE_MB` (default 10 MB) and 12,000 px a side.

| Tool | Input | Returns |
| --- | --- | --- |
| `upload_image` | one of `image` (ChatGPT file), `image_url` (https), `image_base64`; or none → upload link. Optional `filename`, `mime_type` | `attachment_id`, `status`, `filename`, `mime_type`, `file_size`, `width`, `height`, `expires_if_not_attached_at` (or `upload_url` + `link_expires_at`) |
| `attach_image_to_note` | `note_id`, `attachment_id`, optional `caption`, `alt_text`, `cornell_row` | the attachment, `status` (`attached` / `already attached`), `display_order`, `shown` |
| `create_note_with_images` | `create_note`'s fields + `images[]` of `{ attachment_id, caption?, alt_text?, cornell_row? }` (1 to 20, in order) | the note + `attachments[]` |
| `list_note_attachments` | `note_id` | `attachments[]`: `attachment_id`, `filename`, `mime_type`, `file_size`, `caption`, `alt_text`, `display_url` (15-minute link), `created_at`, `display_order`, `uploaded`, `shown` |
| `remove_note_attachment` | `note_id`, `attachment_id` | `removed`, `fileDeleted` (false while another note still uses the image) |

**Where it shows.** A line `:::image <attachment_id>` in a note's text shows that image right there (see
`mobile/src/lib/rich-text.ts`); images without one show after the note. `cornell_row` (1 = first row) adds the
line to that Cornell row for the AI app, and attaching again with another row moves it. In a plain note the AI
app writes the line in `body` itself. `create_note_with_images` refuses a line for an image it isn't attaching;
`remove_note_attachment` takes the line out too; `shown` says where each image is (`cornell row 2`,
`in the body`, `in the summary`, `after the note`). The app shows them the same way in focus mode.

**How the image gets to the server.** MCP has no standard way for a chat attachment to reach a tool, so
`upload_image` takes whichever the AI app can give:

- **ChatGPT**: the tool declares `_meta["openai/fileParams"] = ["image"]`, so ChatGPT fills `image` with
  `{ download_url, file_id, mime_type?, file_name? }` for a picture the user attached, and the server downloads
  it. (From OpenAI's Apps SDK reference; not yet tried against live ChatGPT. The other ways work either way.)
- **A public picture**: `image_url`, any https link. The server downloads it, refusing private or local
  addresses (also after redirects and DNS lookups), anything over the size limit, and slow servers.
- **Bytes the AI app really has** (e.g. made with code): `image_base64`. The `/mcp` request can be up to
  about 2.7 x `MAX_IMAGE_MB` + 4 MB for this.
- **Anything else (Claude.ai today)**: call `upload_image` with none of them. It returns an `upload_url`
  (`/upload/<token>`) for the user to open; they pick the picture there. The link works once, for 30 minutes.
  `attach_image_to_note` then works with the same `attachment_id`; before the upload it says so.

Every image is checked from its bytes (signature and header, not its name or stated type), stored under the
user's own key `u/<user id>/<attachment id>`, and recorded in `files` with an `expires_at` 24 hours ahead.
Attaching clears `expires_at`; the server removes unattached uploads every hour. Each user's AI apps may upload
`IMAGE_UPLOADS_PER_HOUR` images (default 60), within the user's plan storage.

An attached image is a `note_attachments` row like the app's own, with `remote_key`, `caption`, `alt_text`
and `position`, saved in the same transaction as the note for `create_note_with_images` (no note without its
images). The app downloads the file on its next sync and shows it under the note, with its caption, full screen
with zoom. One upload can be attached to several notes; its file is removed only when none use it.

**Example (ChatGPT).** Attach a photo of a diagram and write: *"Upload this traffic engineering diagram to
StudyMeAI, explain its parts, and add it to my Traffic Engineering > Intersections note."* ChatGPT calls
`list_notes` to find the note, `upload_image` with the photo, then `attach_image_to_note` with a caption and alt
text, and replies with what it saved. In Claude, the same request makes Claude show the upload link first.

**Trying it**: with the MCP Inspector (above), call `upload_image` with `image_url` set to any public PNG, or with
nothing and open the `upload_url`; then `attach_image_to_note` with a note id from `list_notes`, and sync the app.

### How sync works

- The app keeps its own SQLite database. Triggers note every changed row in `sync_outbox` (`mobile/src/data/db.ts`).
- A sync sends those rows and gets back every row changed since the device's `cursor`.
- The server stores each record as JSON in `synced_rows` (one row per user + table + id). Each write takes the next
  number from the `sync_rev` sequence, which is what the cursor counts.
- When the same record changed in two places, the newer `modifiedAt` wins. A device whose change lost gets the
  server's copy back in the same response.
- Syncs for one user run one at a time (Postgres advisory lock), so a device never skips a row.
- Synced: the tables in `SYNCED_TABLES` (`src/sync/sync.ts`): decks, card groups, cards, folders, notes, tags,
  note tags, card and note attachments, note pages and tabs, study days and events, assistant chats, quizzes and
  attempts, learning paths (with their nodes, sessions, exercises, attempts and decisions), and the Calendar's
  reminders and exams (`reminders`). A new table needs adding here and in the app (`mobile/src/data/sync.ts`).
- An attachment's row syncs like the others, but its file goes to file storage (below). `remote_key` in the row
  says where; the device's own `uri` never leaves the device.

### Sync limits

`src/sync/limits.ts`, per account:

- **Syncs a minute**: `SYNC_PER_MINUTE` (default 120). The app syncs every 20 s and when it comes to the front, and
  a first sync on a new device sends up to 100 requests back to back. Past the limit: `429 { error, code:
  'sync_too_often', retryAfterSeconds }` with `Retry-After`. Nothing is lost: the next sync carries on from the
  same cursor.
- **Synced data**: `SYNC_MAX_MB` (default 200), a safety cap no real student should reach. An account's size is
  each synced row's stored size (`pg_column_size(data)`) plus 100 bytes a row. It is measured in the database
  and kept in memory, with what was synced since added on, for 10 minutes; only near the cap does a sync wait
  for a fresh measurement. At the cap, a sync that makes the data bigger (new rows, rows that grow) is refused:
  `413 { error, code: 'sync_full', usedBytes, limitBytes }`. One that doesn't still goes through: an unchanged
  or smaller row adds nothing, and a row being deleted may grow by 64 bytes. The device keeps a refused change
  and sends it again with its next sync.
- Nothing synced is ever removed from the server (deleting or emptying the recycle bin only marks the row), so
  deleting doesn't bring an account back under the cap.
- `0` turns either limit off. AI apps' changes (MCP) don't pass through `/api/sync` and aren't checked here:
  they have `MCP_WRITES_PER_MINUTE`, and on Free and Starter a daily limit ("Plans").

## File storage

Images, PDFs and audio attached to cards and notes are kept in **Cloudflare R2**. The server never handles file
bytes: it checks the user and their plan's storage, then hands the app a link valid for 15 minutes to upload to
(or download from) R2 directly.

1. The app asks `POST /api/files/uploads` for a link. The key is `u/<user id>/<attachment id>`, so retrying an upload
   replaces the earlier try instead of storing it twice. The link is signed for the file's type and size
   (`Content-Type` and `Content-Length`, as signed headers), so the PUT must send exactly those. One account may ask
   for `FILE_UPLOADS_PER_HOUR` links an hour (default 300); past that it gets `429`, and the app's sync tries the
   rest again later.
2. The app PUTs the file to the link, then calls `POST /api/files/uploads/complete`. The server looks at the stored
   file's real size (R2 documents refusing another `Content-Type`, but not another length) and deletes it if it is
   over `MAX_FILE_MB` or doesn't fit in the user's plan storage (checked again, in case the plan got smaller
   meanwhile). An upload that is never completed is removed by the hourly clean-up an hour after the link was
   asked for. If an attachment already points at it, it is kept only when it is no bigger than the size the link
   was asked for.
3. The app sets the attachment's `remote_key` and syncs. Other devices ask `POST /api/files/download-urls` and keep
   a copy, so attachments still open offline. An attachment shows up once its file has arrived.
4. When a deleted attachment syncs (deleting its card, note, deck or folder deletes it too), the server removes the
   file, unless another live attachment still uses it (an AI app attached one image to two notes). A deletion
   that loses to a newer edit removes nothing.

**How much each user may store** is their plan's storage (see "Plans"; `src/files/quota.ts`). Everything in
`files` counts: attachments, AI apps' images, handwriting imports and the drawings they keep (profile photos don't).
A file that doesn't fit is refused with `413 { error, code: 'storage_full', usedBytes, limitBytes }`; `error` says
how much is left, and the app shows it on the attachment ("Not uploaded yet: …"). After moving to a smaller plan,
nothing is deleted: while the files are over the plan's storage, new files are refused (with a message saying
everything is kept) until deleting some brings them back under. `GET /api/plans/mine` gives `usage.storage`.
`FILE_QUOTA_MB` no longer does anything; the server warns at start if it is still set.

**How long files over the limit are kept** (`src/files/retention.ts`). For good, except after a **paid** plan: then
`STORAGE_KEEP_MONTHS` (12; 0 = for good), or someone could pay for one month, store 10 GB and have it kept for ever.

- It counts only accounts on Free that once bought a plan and store more than Free gives. An account on any plan is
  left alone, and so is one that only had the free trial or a plan given by hand (their emails say nothing is deleted).
- The hourly sweep sets the date in `storage_overages` when it first sees the account over. Buying a plan again, or
  deleting files until the rest fit, clears it.
- Three emails go out, 90, 30 and 7 days before, each with the date and how to keep the files. The app shows the date
  on "Your plan", and the message for a refused upload gives it.
- After the date, the oldest uploads are deleted until the rest fit in Free's storage, and the student's devices drop
  them at their next sync. Notes, flashcards and the text around a deleted picture stay. What went is counted in
  `account_audit_log` (`storage.extra_files_deleted`).
- A main account and the users it added ("Users on one plan") count as one: their files together, the date and the
  emails the main account's, and the oldest upload of any of them goes first, off that user's devices.
- **Nothing is deleted without warning.** The last email must have been accepted by Resend at least 7 days before; a
  late one moves the date on. An address Resend refuses for good stops the deletion for that account (the log says so,
  and `storage_overages.error` why). Without `RESEND_API_KEY` in production, nothing is deleted at all.
- To keep one account's files longer, give it a plan on the admin pages.

The `files` table records who owns each stored file and its size; for images from AI apps also their `name` and,
until attached, `expires_at`. Images from AI apps are the one case where the server writes to storage itself
(`FileStorage.put`), since the bytes reach it through MCP.

**Without R2** (development, tests) files go to `FILES_DIR` (default `./data/files`) and the server serves the
signed links itself under `/api/local-files/`. In production the server refuses to start without R2, unless
`FILES_DIR` is set on purpose.

### Set up R2

1. Cloudflare dashboard → **R2** → *Create bucket* (e.g. `studyme-files`). Keep it private: no public access.
2. R2 → **Manage API tokens** → *Create API token*, permission **Object Read & Write**, only this bucket.
3. In `.env`: `R2_ACCOUNT_ID` (shown on the R2 page), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`.
4. For the **web** app, the browser uploads to R2 itself, so the bucket needs a CORS policy
   (bucket → Settings → CORS policy). The Android app doesn't need this.

```json
[
  {
    "AllowedOrigins": ["http://localhost:8081", "https://your-web-app.example"],
    "AllowedMethods": ["GET", "PUT"],
    "AllowedHeaders": ["Content-Type"],
    "MaxAgeSeconds": 3600
  }
]
```

Removing a user deletes their `files` rows but not their objects in R2 yet.

## Shared notes

A signed-in student can share a note from the app (**Share → Share a link**). The link is
`<BETTER_AUTH_URL>/s/<token>`:

- Anyone with it sees the note and its tabs (key points, Q&A, quizzes, custom tabs) on a web page, answers folded
  until tapped, with its pictures and handwritten pages. Not shared: the folder, tags, other notes, and PDF or audio
  files (only their names show).
- It shows the note as last synced, so edits appear after the student's next sync. **Stop sharing** or deleting the
  note ends the link for good; sharing again makes a new one.
- **Save a copy** opens the app (`<APP_SCHEME>://shared/<token>`; on Android through an `intent:` link that falls
  back to the web) or the web app (`<APP_URL>/shared/<token>`). The app fetches `/api/shared/<token>` and saves the
  note in the student's own notes, pictures included.
- Tokens are 144 random bits, one per user and note (`note_shares`). The page escapes everything from the note,
  runs one script (with a CSP nonce) and asks not to be indexed.

The page is drawn by the app's own renderer (the one that makes PDFs), copied into `src/share/app/`. After changing
one of the app files listed in `scripts/copy-app-files.ts`, run `npm run share:copy`; `test/share.test.ts` fails
while the copies differ.

## Database changes

Edit `src/db/schema.ts`, then `npm run db:generate` to write a migration into `drizzle/`. Migrations run when the
server starts. A new table also needs row-level security (see `0003`; `test/database.test.ts` checks).
Only the server brings the tables up to date: every script in `scripts/` opens the database with
`migrate: false` (`test/scripts.test.ts` checks), so any of them can run on production's database before a deploy.

- `0004_image_uploads`: `files.name`, `files.expires_at` and an index on it, for images from AI apps. Only adds
  nullable columns, so it is safe while the old version still runs; the file says how to undo it.
- `0008_note_shares`: the `note_shares` table for share links (see "Shared notes"). A new table only, so it is
  safe while the old version still runs.
- `0010_handwriting_imports`: the `handwriting_imports`, `handwriting_import_files` and
  `handwriting_import_pages` tables (see "Importing handwritten notes"). New tables only, so it is safe while
  the old version still runs; the file says how to undo it.
- `0011_account`: `user_profiles`, `avatar_moderation`, `account_tokens` and `account_audit_log` (see "Account &
  profile"). New tables only, so it is safe while the old version still runs; the file says how to undo it.
- `0012_ai_credits`: `ai_usage.micro_usd` and the handwriting imports' `cost_micro_usd` (see "AI assistant"). New
  columns with defaults only, so it is safe while the old version still runs; the file says how to undo it.
- `0013_plans`: the `plan_versions` and `subscriptions` tables, and the launch price list as version 1 of each plan
  (see "Plans"). New tables only, so it is safe while the old version still runs; the file says how to undo it.
- `0014_mcp_quota`: the `mcp_usage` and `mcp_idempotency` tables (see "Daily changes"). New tables only, so it is
  safe while the old version still runs; the file says how to undo it.
- `0015_credit_ledger`: the `credit_ledger` and `credit_balances` tables, `ai_usage.credits` and the handwriting
  imports' `credits` (see "AI credits"). New tables, and new columns with defaults, so it is safe while the old
  version still runs (for that moment the two count AI credits differently); the file says how to undo it.
- `0016_trial`: the `subscription_emails` table and the one-trial-per-account index on `subscriptions` (see "Free
  trial" under "Plans"). It adds no trials: the server does that when it starts. A new table and an index on a table
  only this release fills, so it is safe while the old version still runs; the file says how to undo it.
- `0017_admin`: the `admin_actions` table (see "Admin"). A new table only, so it is safe while the old version still
  runs; the file says how to undo it.
- `0018_ai_ceiling`: the `ai_ceiling_alerts` table (see "AI ceiling"). A new table only, so it is safe while the old
  version still runs; the file says how to undo it.
- `0019_ai_request_country`: `country` and `currency` on `ai_requests` (see "AI assistant"). Two nullable
  columns, so it is safe while the old version still runs; the file says how to undo it.
- `0020_deleted_ai_spend`: the `deleted_ai_spend` table (see "AI ceiling"). A new table only, so it is safe while
  the old version still runs; the file says how to undo it.

- `0021_storage_overages`: the `storage_overages` table (see "File storage"). A new table only, so it is safe while
  the old version still runs; the file says how to undo it.
- `0022_play_billing`: the `play_purchases` table (see "Buying a plan" under "Plans"). A new table only, so it is safe
  while the old version still runs. The file says how to undo it: only before anyone has bought a plan.
- `0023_ads`: the `ad_rewards` and `ad_breaks` tables (see "Ads" under "Plans"). New tables only, so it is safe while
  the old version still runs; the file says how to undo it.
- `0024_plan_users`: the `account_members` table, `session.parent_session_id` and `plan_versions.max_users` (3 on
  Pro and 5 on Pro Max, 1 on the others; see "Users on one plan" under "Plans"). A new table, and new columns that are
  nullable or have a default, so it is safe while the old version still runs. The file says how to undo it: only
  while nobody has added a user.
- `0025_offers`: the `offers` and `offer_claims` tables (see "Offers" under "Plans"). New tables only, so it is safe
  while the old version still runs. The file says how to undo it: only while no offer has been taken.
- `0026_themes_and_sounds`: themes, study music and background sounds on every version of Starter, Plus, Pro and
  Pro Max (see "Feature locks"). Rows only, and the old version leaves features it doesn't know out, so it is safe
  while the old version still runs. The file says how to undo it (an `UPDATE`).

`test/upgrade.test.ts` applies this release's migrations (`0012` onward) the way the deploy will: on a database
brought up to date by `main`'s migrations (to `0011_account`) and holding rows written in `main`'s columns, then
the server's first start (the trial sweep) and an existing student signing in (see "Tests"). It then rolls back
with the "To undo" SQL in each migration's header and deploys again. After this release is deployed, set
`MAIN_LAST` in `src/db/schema-check.ts` to the last migration on `main`, so the next release is tested the same way,
and delete `test/production-reset.test.ts`, which is about this deploy only.

`npm run schema:check` says which migrations a database's tables match (`src/db/schema-check.ts`): `MATCHES main`
(to `MAIN_LAST`), `MATCHES this release`, or `MATCHES NEITHER`, with every difference from both (columns, indexes,
constraints, row-level security, sequences and the migrations recorded, each recorded time named by its migration),
and then it exits 1. It compares the database with new in-memory ones brought up to date with each set of migrations,
and only reads: it never brings the tables up to date. It uses `DATABASE_URL` and `DATABASE_CA_CERT` like
`npm run launch:check` (see "Launch check").

Production's database matched neither on 2026-12-11. A dev server pointed at it had applied this branch's migrations
`0012` to `0019` as they were then, an early draft of `0015` too, with no plans in `plan_versions`. Deployed like
that, only `0020` would run, and with no plans every AI request would fail. docs/pilot-checklist.md B2 takes them out
after the backup (SQL that drops only what this release adds, and deletes the migration records after `0011`), and
`schema:check` must then say `MATCHES main`. `test/production-reset.test.ts` runs that SQL as the checklist has it,
on a database made the same way (see "Tests").

A new migration's header says how to undo it: the SQL, ending with
`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = <its "when" in drizzle/meta/_journal.json>;`. Drizzle
applies only the migrations newer than the newest one recorded there, so a record left behind would keep it, and
every one before it, from running again on the next deploy. `test/upgrade.test.ts` checks each one since `main`.

Auth tables (including the OAuth ones) live in `src/db/auth-schema.ts`, generated by `npx auth@latest generate --config auth.config.ts --output src/db/auth-schema.ts` when Better Auth plugins change.

## Tests

`npm test` runs the API against an in-memory Postgres, including the whole AI-app path (`test/mcp.test.ts`):
register → sign in → allow → token → tool calls → sync. `test/mcp-images.test.ts` follows an image the same way,
on to the app downloading it (only downloading image links is faked); `test/images.test.ts` covers the checks.
`test/handwriting-import.test.ts` imports photos and PDFs end to end with a fake AI, a fake Wikimedia Commons
and a fake downloader (billing, other users, retries, cancelling, recovery, saving, limits);
`test/handwriting-import-parts.test.ts` covers the file checks, photo clean-up, answer parsing and checks.
`test/account.test.ts` covers account & profile management: names, photos (types, damaged files, sizes, crops,
EXIF, sexual and violent content, review, moderation down, replacing, removing, other users), email changes
(confirmation, enumeration, expiry, cancelling, races), passwords (rules, wrong password, other devices),
devices, sign-in alerts and deleting the account (data and files gone, audit kept).
`test/mcp-quota.test.ts` checks AI apps' daily changes: which of the 41 tools count, Free's 10 and Starter's 50, no
daily limit from Plus up (still counted, flagged when busy, per-minute limit kept), failed changes, bulk changes,
two at once, retries with an `idempotency_key` and the day starting at midnight India time.
`test/storage.test.ts` checks each plan's storage at every place files are stored (attachments, uploads finished
after the plan shrank, AI apps' images, handwriting imports, kept drawings), moving between plans (files kept, nothing
new while over, room again after deleting) and the messages.
`test/retention.test.ts` checks how long files over the limit are kept: who is counted and who isn't, what clears the
date, the three emails (when, once each, late ones, refused ones, an email service that is down), and the deletion
(oldest first, only until the rest fit, never without the last warning, stopped by buying a plan meanwhile, dropped on
the student's devices), and a plan with users on it counted as one.
`test/billing.test.ts` checks plans bought through Google Play, with a fake Google (nothing reaches the real one):
- buying: the plan until the paid period ends, the same purchase sent twice or at once, and the refusals;
- each of Google's states: renewals seen late, cancelled, a failed payment (kept, on hold, recovered on the same
  terms), paused, refunded, a bigger plan at once, a smaller one at the renewal;
- the hourly check, deleting an account, and the two addresses, on and off.

`test/billing-google.test.ts` checks what Google is asked and how its answers are read (with a fake `fetch`), that only
a notification signed by Google for this server is taken (with keys made in the test), and the settings.
`test/credits.test.ts` checks AI credits: set prices per action and model (placeholders, blocks of input, prices
refused), the price list and startup warnings, each plan's credits a day typed out (3, 10, 15, 100, 500), charging
only what fits, many requests at once, keeping the real cost, refunds (once, past midnight, by the sweep),
`Idempotency-Key` retries, Pro Max's rollover (the 5,000 cap, today's first, kept but unspendable on other plans,
refunds into the right place) and the `npm run ai:caps` cost report; `test/ai.test.ts` checks the same through the
API. Elsewhere AI costs nothing unless a test sets prices (`FREE_AI` in `test/helpers.ts`).
`test/credit-race.test.ts` runs the `npm run credits:race` races on PGlite: the report, the plan used when Free
gives no credits, a race across midnight, and that every throwaway account goes and no one else's rows change.
`test/plans.test.ts` checks the price list in the database, the code and `GET /api/plans` against the typed-out
table, which plan a user has (Free, trials, plans given by hand, ends, revoking, several at once), new versions
of a plan (running subscriptions keep theirs) and terms that are refused.
`test/members.test.ts` checks users on one plan: room on each plan, names, who may add, rename and remove them;
switching on a device and back to the main account's own session, only to users on the plan, signing out, the
main account signing a device out from elsewhere, and keeping its session alive; the one pool of AI credits, storage
and AI apps' changes, each user's own data, what an added user may not do, no email and no trial for them; buying
a plan (the main account only) and rewarded ads (one pool, one daily limit); and removing a user or deleting the
main account. `test/admin.test.ts` checks the admin pages with them, `test/retention.test.ts` their files kept over
Free, and `test/launch-check.test.ts` that they aren't counted as accounts without a trial.
`test/offers.test.ts` checks offers: who sees one and why not (dates, places, a code, a share of accounts that stays
the same, a first purchase, and an offer that would give nothing), the new offer form, taking free days once (the
plan, the place, and three at once for the last place), codes and their limit, only the main account taking one for
everyone on its plan, Google Play offers (shown only while plans can be bought, a place taken once by a purchase made
with one), an offer link's page, and the admin page that makes and ends them.
`test/themes-and-sounds.test.ts` checks migration 0026 on a database with plans: every version of Starter and up
gets the three features (one published before it too), Free none, a second run changes nothing, and its undo takes
them out again.
`test/trial.test.ts` checks the free trial:
- 7 days of Starter from sign-up, once per account, ever;
- a sign-up whose trial can't start still works, and the sweep starts it later;
- the trial ends on its own and the account goes back to Free with nothing deleted;
- accounts made before trials existed get theirs from the sweep;
- `TRIAL_DAYS`;
- the reminder emails:
  - when they're due, and not sent twice;
  - only the latest when runs were missed;
  - none after a revoke or when another plan carries on;
  - addresses refused for good vs. failures that stop a run;
  - two runs at once;
  - the per-run limit and spacing;
  - India dates and escaped names.

Elsewhere new accounts get no trial unless a test sets `TRIAL_DAYS`.
`test/upgrade.test.ts` deploys this release on a database `main` has used (see "Database changes"):
- every row kept, and old rows given the new columns' defaults;
- a trial for every existing account (password or Google only), once, and `npm run launch:check` passing;
- an existing student signing in with their old password: on Starter's trial with their 150 MB of files, and a
  full day of AI credits whatever `main` counted that day (its requests weren't charged credits);
- their first charge added to the day's row `main` wrote;
- Free after the trial: every file still opens, nothing new is stored;
- rolling back: each migration's "To undo" SQL, newest first, in one transaction, leaves the tables exactly as
  `main`'s migrations make them (columns, indexes, constraints, row-level security, sequences and the migrations
  recorded), with `main`'s rows;
- deploying again after that: every migration runs again, the tables match a new database's, and every account
  gets a new trial.
`test/production-reset.test.ts` runs docs/pilot-checklist.md B2's reset SQL, read from the checklist, on a database
made the way production's was (`main`'s migrations and rows, then `0012` to `0019`, the stray `0015` draft's
record, no plans):
- before it, the tables match neither release, and deploying as they are runs only `0020`, leaves no plans, and
  `launch:check` fails;
- after it, they match `main`'s migrations exactly, with `main`'s rows, and running it again changes nothing;
- the deploy after that: the tables match a new database's, every plan has a version, the existing student gets a
  trial, and `launch:check` has no WARN or FAIL;
- on a database `main` alone made, it changes nothing.
`test/scripts.test.ts`: every script opens the database without bringing its tables up to date, and
`npm run ai:costs` and `npm run avatar:review`, run on a database `main`'s migrations made, work and leave its
tables as they were.
`test/admin.test.ts` checks the admin pages:
- who may open them (signed out, not an admin, an admin's address not verified, `ADMIN_EMAILS` and its case), and
  that without `ADMIN_EMAILS` they don't exist;
- headers, and forms without this session's token (none, another secret's, the same admin's other session) refused;
- publishing a plan's next version: running subscriptions keep theirs, new ones and `GET /api/plans` get it, Free
  changes for everyone at once, and what is refused (bad amounts, unchanged, no note, not confirmed, out of date);
- finding an account, giving it a plan (for some days or until ended) and ending it, with what is refused, and one
  bought through Google Play, which can't be ended there;
- the overview (plans, AI use, flagged days, what admins did) and escaping what people typed;
- the dashboard's numbers on a database where each one is known: plans and how accounts have them, active accounts
  (sign-ins and AI apps, each account once), AI credits and requests, what AI cost us (as the AI ceiling counts it),
  AI apps' changes, storage (80% full, and over), sign-ups and AI use on each India day, free trials (one ended
  early), plans paid through Google Play (test purchases apart, a yearly one as a twelfth a month), and the list of
  accounts found, filtered, sorted and paged, keeping its filters in its links;
- each account counted on the plan `planOf` gives it (the highest plan, then the one that runs longest, then the
  newest; ended, not started and run-out subscriptions left out; Free's newest version), a sign-up on the India day
  it happened, the same days and times whatever the database's own time zone, and an account's use shown as counts
  only.

`test/features.test.ts` checks the feature locks:
- a new path's roadmap refused on Free and Starter (nothing asked or charged) and made on Plus;
- AI apps refused a new path, while a path made on Plus keeps working after the plan ends;
- quizzes from AI apps kept out of Memories below Plus, `in_memories: true` refused, and a quiz already in Memories
  staying there, edited or not, until taken out;
- the message naming the cheapest plan with the feature.

`test/handwriting-import.test.ts` also checks an import's quiz is kept out of Memories on Starter. Elsewhere tests
that make learning paths or quizzes in Memories give their accounts Plus.
`test/app-errors.test.ts` checks the app's error reports: the log line (what failed, where, in which update), one
line whatever a report holds, the top of the stack only, nothing about who sent it (account, IP address), the web
app's CORS, and what is refused (not a report, too big, over 30 a minute).
`npm run typecheck` checks types.

`R2_INTEGRATION=1 npx vitest run test/r2-live.test.ts` stores, reads back and deletes one tiny image in the real
R2 bucket from `.env` (skipped otherwise).
