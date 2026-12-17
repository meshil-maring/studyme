# What StudyMeAI does with personal data (facts from the code)

**This is not a privacy policy.** It records what the code did on 2026-12-09, checked again against every
table on 2026-12-11 (file limits and purchases added on 2026-12-14, the app's error reports and what the admin pages show on 2026-12-15, ads on 2026-12-16, users on one plan on 2026-12-17), for whoever writes the privacy policy, Google Play's Data safety form and any
data-protection notice. Each line was checked in the code (file named). "Verify" marks what the code
can't show: a provider's own handling, and the production settings.

When the code changes what it collects, where data goes or how long it is kept, update this file.

## Data the server keeps

| What | Where (code) | Kept for | When the account is deleted |
|---|---|---|---|
| Name, email, password hash; Google, Microsoft or Facebook sign-in links | Better Auth tables (`src/db/auth-schema.ts`, `src/auth/auth.ts`) | while the account exists | deleted |
| Each signed-in device: IP address, browser/app description; for a user switched to on a device (next line), which of the main account's sign-ins it belongs to (`parent_session_id`) | `session` (`src/db/auth-schema.ts`, `src/members/switch.ts`); shown in Account → Security | until signed out or expired (verify Better Auth's expiry); a switched-to user's, until the main account's on that device ends, or the device switches away | deleted |
| Users a main account added to its plan (Pro, Pro Max): a name and an account of their own, holding all the rows below like any account's, and which main account added them and when. No email (a stand-in, `<id>@users.studymeai.invalid`, that is never sent anything), password or sign-in of their own. **Verify:** they may be other people than the one who pays, children among them; nothing in the code asks their age or consent | `user`, `account_members` (`src/members/`) | until the main account removes them, or is deleted | deleted, with everything in theirs, before the main account |
| Profile photo (resized), and whether to email an alert at each sign-in | object storage, `user_profiles` (`src/account/avatar.ts`) | while the account exists | deleted |
| Profile photo checks: decision, scores, which check, a hash of the image (not the image) | `avatar_moderation` | indefinitely | **kept** (no link to the account; marked `account_deleted`) |
| Everything the student makes in the app: notes, note pages and tabs, folders, tags, decks, cards, quizzes and attempts, AI chats, learning paths and exercises with answers, reminders, study days and events | `synced_rows` (the list is `SYNCED_TABLES` in `mobile/src/data/sync.ts`) | while the account exists | deleted |
| Attached files and handwriting-import photos and PDFs | object storage (Cloudflare R2), `files` | while the account exists; an import not saved as a note: `HANDWRITING_KEEP_DAYS` (7); after a paid plan ends, the oldest files over Free's storage: `STORAGE_KEEP_MONTHS` (12), with three emails before | deleted |
| That an account stores more than Free gives after a paid plan: since when, when its extra files go, which warnings were sent | `storage_overages` (`src/files/retention.ts`) | until it is back under, or on a plan again | deleted |
| Plans bought through Google Play (none yet: `BILLING_PLAY` is off): Google's purchase token and order number, the plan, when it is paid until, whether it renews, the buyer's country and currency. No card, name, address or amount | `play_purchases` (`src/billing/play.ts`) | no clean-up found (how long is for an accountant or lawyer) | **kept**, without the account it was for; its renewal is stopped |
| Rewarded ads watched (Free): AdMob's transaction id, the ad unit, the day and the AI credits given | `ad_rewards` (`src/ads/service.ts`) | no clean-up found | deleted |
| When the account last had a break ad (Free) | `ad_breaks` (`src/ads/service.ts`) | while the account exists | deleted |
| The text read from imported handwritten pages, and the note made from it | `handwriting_imports`, `handwriting_import_pages` (`src/handwriting/jobs.ts`) | `HANDWRITING_KEEP_DAYS` (7) from when the import was made, saved as a note or not (`removeExpiredImports`) | deleted |
| Notes shared by link | `note_shares`: anyone with the link sees the note (not the owner) | until the student stops sharing | deleted |
| Each in-app AI request: action, model, tokens, cost, time, error message, the plan's currency (not the student's text; `country` exists but stays empty until billing) | `ai_requests` (`src/ai/log.ts`) | no clean-up found | deleted; first, what they cost is added to each day's total in `deleted_ai_spend` (next line) |
| What deleted accounts' AI requests cost us, per India day, the failed ones apart: every deleted account's together, nothing about any account or request | `deleted_ai_spend` (`forgetRequests` in `src/ai/log.ts`), for the AI ceiling and the admin overview | no clean-up found | (linked to no account) |
| AI answers, to answer the same request again | `ai_cache` | `AI_CACHE_HOURS` (24) | deleted |
| AI credit use; for a request sent with an Idempotency-Key (the app sends one with each), the key and the AI's answer, to give the answer again | `credit_ledger`, `credit_balances`, `ai_usage` (`src/ai/credits.ts`) | no clean-up found; the key and answer: a day (`releaseOldKeys`), or until the request fails | deleted |
| What connected AI apps did: app, tool, outcome, ids and counts (not text) | `mcp_audit_log` | `MCP_AUDIT_DAYS` (90) | deleted |
| What AI apps learned: time zone, preferred language | `mcp_user_settings` | while the account exists | deleted |
| Learning-path drafts from AI apps | `mcp_path_drafts` | `MCP_DRAFT_HOURS` (72) | deleted |
| How many changes AI apps made each day, and when a paid plan's day went over `MCP_FLAG_WRITES_PER_DAY` | `mcp_usage` (`src/mcp/quota.ts`) | no clean-up found | deleted |
| A change an AI app sent with a retry key, and the reply it got, which can repeat what was written (a new note's title, tags and key points) | `mcp_idempotency` (`src/mcp/quota.ts`) | a day (`removeOldKeys`) | deleted |
| The AI apps the student connected: which app, what it may do, its refresh tokens | `oauth_consent`, `oauth_refresh_token` (Better Auth's OAuth provider, `src/auth/auth.ts`) | until the student disconnects the app (verify how long Better Auth keeps expired tokens) | deleted |
| Email links: confirming a new email address, cancelling an email change, deleting the account (a hash of each link; for an email change, the new address) | `account_tokens` (`src/account/tokens.ts`) | a day after it is used or expires (`pruneTokens`) | deleted |
| Plan, free trial, plans given by admins, free days from an offer, trial emails sent | `subscriptions`, `subscription_emails` | while the account exists | deleted |
| Offers the account opened by a link or code, and took: when, and the plan or purchase each gave (main accounts only) | `offer_claims` (`src/offers/`) | while the account exists | deleted (the offer's count of places taken stays) |
| Account security events (changes of name, photo, email, password, sign-outs, deletion, how many extra files were deleted; never passwords, tokens or the addresses) | `account_audit_log` (`src/account/audit.ts`) | `ACCOUNT_AUDIT_DAYS` (365) | **kept** |
| What admins did to an account: plan given or ended, with the admin's note | `admin_actions` | while the account exists | deleted |
| An admin's email, on what they did on the admin pages and on each plan version they published | `admin_actions.admin_email`, `plan_versions.created_by` (`src/admin/`, `src/plans/service.ts`) | no clean-up found; plan versions are never removed | **kept** when the admin's own account is deleted |
| Error reports from the app: the error's message and the top of its stack, the screen's file (`/note/[id]`, not which note), the platform, the app's version and EAS update. No account, IP address or device id, so nothing links a report to anyone; an error's message could still quote something the student wrote | the server's log, not the database (`src/app-errors/routes.ts`, sent by `mobile/src/services/crash-reports.ts`) | as long as Railway keeps logs (verify; Google Play's Data safety form asks about crash logs) | **kept** (nothing links it to the account) |

Deletion is `deleteAccount` in `src/account/deletion.ts`. It removes the stored files first, then the
account's AI requests (adding what they cost to the day totals in `deleted_ai_spend`), then the account; the
database's foreign keys remove the rest. A main account's added users go first, each the same way (`eraseUser`);
the main account removing one (`src/members/service.ts`) does the same for that user only. `test/account.test.ts` deletes an account with a
profile photo and rows in this release's tables (plan, trial emails, AI credits, AI requests, AI apps'
counts and retry keys, a connected AI app, admin actions) and then searches every column of every table
for its id and email: only `account_audit_log` and the photo's checks (`avatar_moderation`) still hold the
id, and only the admin's own `admin_actions` row the email.

## Who at StudyMeAI sees it

The admin pages (`/admin`, `src/admin/pages.ts` and `src/admin/stats.ts`) open only for the verified emails in
`ADMIN_EMAILS`. For each account they show its email and name, when it joined, its plan and subscriptions (for one
bought through Google Play: whether it renews, and whether it was a test purchase), when it was last seen (from
`session` and `mcp_audit_log`), how many devices or browsers are signed in and how many AI apps are connected (not
which), and counts of its use: AI credits and requests, what they cost us, AI apps' changes, files and the space
they take, and how many notes, cards and other records it keeps. For a user a main account added to its plan,
the page names the main account (its email); a main account's page lists the names of the users it added. They show nothing the student made in the app
(notes, cards, files, AI chats), no AI request's text, and no IP address or device description.

## Data sent to other services

| Service | What it gets | Why (code) | Verify |
|---|---|---|---|
| OpenRouter, and through it the model's maker (Anthropic by default: `AI_MODEL`, `AI_FAST_MODEL`) | the text, images and notes of each AI request | in-app AI (`src/ai/`), handwriting imports, voice notes made into notes | OpenRouter's and the model maker's retention and training settings for this account; the models used in production |
| OpenAI's moderation API (only if `OPENAI_MODERATION_API_KEY` is set) | profile photos | photo checks (`src/account/moderation.ts`) | whether it is set in production |
| Resend | email address, name, and the email's content | account emails, sign-in alerts, trial reminders, warnings that files will be deleted (`src/account/emails.ts`, `src/plans/trial.ts`, `src/files/retention.ts`) | region and retention |
| Google Play (only once `BILLING_PLAY` is on) | the purchase tokens it gave out; and, from the app, a hash of the account's id with each purchase | checking purchases, stopping a deleted account's renewal (`src/billing/google.ts`) | what Google keeps about the buyer |
| Google AdMob (Free plan, phone app only) | from the app's Google Mobile Ads SDK: the device's advertising ID, IP address and what Google's SDK collects about the device and ad views; the account id, given with each rewarded ad and sent back in AdMob's signed callback. Ads are asked for non-personalised only, rated PG; Google's consent form shows first where the law needs one (EEA, UK) | break ads and rewarded ads (`mobile/src/lib/ad-sdk.ts`, `src/ads/`) | what Google keeps and how it uses non-personalised requests; Google Play's Data safety form must say "Contains ads" and list advertising ID |
| Have I Been Pwned | the first 5 characters of a new password's SHA-1 hash | refusing breached passwords (`src/auth/auth.ts`) | none (no personal data leaves) |
| Wikimedia Commons | search words taken from a handwritten diagram's labels | finding a reference diagram (`src/handwriting/diagrams.ts`; off with `HANDWRITING_WEB_DIAGRAMS`) | whether it is on in production |
| Google, Microsoft, Facebook | the sign-in itself | social sign-in (`src/auth/auth.ts`) | which are switched on in production |
| AI apps the student connects (ChatGPT, Claude) | name and email; the notes, cards and paths the student asks them to read or change | the MCP server (`src/mcp/`) | none: the student connects and disconnects them |
| Cloudflare (R2 storage, the website) | stored files; website visits | `src/files/storage.ts`, `mobile/wrangler.jsonc` | region |
| Hosting of the server (Railway) and the database (Supabase, Singapore: confirmed 2026-12-13) | everything above | the server's settings on Railway | Railway's region |
| Expo (app updates) | the app's update checks | `expo-updates` in `mobile/package.json` | what EAS Update logs |
| The phone's or browser's speech service | the student's voice when they dictate | `mobile/src/services/speech.ts` | whether the audio leaves the device |

## Data only on the device

- A guest's data, until they sign in (`mobile/src/data/`).
- Study reminders: local notifications, with no push service. No push-token code was found.

## Not found in the code

No ads, analytics or crash-reporting SDKs (the app's own error reports go only to this server's log, above), and no payment library in the app (the server's side of Google Play
billing is built and off: [../billing-design.md](../billing-design.md)). Free's plan terms have `ads: true`, but the app
shows no ads. Adding ads would need its own entry here, and consent wording.
