# Pilot readiness checklist (plans, AI credits, trial)

For the first pilot with real students, on the branch `plans-credits-trial`. Written 2026-12-09 against
commit `2b76c84`, and kept up to date with the branch since. The automated test results are in
[pilot-test-report.md](pilot-test-report.md) (last run 2026-12-12, at `de7c7c1`).

**The pilot this assumes:** a small group of real students using the production server
(`api.studymeai.com`, deployed by Railway from `main`). Each student gets a plan through the admin pages,
because there is no billing yet ([billing-design.md](billing-design.md)).

**Deploying is the launch for every account, not just the pilot's.** There is no staging server (section 0
sets one up for the rehearsal only): the `preview` app builds in `mobile/eas.json` use `api.studymeai.com`
too. On the first start, every existing account starts its trial and gets plan limits: storage, AI credits,
AI apps' daily changes and the feature locks.

**Where things stand:**
- All the work is on the branch and none of it is on `main`.
- The branch is on GitHub; `git log origin/plans-credits-trial..` lists any commits not pushed yet.
- No live AI request has been made by me. The credit prices are set for the free model production runs (B1).

## 0. Rehearse on staging first (decided 2026-12-09)

**Skipped, decided 2026-12-13:** there are no real users yet (5 accounts, yours and testers'), so the deploy goes
straight to production and section 4's checks are made there. The boxes below stay open; use them if a later
release needs a rehearsal with real students' data.

Before anything reaches production, run the branch on a staging server with a copy of the production
database. This is the only way to see the migrations and the trial start run on real data, and credits
taken on real Postgres, without changing anyone's account.

- [ ] **A staging service on Railway**, deployed from `plans-credits-trial` (not `main`), with its own
  Postgres restored from a production backup (B2). **Before the branch first starts on it**, run B2's reset on
  the staging database, then `npm run schema:check` against it: `MATCHES main`. The copy has what development
  put in production's database, and the branch's first start would otherwise leave it with no plans. Once the
  branch is running there, `schema:check` says `MATCHES this release`.
- [ ] **Its settings differ from production where a copy of real accounts could reach real people or
  real files:**
  - [ ] `RESEND_API_KEY` **unset**. The copied accounts are real students, and every one of them starts
    a trial. Without the key, no email goes out and no reminder is marked sent.
  - [ ] **Not the production R2 bucket.** Deleting a test account on staging would delete its real files
    there. Use an empty bucket, or none (copied files then won't open on staging, which is fine for a
    rehearsal).
  - [ ] Its own `BETTER_AUTH_URL` and `BETTER_AUTH_SECRET`. Social sign-in may need the staging address
    added at Google, Microsoft and Facebook, or sign in with email and password only.
  - [ ] Then run `delete from jwks;` on the staging database (never on production's). That table holds the
    keys that sign AI apps' tokens, encrypted with production's secret, so under staging's own secret
    connecting ChatGPT or Claude fails: the token request answers 500, and the log says `Failed to decrypt
    private key`. Better Auth makes a new key when the first AI app connects. (Tried on a scratch database
    on 2026-12-11: 500 before, connected after.)
  - [ ] Its own OpenRouter key, for the live smoke test (section 4). On the free model its requests cost
    nothing, but they count against OpenRouter's daily free-model quota (B1), which more keys don't raise.
  - [ ] `ADMIN_EMAILS`: your email, verified (B3). The copy has your account as production had it.
- [ ] **Point an app at it:** a development build or `npx expo start`, with `EXPO_PUBLIC_API_URL` set to
  the staging address.
- [ ] **Check on staging:**
  - [ ] The server starts, and the log has no setting warnings beyond what you expect.
  - [ ] After a few sign-ins, the log has no line saying `Rate limiting could not determine a client IP`
    (from Better Auth). If it has one, the server can't tell students' addresses apart: see section 6.
  - [ ] `npm run launch:check`, with `DATABASE_URL` (and `DATABASE_CA_CERT`, or blank) set for the staging
    database in the terminal (README "Launch check"): Migrations, Plans and Free trials PASS (the server
    starts every missing trial as soon as it starts). It only reads.
  - [ ] Section 4's checks by hand, including the live smoke test.
  - [ ] `npm run credits:race -- --yes`, with `DATABASE_URL` set to the staging database: every line says
    PASS. This is the real-Postgres check that the tests can't make (requests at once taking the last
    credits, one Idempotency-Key sent many times, one refund sent many times). Run it on the staging service
    through the Railway CLI, or on your computer with the staging database's public address set for that
    one command (verify how Railway gives either). It makes no AI requests, and its throwaway accounts are
    deleted at the end.
- [ ] **Afterwards, delete the staging database.** It holds a copy of real students' data, so keep it as
  protected as production while it exists, and for no longer than the rehearsal (verify with a lawyer
  what applies).

## 1. Blockers: before any pilot student uses it

- [x] **B1. AI credit prices.** Done 2026-12-11. `npm run ai:caps` on production showed every request of the
  last 30 days on the free model `nvidia/nemotron-3.5-super-vl:free` (61 requests, US$0 in all), and you chose to
  stay on it. Every request on it now costs 1 credit (`CREDIT_PRICES`, `src/ai/credit-prices.ts`), so a plan's
  daily credits are its requests a day: Free 3, Starter (the trial) 10, Plus 15, Pro 100, Pro Max 500 (a long
  input counts once for every started 20,000 tokens). `OUTPUT_CAPS` stays empty: a cap saves nothing on a free
  model, and 1 to 11 answers an action are too few to set one from.
  - [ ] **What runs out is OpenRouter's quota for free models, shared by every student:** 20 requests a
    minute, and 50 a day, or 1,000 a day once the OpenRouter account has bought at least US$10 of credits in
    all. The day resets at midnight UTC (5:30 in India). More keys or accounts don't raise it. (OpenRouter's
    "Limits" page, read 2026-12-11.) Past it, OpenRouter answers 429: the student sees "The AI is busy right
    now. Try again in a minute." and is charged nothing. On launch day every account gets the trial's 10
    a day, so at 50 a day five students can use up everyone's AI. Check on openrouter.ai how much the account
    has bought, and if it is under US$10, buy enough to reach it.
  - [ ] Nothing read here says what the free model's provider does with what students send (logged, or used
    for training): OpenRouter's model page doesn't say. Check the account's privacy settings on openrouter.ai,
    and take the answer to the lawyer (B6).
  - [ ] **Profile photos: most checks on the free model get no answer.** On production, 7 of 10 photo checks
    used up their 4000-token limit thinking, and the photo was refused as if moderation were down (README
    "Account & profile", "Checks cut off by thinking"). `main` does the same, so it happens now.
    `npm run moderation:probe -- --yes` on 2026-12-12 (30 requests, drawn pictures, US$0): every check
    answered. With `none` each took 70 tokens, no thinking and about a second, and the provider took the
    setting; `low` thought as much as today's checks. Today's checks weren't cut off on drawn pictures
    either, so the cause isn't confirmed on real photos (a run on your own photos was skipped). Decided:
    set `MODERATION_REASONING_EFFORT=none` on staging and upload a photo there, then on production with
    B3. `main` doesn't read the setting, so on production it works from the deploy on. Not measured:
    whether checks that don't think are less careful with a photo that should be refused. If staging still
    refuses ordinary photos, run the probe on a few of your own:
    `npm run moderation:probe -- --yes --images <folder> --variants today,effort-none`.
  - `ai:caps` stopped at its last table: production's database has a `plan_versions` table with no plans.
    Found out on 2026-12-11; the fix is B2.
  - With a paid model later: run `npm run ai:caps` against production as before (set `DATABASE_URL` to
    production's database address in the terminal for that one command), and price each action from it.
    No script brings the tables up to date (only the server does), so any of them can run against production
    before the deploy.
- [x] **B2. Back up production's database, then take out what development put in it.** Done 2026-12-13: step 3 run on
  production, then `schema:check` there says `MATCHES main`. You skipped the backup (step 2), as there are no real
  users yet (5 accounts, yours and testers'). Found 2026-12-11:
  your local `npm run dev` used production's database (`DATABASE_URL` in `backend/.env`), so it applied this
  branch's migrations `0012` to `0019` there as they were written, an early draft of `0015` too, and
  `plan_versions` has no plans (they were added to `0013` after it had run there). Deployed like that, the
  server would apply only `0020`, and with no plans every AI request, upload and plan screen would fail and no
  trial could start. Rehearse steps 3 and 4 on staging first (section 0).
  The live database is on **Supabase** (Singapore, `aws-1-ap-southeast-1.pooler.supabase.com:5432`, confirmed
  2026-12-13); Railway runs only the server. Its address is the server's `DATABASE_URL` in Railway's Variables.
  1. Done 2026-12-13.
     Point `backend/.env` away from production: leave `DATABASE_URL` empty for a database on your computer.
     `npm run dev` now refuses a database that isn't on your computer: it says so and stops. The scripts
     (`ai:caps`, `ai:costs`, `avatar:review`, `launch:check`, `schema:check`) never change the tables, so they
     are safe on production. The accounts, notes and AI requests you made while testing are in production too.
  2. Back up the database. Supabase says it backs up Pro, Team and Enterprise projects daily, and recommends
     that Free ones export their own ("Database Backups", read 2026-12-13), so make one whatever the plan is.
     Docker Desktop must be running. In PowerShell, in `backend`, run this line by itself and paste the
     address from Railway when it asks (it shows only stars):

     ```powershell
     $s = Read-Host "Paste DATABASE_URL" -AsSecureString; $env:DATABASE_URL = [Net.NetworkCredential]::new('', $s).Password.Trim()
     ```

     Then the backup. It only reads, and checks that it is talking to Supabase (`certs/supabase-ca.crt`):

     ```powershell
     New-Item -ItemType Directory -Force F:\studyme-backups | Out-Null
     docker run --rm -e DATABASE_URL -e PGSSLMODE=verify-full -e PGSSLROOTCERT=/certs/supabase-ca.crt -v "${PWD}\certs:/certs:ro" -v "F:\studyme-backups:/backup" postgres:17 sh -c 'pg_dump -d $DATABASE_URL -Fc --no-owner --no-privileges -n public -n drizzle -f /backup/studyme.dump && pg_restore --list /backup/studyme.dump | grep -c TABLE.DATA && ls -l /backup/studyme.dump && echo BACKUP-OK'
     ```

     It ends with `BACKUP-OK`. A second run overwrites the file, so rename the first. The file holds every
     student's data: keep it out of the repository and off shared drives, and delete it when it is no longer
     needed. Photos and files are in R2, not in it. Tried on 2026-12-13 on throwaway databases: backed up,
     restored, reset with step 3, then `MATCHES main`. The deploy then applies `0012_ai_credits` to
     `0020_deleted_ai_spend` when the server starts (`src/db/client.ts`).
  3. Run this on production's database, as one piece, in Supabase's SQL Editor. It takes out this release's tables and columns, and
     their migration records, leaving the tables as `main`'s migrations make them. `main`'s server, running
     now, reads none of them. What is in them came from testing: no plans and no trials. Run twice, the
     second time changes nothing.

     ```sql
     begin;
     drop table if exists deleted_ai_spend, ai_ceiling_alerts, admin_actions, subscription_emails, credit_ledger, credit_balances, mcp_idempotency, mcp_usage, subscriptions, plan_versions;
     alter table ai_requests drop column if exists country, drop column if exists currency;
     alter table ai_usage drop column if exists credits, drop column if exists micro_usd;
     alter table handwriting_imports drop column if exists credits, drop column if exists cost_micro_usd;
     alter table handwriting_import_pages drop column if exists cost_micro_usd;
     delete from drizzle.__drizzle_migrations where created_at > 1796732299844;
     commit;
     ```

  4. `npm run schema:check`, in the terminal where step 2 set `DATABASE_URL`, after
     `$env:DATABASE_CA_CERT = "certs/supabase-ca.crt"`. It only reads, and must say `MATCHES main`. If it says `MATCHES NEITHER`, don't deploy:
     send me its list (table and column names only).

  `test/production-reset.test.ts` runs step 3 as written here, on a database made the way production's was.
- [ ] **B3. Production settings on Railway** (names only, from `.env.example`):
  - [x] `ADMIN_EMAILS`: set 2026-12-13, its account's email verified. Your own email. Without it the admin pages are off, and you can't give pilot
    students their plans. Your account must have that email verified, or the admin pages say "Not an admin".
    An account made by signing in with Google usually has it verified; one made with an email and password
    never does, until its email is changed in the app and the change confirmed (Account → Security → Email).
    To check, in Supabase's SQL Editor (it only reads):
    `select email, email_verified from "user" where email = 'you@example.com';`
    If it says `false`, change the account's email there to another address of yours and confirm it from
    that inbox, then put that address in `ADMIN_EMAILS`, or change it back the same way, which confirms the
    first one. The confirmation goes by email, so it needs emails working (the next item). `main` has the
    same screen, so this can be done now.
  - [x] Set 2026-12-13: `mail.studymeai.com` is verified in Resend, and `EMAIL_FROM` is on it.
    `RESEND_API_KEY`, and `EMAIL_FROM` on your own domain, verified in Resend (resend.com/domains), as
    `StudyMeAI <address@your-domain>`. Resend's testing address `onboarding@resend.dev` (the value in
    `.env.example`, and what an unset `EMAIL_FROM` means) only sends to your Resend account's own email, so
    students would get no password resets, account notices or trial reminders. The server warns at start
    when the key is missing, when `EMAIL_FROM` is the testing address, and when it isn't an email address
    (then nothing is sent, and the reminders wait until it is fixed).
  - [x] `TRIAL_DAYS`: unset, so 7 days. Leave unset for 7 days, or set the length you want. On the first start, every
    existing account starts its trial.
  - [ ] **After the deploy, not before** (`main`'s server still reads most of them): remove settings that no longer
    do anything (the server names any that are left at start):
    `FILE_QUOTA_MB`, `AI_DAILY_TOKENS`, `AI_DAILY_LIMIT`, `AI_CREDIT_TOKENS`, `AI_SMART_WEIGHT`,
    `AI_DAILY_CREDITS`.
  - [ ] Optional: `MCP_FLAG_WRITES_PER_DAY` (default 2000) flags heavy AI-app use for review.
  - [x] `MODERATION_REASONING_EFFORT=none` (B1, profile photos): set 2026-12-13. Upload a photo after the deploy.
  - [x] `AI_MODEL_PRICES=nvidia/nemotron-3.5-super-vl:free=0/0`: set 2026-12-13, so a request whose cost the
    provider doesn't report isn't logged at the dearest price.
  - [ ] `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=200`, so a deploy lets requests in progress finish before Railway
    stops the old server (README "Deploys"). Unset it is 0: every deploy cuts them off, and the server warns at start.
  - [ ] Health check: Healthcheck Path `/health`, in the service's Settings (a setting, not a variable), so a
    deploy whose server can't start never gets traffic (README "Deploys"). The next deploy should show a
    healthcheck step that passes.
- [x] **B4. Resend's limits.** Fine for now: Resend's free plan sends 100 emails a day and 3,000 a month (its
  documentation, read 2026-12-13), and there are 5 accounts. Look again before inviting many students. Every existing account's trial starts in the same hour, so all their
  reminders fall due together, on day 5 and on day 7. How many: `npm run launch:check` on the staging copy
  says "every account (N) has had its free trial"; N is about the number of reminders due on each of those
  days. Resend's free plan has a daily quota; paid plans have only a monthly one (Resend's errors page, read
  2026-12-11; the numbers are on Resend's pricing page, verify). Once a quota is used up, Resend answers 429:
  - the reminders stop, and are tried again every hour; one still unsent when the next falls due is skipped
    (a day-5 reminder still unsent on day 7);
  - account emails fail until the quota resets, and aren't tried again: password reset links, email-change
    and deletion links, and sign-in alerts (a student can ask for a link again).

  Pick a plan whose quota covers them, N on each of those two days, with room left for account emails.
  Password reset emails are the ones anyone can ask for: Better Auth takes 3 requests a minute from one IP
  address, and the server sends one account at most 5 an hour (`RESET_EMAILS_PER_HOUR`).
- [x] **B5. The AI ceiling.** `AI_MONTHLY_BUDGET_USD=5` set 2026-12-13. Set `AI_MONTHLY_BUDGET_USD` to what a month's AI may cost (README "AI
  ceiling"). Once the month's spend reaches it, AI on the free plan and reading handwriting pause, and
  everyone else gets the fast model, until the month ends (India time); `ADMIN_EMAILS` get an email at 80%
  and at 100%, and the admin pages show the spend. Students see it under the AI credits line of each AI
  screen in app builds made after 2026-12-10; older builds show only the "paused" errors, and say
  nothing about the fast model. It needs `RESEND_API_KEY` for the emails. The spend
  is read once a minute, so it can go a little past the budget: also set a credit limit on the OpenRouter
  key itself, if OpenRouter offers one (verify), a little above the budget. The 40%-of-revenue rule waits
  for billing ([billing-design.md](billing-design.md)). On the free model (B1) the month's spend stays at
  US$0, so the ceiling never stops anything; set it anyway, for the day a paid model is used.
- [ ] **B6. Legal minimum for a pilot.** Needed before the first real student, not for a deploy only you and your
  testers use. Ask a lawyer whether a pilot needs the privacy policy and terms
  published first, and consent from a parent for students under 18. Both documents are placeholders
  ([legal/README.md](legal/README.md)). If the pilot app is handed out through a Google Play testing
  track, Play asks for a privacy policy address (verify).
- [x] **B7. Microsoft sign-in can't claim someone else's email.** Closed 2026-12-13: Microsoft sign-in is off on
  production (`https://api.studymeai.com/api/config` lists only `google`), and you said nobody ever used it, as
  it was never launched. This item used to say production was open: that was read from `main`'s code, and the
  live server hadn't been checked. **Keep `MICROSOFT_CLIENT_ID` unset on Railway until the merge.** The rest of
  this item is only for turning Microsoft sign-in on before then.
  - Why: with it on, `main` joins a Microsoft sign-in to any account with the same email. It takes that email
    from the `email` claim in Microsoft's sign-in token (Better Auth 1.7.28, on `main` and this branch, reads no
    other), and a work or school account's email is whatever its organisation typed. With `MICROSOFT_TENANT_ID`
    unset or `common` (the default), any organisation's accounts can sign in, so whoever runs one could sign in
    as any student. This release joins a Microsoft sign-in only when Microsoft says the email is verified
    (`src/auth/auth.ts`), but only from the merge.
  - **Either: Microsoft leaves unverified emails out.** With `removeUnverifiedEmailClaim` set on the app
    registration, Microsoft leaves the `email` claim out when the email's domain isn't verified. Its documentation
    says that is the default "except for single-tenant apps and for multitenant apps with previous sign-in
    activity with unverified emails", so set it yourself. It is changed with Microsoft Graph: Microsoft's
    documentation doesn't list it on the app's Manifest page (checked 2026-12-11).
    1. Open Graph Explorer (developer.microsoft.com/graph/graph-explorer) and sign in with the account that
       registered the app, or an Application Administrator of its organisation.
    2. Run `GET https://graph.microsoft.com/v1.0/applications(appId='CLIENT_ID')?$select=id,displayName,authenticationBehaviors`,
       with your `MICROSOFT_CLIENT_ID` from Railway in place of `CLIENT_ID`. If it says permissions are missing,
       consent to `Application.ReadWrite.All` under "Modify permissions", and run it again.
    3. If `removeUnverifiedEmailClaim` isn't `true`, run `PATCH https://graph.microsoft.com/v1.0/applications/ID/authenticationBehaviors`,
       with the `id` from step 2 in place of `ID` and the body `{ "removeUnverifiedEmailClaim": true }`. It
       answers 204. Step 2 then shows `true`.

    A student whose Microsoft account's email isn't on a verified domain then can't sign in with Microsoft, even
    to an account it was joined to before: Better Auth refuses a Microsoft sign-in that brings no email. (On
    `main` the sign-in just fails; after the merge it ends on the sign-in problem page.) They can use "Forgot
    password".
  - **Or: turn Microsoft sign-in off again** until the merge: remove `MICROSOFT_CLIENT_ID` on Railway and deploy
    the change (production starts again on the same `main`). The app then shows no Microsoft button (`main`'s app
    shows the sign-ins `/api/config` lists). Students already signed in stay signed in while they use the app (a
    sign-in lasts 7 days and is renewed with use). One who signs in only with Microsoft can't sign in again until
    it is back, but can use "Forgot password": Better Auth gives an account without a password one. How many sign
    in only with Microsoft (it only reads, and shows only a number):

    ```sql
    select count(*) as microsoft_only from "user" u where exists (select 1 from account a where a.user_id = u.id and a.provider_id = 'microsoft') and not exists (select 1 from account a where a.user_id = u.id and a.provider_id <> 'microsoft');
    ```

    Set `MICROSOFT_CLIENT_ID` again after the merge: from then on the server refuses unverified emails itself.
  - "Forgot password" helps only while emails reach students (B3: `EMAIL_FROM` on a domain verified in Resend).
  - **Then, either way: did anyone already get in?** Until this is done, a Microsoft sign-in joins any account
    with the same email. If Microsoft sign-in has been on in production, list the accounts that got a Microsoft
    sign-in after they were made, in Supabase's SQL Editor (it only reads; it shows students' emails, so keep the
    output to yourself):

    ```sql
    select u.id, u.email, u.created_at as account_made, a.created_at as microsoft_added from account a join "user" u on u.id = a.user_id where a.provider_id = 'microsoft' and a.created_at > u.created_at + interval '1 minute' order by a.created_at;
    ```

  - Each line is either the student adding Microsoft themselves, or someone else getting in. Ask the student about
    any you can't explain. To see what was done on one of those accounts, put its `id` in place of `USER_ID` (this
    also only reads): its account history, its sign-ins, and the AI apps connected to it.

    ```sql
    select event, created_at from account_audit_log where user_id = 'USER_ID' order by created_at;
    select provider_id, created_at from account where user_id = 'USER_ID' order by created_at;
    select c.name as ai_app, x.created_at from oauth_consent x join oauth_client c on c.client_id = x.client_id where x.user_id = 'USER_ID';
    ```

    An `email.changed` after the Microsoft sign-in was added means the account's email may no longer be the
    student's (the list above shows the email it has now): stop there and ask me, as the statements below don't
    give it back. The history keeps `ACCOUNT_AUDIT_DAYS` days.
  - To shut that person out: back up first (as in B2), then run this as one piece, with the account's `id` in place
    of each `USER_ID`. It takes the Microsoft sign-in off the account, signs the account out on every device (the
    student too: they sign in again the way they first did), disconnects every AI app connected to it (the student
    connects theirs again), and voids any email change or account deletion link not yet used:

    ```sql
    begin;
    delete from account where user_id = 'USER_ID' and provider_id = 'microsoft';
    delete from session where user_id = 'USER_ID';
    delete from oauth_consent where user_id = 'USER_ID';
    update oauth_refresh_token set revoked = now() where user_id = 'USER_ID' and revoked is null;
    update oauth_access_token set revoked = now() where user_id = 'USER_ID' and revoked is null;
    update account_tokens set used_at = now() where user_id = 'USER_ID' and used_at is null;
    commit;
    ```

    `test/auth.test.ts` runs every block in B7 as written here: these three on such an account, and the count
    above. What the other person saw or changed in the student's notes, decks and files isn't undone.

## 2. Deploy, in this order

- [x] Push the branch: done 2026-12-10 (`plans-credits-trial` on GitHub). Merge it to `main` only once section 1 is done, because Railway
  deploys `main` to production. Storage limits, AI apps' daily limits, AI credits and the trial must go out
  together, and they will, because they are all on this branch. Shipping storage limits without the trial
  would drop existing users from 1 GB to Free's 100 MB. On 2026-12-11 `main` was still at `66f26d6`, where
  this branch starts, so the merge is a fast-forward with no conflicts. If `main` has moved since, merge it
  into this branch first and run both test suites again.
- [ ] Watch Railway's log as the server starts: the migrations ran, and there are no warnings about
  settings or AI models.
- [ ] After the first sign-ins, the log has no line saying `Rate limiting could not determine a client IP` (as
  on staging; see section 6). Production runs the same Better Auth today, so you can search its log for it now.
- [ ] `npm run launch:check` against production (set `DATABASE_URL` as in B1): every check PASS or INFO.
  Run it again an hour later: still PASS (new accounts get their trial at sign-up, and the hourly sweep
  catches any missed), and no AI credits held too long.
- [ ] Ship the app. Nothing native changed on this branch, so an EAS update on the channel the pilot builds
  use is enough. `eas.json` has `development`, `preview` and `production`, and `npm run update:preview`
  publishes to preview. (Checked on 2026-12-10: `package.json`, `package-lock.json`, `app.json` and `eas.json`
  are the same as on `main`. `runtimeVersion` follows the app version, so the update reaches builds made with
  the same `version` in `app.json`.) The Android and iOS bundles build: checked on 2026-12-11 at `9f4cb63`
  with `npx expo export --platform android --platform ios`, with the server address the update script
  sets and no `.env`.
- [ ] The web app (not public yet, behind a code) needs nothing: Cloudflare rebuilds it from `main` on every
  push, so the merge updates it together with the server (mobile/README.md, "Web app"). It builds: checked on
  2026-12-11 at `9f4cb63` with `npm run build:web`'s command (`expo export --platform web`), production's
  `EXPO_PUBLIC_API_URL` and no `.env` (`_headers`, the manifest, `sw.js` and the new screens are in it). Check Cloudflare's build log after the
  merge, and that Cloudflare's build settings give it that address too (verify).
- [ ] Older app builds keep working. The deploy reaches every build at once, and the app update only reaches
  phones bit by bit. Checked on 2026-12-10 by reading `main`'s app (`66f26d6`) against this server; the build in
  students' hands may be older than that (verify which update the production channel has):
  - They show the server's own message for every refusal (`error`), and read only `used`, `limit` and
    `left` from `usage`, which are all still there. The numbers are AI credits now; they still call them
    "AI tokens".
  - Out of credits: the message says what the request needs, what's left and when credits reset. It doesn't
    mention the lighter version, because these builds can't ask for it (newer builds offer it).
  - Over the plan's storage: the rest of the sync goes through, and the sync line (Account tab, and the note)
    says "1 attached file could not be uploaded." with the storage message. The server refuses before any
    bytes are sent, and each sync asks again until there's room.
  - A new learning path: the plan's message. No Memories lock (the server still checks AI apps and imports).
  - Handwriting imports: the same fields (`estimate`, `tokensUsed`, `out_of_tokens`), now counting AI credits.
    A stop at the AI ceiling (new) shows the server's message.
  Check one by hand (section 4).

## 3. Set up the pilot

- [ ] Choose the students, and how long the pilot runs.
- [ ] Give each a plan: Admin → Find an account (their email) → Give a plan. Set Days to how long the pilot
  runs (blank: until you end it) and write "pilot" as the note, so it shows in `admin_actions`. A plan given
  by hand wins over the trial while both run, if it is the higher plan.
- [ ] Don't publish a new plan version on production as a test: everyone on Free, and everyone given that
  plan from then on, gets it at once.
- [ ] Tell the students:
  - AI credits come back every day at midnight India time.
  - New learning paths and Memories need Plus or higher.
  - Their files are never deleted when a plan ends.
  - Where to report problems.

## 4. Check by hand after the deploy (a phone, the admin pages)

The app's manual checklist covers most of this: [mobile/TESTING.md](../../mobile/TESTING.md), sections
"Plans and AI credits", "Feature locks", "Learning paths with ChatGPT or Claude" and "Import handwritten
notes". A new test account starts on the Starter trial: for the checks on Free, end its trial on its admin
page ("End now"). Also check:

- [ ] **Emails reach students.** Ask for a password reset for a test account whose email isn't your Resend
  account's: it arrives, from `EMAIL_FROM`. If it doesn't, Railway's log says why after "Could not send the
  password reset email": "Resend refused the email (403)" means `EMAIL_FROM` is on a domain Resend hasn't
  verified, or is the testing address.
- [ ] **A new test account.** It shows the Starter free trial, 7 days, on Account → Your plan.
- [ ] **An existing account.** Its trial started on launch day.
- [ ] **The live AI smoke test.** Give your own test account Pro on the admin pages (100 AI credits a
  day), then run each AI screen once, with each summary format, voice-note style and handwriting style: 30
  requests (the 6 summary formats; Tidied up, Study notes, and My words into another language; Tidy study note
  and Word for word; the 19 other actions once each), plus one handwriting import of 2 pages. These are real
  AI calls on your key; I make none.
  - At 1 credit a request (B1), the 30 take 30 credits and the import 2 to 9 by its options (it shows its
    estimate before it starts).
  - On the free model it costs nothing, but its 32 to 39 requests come out of OpenRouter's daily free-model
    quota, shared with every student (B1): at 50 a day, that is most of a day's AI for everyone. Run it once
    the account has the 1,000 a day, or when students aren't using the app.
- [ ] **Out of credits.** On a Starter account after B1, spending the day's credits shows the
  out-of-credits message with the reset time. When it fits, the lighter version is offered.
- [ ] **Admin pages.**
  - Only `ADMIN_EMAILS` can open them: another signed-in account gets "Not an admin" (403), and someone
    signed out is sent to sign in.
  - Give a plan, then end it early ("End now", with a reason).
  - The admin home's "AI requests, last 7 days" counts the smoke test in today's row, and the test
    account's page shows the AI credits it used today. "Flagged for review" stays empty: it lists an
    account only on a day its AI apps made over `MCP_FLAG_WRITES_PER_DAY` changes (2000 by default).
- [ ] **Storage after a downgrade.** On a test account with no plan given, upload over 100 MB of files, then
  end its trial (during the trial the limit is Starter's 200 MB): its files still open, and a new upload is
  refused.
- [ ] **AI apps (ChatGPT or Claude) on Free.** The 11th change in a day is refused with the plan's
  message. Reads still work.
- [ ] **An older app build** (the one in students' hands now). Sign in, run one AI request, and open a
  learning path. On a Free account, run out of credits: the message says when they reset, and offers nothing
  the build can't do.
- [ ] **Deleting a test account** works, and its plan rows go with it.

## 5. Watch during the pilot (daily)

- [ ] `npm run ai:costs`: spend per student. Compare it with what their plan's price would bring in.
- [ ] Admin pages: AI use, and flagged accounts.
- [ ] Railway log: errors, and AI requests failing (`ai_requests.status = 'error'`).
- [ ] Railway log: search `App crash` and `App error`, the errors students' apps reported (backend README, "App error
  reports"). Any `App crash`, or the same error many times: tell me, with the lines. They don't say whose app it was.
- [ ] AI requests that took too long (over 3 minutes). They are logged with no cost, because the provider
  never says, but it may still have billed them (verify with OpenRouter), so the AI ceiling and the admin cost
  table leave them out. Count the last day's in Supabase's SQL Editor (it only reads):
  `select count(*) from ai_requests where error like 'The AI took too long%' and created_at > now() - interval '1 day';`
  More than a few a day: tell me, and look at the OpenRouter key's spend against `npm run ai:costs`.
- [ ] Resend: bounced and refused emails (trial reminders on day 5 and day 7 of the trial).
- [ ] When to stop or step in: the 80% email, or spend near the B5 budget, a student charged credits for a failed request
  (they should be refunded automatically), or a plan showing wrongly. To step in, end grants on the
  admin pages, or roll back (section 7).

## 6. Known gaps going into the pilot

| Gap | Status |
|---|---|
| No billing: plans only by hand | the server's side is built and off (2026-12-14, [billing-design.md](billing-design.md), "Switching it on"); waits for the Play Console account, then the app's Buy buttons |
| Someone could pay for one month, store 10 GB and have it kept for ever | fixed 2026-12-14, as you chose: after a paid plan, files over Free's storage are kept 12 months, then the oldest go until the rest fit, with three emails first (README "File storage"). It starts only once someone has bought a plan |
| Terms, privacy policy, GST | placeholders ([legal/README.md](legal/README.md)) |
| AI ceiling is a budget set by hand, not 40% of revenue | built 2026-12-10 (`AI_MONTHLY_BUDGET_USD`); the revenue rule waits for billing |
| No country on `ai_requests` | the columns exist (2026-12-10); `currency` is filled (`INR`), `country` waits for billing |
| Ads | an on/off flag per plan only; the app shows none |
| "Advanced reminders" and "advanced AI" | in the plans, checked nowhere until you define them |
| Older app builds: no Memories lock in the app; offline, nothing is locked | accepted in step 8; the server still checks new paths, AI apps and imports |
| Records of what admins did to a student go when that student deletes their account | decided 2026-12-10: deleted with the account, as now, so nothing about a deleted student stays; records of payments come with billing |
| Deleting an account took its AI requests out of the month's AI spend (they go with the account), so the AI ceiling and the admin overview's days counted less than the provider billed | found 2026-12-11 (on a scratch database, deleting an account with $4.50 of a month's $5.50 left $1.00); fixed the same day, as you chose (A): what its requests cost is first added to each India day's total in `deleted_ai_spend` (migration `0020`), which holds nothing about the account |
| Deleting an account and signing up again with the same email gives a new free trial | found 2026-12-11; follows from keeping nothing about a deleted student (one trial per account), and a new email gives a new trial anyway |
| AI requests that take over 3 minutes are logged with no cost, though the provider may bill them | decided 2026-12-10: watched daily during the pilot (section 5), not estimated |
| The server's path mastery didn't count `withSolution` or time outside sessions like the app's | fixed 2026-12-10; the `path-parity` test passes |
| Rolling back: `0012_ai_credits`'s "To undo" didn't take out its migration record, so deploying again after a full undo would have left its 3 columns out (`ai_usage.micro_usd`, the imports' `cost_micro_usd`) | fixed 2026-12-10; `test/upgrade.test.ts` runs every undo and a deploy after it |
| Better Auth's limits (sign-in and sign-up 3 every 10 seconds, password reset requests 3 a minute) count per IP address, which it reads from `X-Forwarded-For` when that holds one address. Railway's documentation doesn't mention that header; it names `X-Real-IP` as the client's address. Without an address, Better Auth logs `Rate limiting could not determine a client IP` once, and every student shares one count, so a few sign-ins at once, or one person on purpose, can hold up everyone's sign-ins | found 2026-12-11, on `main` too (the same Better Auth). Search the log (sections 0 and 2). If the line is there, the server can read `X-Real-IP` instead, once a test on staging shows Railway sets it itself rather than passing on what the client sent (verify) |
| Real Postgres: two requests at once taking the last credits | `npm run credits:race` passed on a local Postgres 17 on 2026-12-10, and fails without the row lock ([pilot-test-report.md](pilot-test-report.md)); run it on staging too (section 0) |

## 7. Rolling back

1. Redeploy the previous `main` commit. It doesn't read the new tables, so it runs with them in place. (Checked
   on 2026-12-10: `main`'s own tests pass on a database with this release's tables, up to `0019`; `0020` adds
   one table `main` never reads. See [pilot-test-report.md](pilot-test-report.md).)
2. Only if the tables must go, and only once step 1's server is running: run the "To undo" SQL in the header of
   each migration, newest first (`0020_deleted_ai_spend` down to `0012_ai_credits`), in one transaction
   (`BEGIN;` … `COMMIT;`), so that a mistake changes nothing. The order matters: an older table can't go while a
   newer one still points at it. `test/upgrade.test.ts` runs exactly this.
   - This deletes every trial, grant, credit record, admin record and AI ceiling alert made since the deploy,
     and the day totals of accounts deleted since (`deleted_ai_spend`).
   - Each undo also takes its migration's record out of `drizzle.__drizzle_migrations`, so deploying this release
     again runs them all again. Then **every account gets a new 7-day trial** (the old ones went with their
     table), and that day's AI credits start full again.
