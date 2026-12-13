# Test report: plans, AI credits, trial, admin, feature locks and the AI ceiling

Run on 2026-12-12, branch `plans-credits-trial` at commit `de7c7c1` (as pushed to GitHub), on Windows 11
with Node v22.23.2. It is for the pilot checklist ([pilot-checklist.md](pilot-checklist.md)). The runs at
`2b76c84` (2026-12-09) and `5b4ddfa` (2026-12-10) are summed up under "Earlier runs" below.

**The tests made no live AI calls.**
- The server tests give the AI a fake key (`OPENROUTER_API_KEY: 'test-key'`) and a fake model.
- The shell that ran them had no AI keys set.
- The app tests mock the server.
- The one live test (Cloudflare R2) runs only with `R2_INTEGRATION=1`, which wasn't set.
- The only live AI requests for this work were `npm run moderation:probe`'s, which you ran with your key on
  2026-12-11 and 2026-12-12, with your approval: 30 requests to the free model each time, US$0 (below).

## Results

| Check | Command | Result |
|---|---|---|
| Server tests | `npx vitest run` (backend) | 581 passed, 1 skipped, of 582; 46 files; 373 s |
| App tests | `npx jest --maxWorkers=2` (mobile) | first run 1,527 of 1,529 (2 timeouts, below); second run 1,529 of 1,529; 158 suites; 154 s |
| Server types | `npx tsc --noEmit` (backend) | no errors |
| Script types | all 8 `scripts/*.ts` | no errors (see below) |
| App types | `npx tsc --noEmit` (mobile) | no errors |
| App lint | `npx expo lint` (mobile) | no problems |
| Server lint | none | the server has no lint script |

`backend/tsconfig.json` doesn't include `scripts/`, so `npm run typecheck` doesn't check the scripts.
All eight were typechecked with a temporary config that extends the server's.

The app suite was run after the server's, with two workers: run together, or with more workers, the app's
tests time out. In the first full run, 2 tests in `__tests__/screens/deck.test.tsx` failed. The first took
longer than Jest's 5-second limit, and the next didn't find its card. This work doesn't touch the deck screen
(nothing for it in `git diff origin/main`). The file passed alone twice (17 of 17, about 17 s each), and the
second full run passed every test. The same file failed the same way once on 2026-12-10.

### The skipped test

`test/r2-live.test.ts` stores and reads back an image in the real R2 bucket. It is off by default and
was left off: it needs the bucket's credentials from `.env`.

### Earlier runs

2026-12-10, at `5b4ddfa`: server 530 passed, 1 skipped, of 531 (41 files); app 1,526 of 1,526; both
typechecks and `scripts/ai-caps.ts`'s had no errors; the app's lint had no problems.

2026-12-09, at `2b76c84`: 485 passed, 1 failed, 1 skipped. The failure, `test/path-parity.test.ts` › "judges the same for 300 random
topics", wasn't from this work: the server's learning-path mastery rules (`src/paths/mastery.ts`) didn't
count `withSolution` or time studied outside sessions (`outsideSeconds`), which the app's
(`mobile/src/lib/path-mastery.ts`) had counted since 2026-12-04. It was a real bug: AI apps could be told a
different mastery than the app showed. Fixed on 2026-12-10 (`91628f5`); the test passes in this run.

## What the tests cover for this work

Server test files added by this work:

| File | Tests | Covers |
|---|---|---|
| `test/plans.test.ts` | 18 | the price list in code, the database and `GET /api/plans` agree; versions; best plan in force; `/api/plans/mine`; the plans `npm run ai:caps` reads, with or without `plan_versions` |
| `test/storage.test.ts` | 8 | storage per plan on every upload; files kept over the limit after a downgrade |
| `test/mcp-quota.test.ts` | 17 | AI apps' daily changes: reads free, failures not counted, retries with the same key counted once, a bulk call counts as 1, unlimited plans, flagging |
| `test/credits.test.ts` | 44 | holding, charging and refunding credits; idempotent retries; 8 requests at once; India-midnight days; Pro Max rollover and its cap; the stale-charge sweep; `npm run ai:caps`'s figures (output tokens, cut-offs, real cost, suggested prices, what it can't price, what each plan's credits buy) |
| `test/trial.test.ts` | 20 | one trial per account; trials for existing accounts; reminders at 3 days and 1 day; refused emails; no reminder when another plan follows |
| `test/admin.test.ts` | 15 | admin access, form tokens, publishing a plan version, giving and ending plans, flagged accounts, AI use and its 7-day cost |
| `test/features.test.ts` | 5 | locks on new learning paths and Memories, and what keeps working |
| `test/ai-ceiling.test.ts` | 28 | the month's AI spend against `AI_MONTHLY_BUDGET_USD`; at the ceiling, the free plan and reading handwriting paused, everyone else on the fast model; kept answers and answers sent again with their `Idempotency-Key` still given; what the app is told; the admins' emails at 80% and 100%; the admin pages' banner |
| `test/credit-race.test.ts` | 4 | `npm run credits:race` itself, on PGlite: its races pass, it deletes its accounts, it picks a plan with credits, and it says to run again when midnight passes (the real check is on Postgres; see below) |

Existing server tests were changed to match. AI tests now give plans and credit prices, and check what
answers that couldn't be used cost us (`test/ai.test.ts`, `test/ai-infra.test.ts`). Path tests give Plus,
and handwriting tests check Memories by plan and imports at the AI ceiling.

App test files added or extended by this work:

| File | Tests | Covers |
|---|---|---|
| `__tests__/screens/feature-locks.test.tsx` | 10 | the new-path screen, the Memories switch and the Memories screen, locked and unlocked |
| `components/account/__tests__/feature-keeper.test.tsx` | 4 | which features apply: the plan, a guest's (Free), and unknown (nothing locked) |
| `__tests__/screens/plans.test.tsx` | 3 | the Plans screen: every plan, its price and what it gives, the free trial marked; guests; a failed load |
| `data/__tests__/note-tabs.test.ts` | 7 | saving keeps a new quiz out of Memories when locked |
| `services/__tests__/ai-api.test.ts` | 9 | an Idempotency-Key with each request, the same key when the answer never came or came cut off (added 2026-12-11: before, a cut-off answer let the key go, so asking again paid twice); offering the lighter version when credits are short |
| `services/__tests__/handwriting-import-api.test.ts` | 2 | a handwriting import's answer cut off on its way says so, like no connection (added 2026-12-11: before, it said "The server said 200."; asking again was already safe, since the server answers an import as it is); the server's words for a refusal |
| `components/ai/__tests__/ai-usage.test.tsx` | 5 | AI credits left, used and carried over; a link to the plans when none are left; the AI ceiling's note (faster model, or paused) |
| `lib/__tests__/plans.test.ts`, `lib/__tests__/features.test.ts` | 5, 2 | rupees, storage sizes, end dates and plan lines; features on or off by plan, and the cheapest plan with one |

Each change made after the AI ceiling (`3aee4e0`) was also checked by breaking it on purpose, one piece at
a time: the tests caught every break.

## `npm run credits:race` on a real Postgres

Run on 2026-12-10, at `a484636`, on a throwaway PostgreSQL 17.12 in Docker on this computer (reachable
only from it), brought up to date with migrations `0000` to `0019`, then removed. No AI requests; no
production data.

| Run | Result |
|---|---|
| 8 requests at once (the default), once | all 4 races pass |
| 9 requests at once (the most), 5 times | all 4 races pass every time |
| 9 at once, twice, with the row lock taken off (`lockBalance` in `src/ai/credits.ts`, `.for('update')`) | "9 charges of 1 credit at once, with 3 credits a day" **fails both times: all 9 taken, 9 credits used**; the other 3 pass |

So the race does reach the lock on real Postgres, and the lock is what stops a day's credits being
overspent. The `Idempotency-Key` and refund races passed without the lock too: a unique index and the
refund's own check keep those to one. After the runs the database had no accounts, ledger rows, usage
rows or subscriptions left: the race deletes what it makes. Production's Postgres version isn't known
here; staging will show it.

## Added after `5b4ddfa`

Server test files and tests that came after `5b4ddfa`, from 2026-12-10 to 12. All are in this run. The test
counts in the table above include the new ones.

| File | Tests | Covers |
|---|---|---|
| `test/launch-check.test.ts` | 6 | `npm run launch:check`: a migrated database passes; accounts without a trial; charges held too long; migrations missing or newer; a closed database and one before any migration fail with the reason |
| `test/upgrade.test.ts` | 7 | this release deployed on a database `main` has used: rows kept, new columns' defaults, a trial for each existing account, an existing student's plan, storage and AI credits on launch day and after the trial; then rolled back with each migration's "To undo" SQL (the tables exactly as `main`'s migrations make them) and deployed again (every migration runs again) |
| `test/auth.test.ts` | 6 new | a Microsoft sign-in (Microsoft faked) for an email that already has an account: refused when Microsoft doesn't say the email is verified, or when the account's own email was never confirmed (an email-and-password sign-up), joined when both are; a refused or cancelled sign-in, and Better Auth's own error page, land on `/account/sign-in-problem`, which says why and shows nothing from the link but a short code; checklist B7's SQL, run as written there, on an account a Microsoft sign-in was joined to the old way: the account is listed, then signed out everywhere, its AI app cut off and refused a new token, its email change link void, and the Microsoft sign-in gone and refused again; B7's count of accounts that sign in only with Microsoft (added 2026-12-11) |
| `test/credits.test.ts`, `test/ai.test.ts` | 3 new | a request is marked paid for only together with its day's count (if that fails, the charge stays held and is given back in full); an answer, or a handwriting page, once paid for is still given when it can't be logged or kept, and charged once |
| `test/account.test.ts` | 1 new | deleting an account that has a profile photo, a plan, a free trial and its reminder, AI credits and requests, a connected AI app that made a change with a retry key, and admin actions; then every column of every table is searched for its id and email: the id is left only in the account audit log and the photo's checks, the email only on what the account did as an admin, and nobody else's rows change |
| `test/ai-ceiling.test.ts` | 3 new | a deleted account's AI requests: after two accounts are deleted, the month's spend and the admin overview's days are what they were (the ceiling stays reached), kept as India-day totals with the failed share and nothing else; counted once even when the account then fails to go; the account still deleted when the totals can't be written |
| `test/password-reset.test.ts` | 1 new | one account is sent at most 5 reset emails an hour; every request, past the limit or for an email with no account, gets the same answer; the links already sent still work; each account has its own limit |
| `test/production-reset.test.ts` | 3 | checklist B2's reset SQL, read from the checklist, on a database made the way production's was: before it, neither release's tables; after it, exactly `main`'s with `main`'s rows, and a second run changes nothing; the deploy after it makes every plan and the trials; a database `main` alone made is left as it was |
| `test/scripts.test.ts` | 2 | every script opens the database without bringing its tables up to date; `npm run ai:costs` and `npm run avatar:review` work on a database `main`'s migrations made and leave its tables as they were |
| `test/connection.test.ts` | 5 new | `npm run dev` starts only on a database on this computer, or the one `DEV_DATABASE_HOST` names; the real server, started as `npm run dev` on a remote database, stops before connecting, and started as `npm start`, as production is, goes on |
| `test/moderation-probe.test.ts` | 11 | `npm run moderation:probe`, with the model faked: its "today" request is exactly the server's photo check, and each variant changes one setting; ten drawn pictures; free models only, and nothing sent without `--yes`; answers read as the server reads them; at most 30 requests, a refused variant not sent again, a stop on a busy answer, a refused key or 3 failures in a row; the key only in the header; the provider's error details |
| `test/credits.test.ts` | 1 new | every charged request priced at 1 credit on production's free model, none left without a price (checklist B1) |
| `test/trial.test.ts` | 2 new | `EMAIL_FROM`: a start-up warning in production while it is Resend's testing address (set, or unset), and wherever emails go to Resend while it isn't `email@example.com` or `Name <email@example.com>` (stray quotes, a missing `>`, two addresses); with such a sender nothing goes to Resend, and the trial reminders wait instead of being marked refused for good, then go out once it is fixed |

With them the server suite gave 559 passed, 1 skipped, on 2026-12-11. The first two files were also checked by breaking what
they cover on purpose (10 breaks, and 7 + 5): the tests caught every one. The refused Microsoft sign-in was run
on the server before the fix too, where it signed in as the other account. The sign-in problem page was broken 7 ways
(no redirect to it, codes looked up as any object key, any code shown, the link's description shown, cacheable,
"too slow" codes not grouped, the link back pointing at the server): the tests caught every one. B7's statements were checked by taking out each line
in turn: the test caught 5 of 6. The sixth revokes stored AI-app access tokens; this server's AI-app tokens are
JWTs, which aren't stored (none were in the test), and taking out consent already stops them, so it changes nothing
today. It stays because the app's own Disconnect (`src/mcp/connections.ts`) does the same. The paid-answer
tests were checked the same way (settling in two steps, logging or keeping an answer that throws): each
break failed them.

A read of the AI credit code after these tests found one real gap: marking a charge paid for and counting it
on its day were two separate writes. If the second failed, the charge stayed taken but couldn't be given back,
so the student paid for a request that answered with an error. They are one transaction now. The plans, free trial,
storage limits and AI apps' daily changes were read the same way (`src/plans/service.ts`, `trial.ts`,
`src/files/quota.ts` and its callers, `src/mcp/quota.ts` and the wrapper in `tools.ts`): nothing to fix. As on
`main`, storage is checked before a file is counted, so uploads at the very same moment could take a student a
little over their plan's storage; being over only stops new files. The B7 test also
had a bug of its own: it read the checklist expecting LF line endings, so it failed on a Windows checkout
(CRLF, as Git's `core.autocrlf` gives). It now reads either.

The rollback test found a real mistake: `0012_ai_credits`'s "To undo" didn't take its record out of
`drizzle.__drizzle_migrations`. Drizzle applies only migrations newer than the newest recorded, so after a full
undo, deploying this release again would have skipped `0012` and left its three columns out. Fixed in that
file's header (a comment: nothing runs again on a database that has it).

The deletion test was checked by breaking four foreign keys in the migrations (an admin's actions deleted with
the admin; `mcp_usage` and `subscription_emails` blocking the deletion; `credit_ledger` with none) and by leaving
the plan out of what the deletion page lists: it caught all 5. Writing it showed that deleting an account takes its
AI requests out of the month's AI spend: on a scratch database, deleting an account with $4.50 of a month's
$5.50 left $1.00, so the AI ceiling then counts less than the provider bills (checklist section 6).

Fixed as you chose (A): when an account is deleted, its AI requests leave `ai_requests` and their cost joins each
India day's total in `deleted_ai_spend` (migration `0020`) in one statement, and the month's spend and the admin
overview's days add those totals. The tests were checked by breaking it 10 ways (not keeping the cost, a failure
stopping the deletion, a second account's day overwriting the first's, the failed share lost, either total
leaving the day totals out, UTC days instead of India days twice, kept answers priced, the requests left in the
log as well): all 10 caught. The last one was missed at first, because a full deletion removes the requests
anyway; a test now runs the first step on its own. `0020` runs in the upgrade and rollback tests like the others.

Launch-day email, read against Resend's documentation on 2026-12-11: an unset `EMAIL_FROM` (and the value in
`.env.example`) is Resend's testing address, which only sends to the Resend account's own email, and nothing
said so; and an `EMAIL_FROM` Resend can't read would most likely get the 400 or 422 it gives a bad address, which
the reminders take as final, so every due reminder would have been marked refused and never sent. The server
now warns about both at start, and sends nothing with an unreadable sender (the reminders wait). The `EMAIL_FROM`
tests were checked by breaking the code 9 ways (no hold in the mailer, `EMAIL_FROM` not trimmed, the testing
warning while developing too, resend.dev found by substring or with its case kept, a blank `EMAIL_FROM` called
set, the sender checked without a key, quotes or spaces let into the address): all 9 caught, the quotes only once a
case with a stray `"` was added.

Correction, 2026-12-13: Microsoft sign-in is off on production (`/api/config` there lists only `google`), so the
hole below isn't open there, and B7 is closed. The live server hadn't been checked before.

Checklist B7, closing the Microsoft sign-in hole on production before the merge, read against Microsoft's
documentation and Better Auth 1.7.28 (the version on `main` and this branch) on 2026-12-11. B7 said to check
`removeUnverifiedEmailClaim` on the app's Manifest page; Microsoft documents it only through Microsoft Graph, so B7
now gives the Graph requests. Better Auth takes a Microsoft account's email from the token's `email` claim only,
and refuses a sign-in without one, so with that setting both `main` and this release refuse a Microsoft sign-in
whose email isn't verified. B7's new count of accounts that sign in only with Microsoft (those that turning
Microsoft off would lock out) runs in `test/auth.test.ts` with the other B7 blocks. It was broken 4 ways (other
sign-ins not checked, only a password counted as one, sign-ins counted instead of accounts, the block left out):
all 4 caught.

Who can make the server send email, read on 2026-12-11. Email changes, deletion links and password changes are
limited per account (`ACCOUNT_SENSITIVE_PER_HOUR`); the trial reminders and AI ceiling alerts come from the server.
The one anyone can ask for without signing in is the password reset, and Better Auth limits it only per IP
address, 3 a minute: from one address, 180 emails an hour, enough to fill a student's inbox or use up a small
daily email quota. Each account now gets at most 5 an hour (`RESET_EMAILS_PER_HOUR`). The test was checked by
breaking the limit 5 ways: caught when it was gone, shared by every account, one fewer, or made new for each
request. A refusal the requester could see wasn't caught, because it can't be seen: Better Auth 1.7.28 waits for
the email hook and only logs what it throws.

Better Auth reads the client's IP address from `X-Forwarded-For` only, and only when it holds one address; without
one, every request shares one count. Railway's documentation names `X-Real-IP` as the client's address and doesn't
mention `X-Forwarded-For`, so whether production's limits count per student isn't known from here (checklist
section 6).

The checklist read against the code, end to end, on 2026-12-11. What was wrong, and is fixed there:
- B3: the admin pages need `ADMIN_EMAILS` on an account whose email is verified, and an email-and-password
  sign-up never is. B3 now gives a read-only query to check, and the app's email change to fix it. Run as written
  in a scratch test (not kept): `false` and "Not an admin" after a sign-up; after changing the email to another
  address and back, confirming each, `true` and the admin pages open.
- Section 0: Better Auth keeps the keys that sign AI apps' tokens in `jwks`, encrypted with
  `BETTER_AUTH_SECRET`. In a scratch test (not kept), a server with its own secret on another server's database
  answered an AI app's token request with 500 ("Failed to decrypt private key"); after `delete from jwks;` the
  app connected and its tools loaded. Section 0 now says to clear it on staging.
- Section 0 asked to check on staging that accounts over Free's storage still open their files, but copied files
  can't open there (no production bucket), and the trial's limit is Starter's 200 MB. Taken out: section 4 checks
  it on a test account, now with its trial ended first.
- Section 4's smoke test: it is 30 requests, not "about 26" (6 summary formats, 3 voice-note styles, 2
  handwriting styles, the 19 other actions). It said to use Pro, whose 100 credits a day pay for 5 smart-model
  requests at the placeholder prices; it now says Pro Max, and what the run takes: 372 credits, plus 40 to 180
  for the import, worked out with the server's own pricing code. At the output limits it costs about US$5 (the
  longest lengths and largest counts, the import up to about US$1 of it), not US$7.
- B1 counted every learning-path action as smart-model; explaining a path's progress runs on the fast model.
- The admin steps now use the pages' names (Find an account, Days, End now). "Flagged for review" lists an
  account only past `MCP_FLAG_WRITES_PER_DAY` changes in a day (2000), so a smoke test leaves it empty.
- Section 2: the sign-in log check now comes after the server starts, and "Steps 2 to 5" names what must go out
  together.

Checked and right: each plan's credits, storage and AI-app changes; credits coming back at midnight India time;
the hourly trial sweep; the AI ceiling reading the month's spend once a minute; `main`'s 1 GB storage; and the
Dockerfile's `NODE_ENV=production`, so a staging service without `RESEND_API_KEY` sends no trial reminders.

B1, on 2026-12-11: `npm run ai:caps` on production showed every request of the last 30 days (61) on the free
model `nvidia/nemotron-3.5-super-vl:free`, at US$0. You chose to stay on it, so `CREDIT_PRICES` prices every
charged request (the 22 actions and the 4 kinds of handwriting-import request) at 1 credit on that model. A new
test in `test/credits.test.ts` checks that, with production's three model settings on that model, no request is
left without a price; taking one action's price out fails it (an earlier version of the test missed that,
because with the fast and smart models the same, the placeholder is also 1). `OUTPUT_CAPS` stays empty. The
report ended with an error: production's database has a `plan_versions` table with no plans in it, which `main`
never makes (checklist B1 asks what else it has).

B2, on 2026-12-11: production's database matched neither release. Read-only queries showed 21 migration
records: `main`'s 12, this branch's `0012` to `0019`, and one at a time no migration has (an early draft of
`0015`). `plan_versions` was empty and `deleted_ai_spend` absent. A dev server on this branch with production's
`DATABASE_URL` would have applied exactly these. Deployed like that, only `0020` would run, and every AI request,
upload and `/api/plans` call would fail for want of plans. B2 now takes them out after the backup. Its SQL drops
only what this release adds (10 tables, and 7 columns on `main`'s tables) and deletes the migration records after
`0011`. The new `npm run schema:check` must then say `MATCHES main`.
- `test/production-reset.test.ts` runs that SQL, read from the checklist, on a database made the same way.
  Before the reset the tables match neither release. After it they match `main`'s migrations exactly, with
  `main`'s rows, and a second run changes nothing. The deploy then gives 5 plans, the student's trial and a
  `launch:check` with no WARN or FAIL.
- It fails when the SQL leaves out the record delete, `plan_versions`, or `ai_requests`' columns, or deletes
  from `0011` on (each tried, then put back).
- Rehearsed on a throwaway PostgreSQL 17.12 in Docker, the SQL sent through psql. `schema:check` said
  `MATCHES main` after `main`'s migrations, then `MATCHES NEITHER` after this branch's (naming the stray record
  and the missing `0020`), `MATCHES main` after the reset and again after a second run, and `MATCHES this
  release` after the migrations and the trial sweep. `launch:check` then passed every check.

So that it can't happen again, `npm run dev` now starts only on a database on this computer (PGlite, or
Postgres on `localhost`), unless `DEV_DATABASE_HOST` names the other one's host. In development the server
treats email as on, so on this branch, with `.env` still on production, it would have started every
student's trial before launch and sent the reminders from the dev machine.
- `test/connection.test.ts` starts the real server on a database whose host can't exist. As `npm run dev` it
  stops before connecting, with the host but no password in its message. As `npm start`, which the
  Dockerfile runs, it goes on to connect, so production can't be stopped by the check.
- A real `npm run dev` (the address set in the terminal) printed the refusal.
- Each of 5 mutations fails a test: the check taken out of `server.ts`, run on `npm start` too, every host
  taken as local, any `DEV_DATABASE_HOST` let through, the whole URL in the message.

`npm run ai:costs` and `npm run avatar:review` also brought the tables up to date when they started, so either
one run on production before the deploy would have put this release's tables back after B2's reset. Now no
script does; only the server changes the tables. `ai:costs` leaves out the deleted accounts' line where
`deleted_ai_spend` doesn't exist yet. `test/scripts.test.ts` checks that every script opens the database with
`migrate: false`. It also runs both scripts on a database `main`'s migrations made: they work, and the tables
are as they were. Putting the migrations back into either script fails it, and so does taking out the
missing-table catch.

Profile-photo checks, on 2026-12-11. On production, 7 of 10 checks on the free vision model stopped at
their 4000-token limit with no answer. The 3 that answered used 357 to 441 tokens. A cut-off check refuses
the photo as if moderation were down (503, "Profile photos can't be checked right now"). OpenRouter's
documentation says reasoning counts against the limit, and a model that spends it all returns
`finish_reason: "length"` with empty content. `main` has the same limit, so this is production's behaviour
now. You chose to measure it first: `npm run moderation:probe` sends the server's check as it is, and with
thinking turned down (OpenRouter's `reasoning` setting), on ten pictures it draws itself.
- Its first run, which you ran with your key, got no answers. 20 requests had 503 "Provider returned error",
  today's request as well as the changed ones. The other 10 couldn't reach OpenRouter from your computer.
  Cost: US$0.
- The probe now prints the provider's error details and the network error's code, and stops after 3
  failures in a row.
- Its second run, on 2026-12-12, got an answer to all 30 requests, US$0. None was cut off, today's
  included: today's checks used 167 to 474 tokens (96 to 403 thinking). With `effort: none` the provider
  took the setting and every check used 70 tokens, none thinking, in about a second. `effort: low` used
  as many as today's (median 363). Every drawn picture scored 0.00 with each. So the drawn pictures
  didn't bring on production's cut-offs, and the cause isn't confirmed on real photos; you chose to skip
  a run on your own photos and go with `none` (checklist B1).
- Added after `9def247`, so not in the counts above: `MODERATION_REASONING_EFFORT`, off unless set. Set to
  a level, every photo check, by the first model and the second, sends it as OpenRouter's
  `reasoning.effort`, so once the probe finds a level that answers, it is switched on without a code change
  (on production from the deploy on: `main` doesn't read it). 3 more tests in
  `test/moderation-probe.test.ts` (14 in all): the setting read from the environment (case and spaces
  ignored), with a start-up warning for a value not in the list and for
  `AI_PROVIDER=openai`; the server's checks with it set are exactly the probe's `effort-none` request, for
  both models; no other provider gets it. It was broken 6 ways on purpose (never sent; sent to every
  provider; not sent by the second model; not passed to the check; case and spaces kept; no warning), and
  the tests caught each. With them the server suite gave 584 passed, 1 skipped (369 s), and the server's and
  the 8 scripts' typechecks no errors. The app wasn't run again: nothing under `mobile/` changed.

**`main`'s own tests on this release's tables** (rollback step 1, "it runs with them in place"): `main`
(`66f26d6`) with this release's `drizzle/` folder put in its place, so its test databases had migrations `0000`
to `0019`. Every test passed but one, `path-parity`'s "300 random topics": `main`'s known bug (above), which
doesn't touch the database. `test/share.test.ts` and `test/path-parity.test.ts` read the app's files, so `main`'s
`mobile/src` was there too.
`launch:check` was also run on another throwaway PostgreSQL 17 in Docker, the same way: every check failed with
its reason before the migrations, and passed after them.

## What the tests can't show

- **Real Postgres under load.** Tests use PGlite in memory, which has a single connection. The
  "8 requests at once" test therefore can't exercise the row lock that production depends on to stop two
  requests both taking the last credits. `npm run credits:race` makes that check on a real database, with
  no AI requests. It has been run on a local throwaway Postgres only (below); run it on staging too
  (checklist, section 0), which has production's Postgres and setup.
- **The migrations on production data.** `0012` to `0020` ran on test databases only: empty ones, and
  (`test/upgrade.test.ts`, added after `5b4ddfa`) one brought up to date by `main`'s migrations, holding three
  made-up accounts with files and AI use in `main`'s columns. Real data at production's size, and the trial
  for every existing account on it, wait for staging. The backup in the checklist (B2) is the safety net.
  B2's reset (production already has `0012` to `0019`) ran in tests and on a throwaway Postgres only;
  staging comes first (checklist, section 0).
- **Real AI.** Answer quality, and whether 1 credit a request fits once the model isn't free. Production
  runs the free model `nvidia/nemotron-3.5-super-vl:free` at US$0 (`npm run ai:caps` on production, checklist
  B1). The only live requests for this work were the moderation probe's (above): photo checks only.
  Whether that model's provider is up often enough isn't known. Every AI feature runs on it, and on
  2026-12-11 it answered nothing for a while. The live smoke test is in checklist section 4.
- **The AI ceiling on real spend.** Its spend, pauses and fast model were tested on logged requests made
  up by the tests, and its emails with a fake mailer. `AI_MONTHLY_BUDGET_USD` isn't set in production yet
  (checklist B5).
- **Real email** through Resend: delivery, limits, and how the trial reminders and ceiling alerts look in
  mail apps. What Resend answers to a sender it can't read isn't in its documentation; the server no longer
  sends one. The production `EMAIL_FROM`, and whether its domain is verified in Resend, can't be seen from here
  (checklist B3, and the email check in section 4).
- **Real phones**, older app builds, and Google, Microsoft and Facebook sign-in. These are covered by
  the manual checklist in `mobile/TESTING.md`. The AI ceiling's note in the app was checked in the test
  renderer only.
- **Billing**: none exists ([billing-design.md](billing-design.md)).
