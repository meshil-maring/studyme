# Test report: plans, AI credits, trial, admin and feature locks

Run on 2026-12-09, branch `plans-credits-trial` at commit `2b76c84`, on Windows 11 with Node v22.23.2.
It is for the pilot checklist ([pilot-checklist.md](pilot-checklist.md)).

**No live AI calls were made.**
- The server tests give the AI a fake key (`OPENROUTER_API_KEY: 'test-key'`) and a fake model.
- The shell that ran them had no AI keys set.
- The app tests mock the server.
- The one live test (Cloudflare R2) runs only with `R2_INTEGRATION=1`, which wasn't set.

## Results

| Check | Command | Result |
|---|---|---|
| Server tests | `npx vitest run` (backend) | 485 passed, **1 failed**, 1 skipped, of 487; 39 files; 199 s |
| App tests | `npx jest` (mobile) | 1,524 passed of 1,524; 157 suites; 63 s |
| Server types | `npx tsc --noEmit` (backend) | no errors |
| App types | `npx tsc --noEmit` (mobile) | no errors |
| App lint | `npx expo lint` (mobile) | no problems |
| Server lint | none | the server has no lint script |

### The failure: not from this work

`test/path-parity.test.ts` › "judges the same for 300 random topics" checks that the server's
learning-path mastery rules (`src/paths/mastery.ts`) give the same answer as the app's
(`mobile/src/lib/path-mastery.ts`).

- **The cause:** the app counts `withSolution` (exercises passed after seeing the solution), and the server
  doesn't. The app's file gained it on 2026-12-04 (`ce5da3a`); the server's was last changed on
  2026-12-03.
- **This branch doesn't touch either file** (`git diff main...HEAD`), and the test failed before this
  work began.
- **It is a real bug:** what AI apps are told about a topic's mastery can differ from what the app shows.

**Fixed afterwards (2026-12-10).**
- **The fix:** the server's mastery rules now count `withSolution` too. They also count time studied on a
  topic outside its sessions (`outsideSeconds`, added to the app on 2026-12-04 in `f068629`), which the
  test didn't catch. `src/paths/progress.ts` reads that time from the student's study events, as the app
  does.
- **The tests:** the parity test now feeds in that time as well, and `test/mcp-paths.test.ts` checks that
  only time outside sessions, on that path, counts.
- **The result:** the whole server suite passes, 490 tests with the live R2 test skipped.

### The skipped test

`test/r2-live.test.ts` stores and reads back an image in the real R2 bucket. It is off by default and
was left off: it needs the bucket's credentials from `.env`.

## What the tests cover for this work

Server test files added by this work. Each was also run alone, and all passed.

| File | Tests | Covers |
|---|---|---|
| `test/plans.test.ts` | 16 | the price list in code, the database and `GET /api/plans` agree; versions; best plan in force; `/api/plans/mine` |
| `test/storage.test.ts` | 8 | storage per plan on every upload; files kept over the limit after a downgrade |
| `test/mcp-quota.test.ts` | 17 | AI apps' daily changes: reads free, failures not counted, retries with the same key counted once, a bulk call counts as 1, unlimited plans, flagging |
| `test/credits.test.ts` | 39 | holding, charging and refunding credits; idempotent retries; 8 requests at once; India-midnight days; Pro Max rollover and its cap; the stale-charge sweep |
| `test/trial.test.ts` | 18 | one trial per account; trials for existing accounts; reminders at 3 days and 1 day; refused emails; no reminder when another plan follows |
| `test/admin.test.ts` | 15 | admin access, form tokens, publishing a plan version, giving and ending plans, flagged accounts |
| `test/features.test.ts` | 5 | locks on new learning paths and Memories, and what keeps working |

Existing server tests were changed to match. AI tests now give plans and credit prices. Path tests
give Plus, and handwriting tests check Memories by plan.

App test files added or extended by this work:

| File | Tests | Covers |
|---|---|---|
| `__tests__/screens/feature-locks.test.tsx` | 10 | the new-path screen, the Memories switch and the Memories screen, locked and unlocked |
| `components/account/__tests__/feature-keeper.test.tsx` | 4 | which features apply: the plan, a guest's (Free), and unknown (nothing locked) |
| `__tests__/screens/plans.test.tsx` | 3 | the Plans screen: every plan, its price and what it gives, the free trial marked; guests; a failed load |
| `data/__tests__/note-tabs.test.ts` | 7 | saving keeps a new quiz out of Memories when locked |
| `services/__tests__/ai-api.test.ts` | 8 | an Idempotency-Key with each request, the same key when the answer never came; offering the lighter version when credits are short |
| `components/ai/__tests__/ai-usage.test.tsx` | 3 | AI credits left, used and carried over; a link to the plans when none are left |
| `lib/__tests__/plans.test.ts`, `lib/__tests__/features.test.ts` | 5, 2 | rupees, storage sizes, end dates and plan lines; features on or off by plan, and the cheapest plan with one |

## What the tests can't show

- **Real Postgres under load.** Tests use PGlite in memory, which has a single connection. The
  "8 requests at once" test therefore can't exercise the row lock that production depends on to stop two
  requests both taking the last credits. `npm run credits:race` (added after this run) makes that check on a
  real database, with no AI requests: run it on staging (checklist, section 0).
- **The migrations on production data.** `0012` to `0017` ran on empty test databases only. That
  includes the trial for every existing account, which runs on the first start. The backup in the
  checklist (B2) is the safety net.
- **Real AI.** Answer quality, real cost per action, and whether the placeholder prices fit. Prices wait
  for `npm run ai:caps` (checklist B1); the live smoke test is in checklist section 4.
- **Real email** through Resend: delivery, limits, and how the trial reminders look in mail apps.
- **Real phones**, older app builds, and Google, Microsoft and Facebook sign-in. These are covered by
  the manual checklist in `mobile/TESTING.md`.
- **Billing**: none exists ([billing-design.md](billing-design.md)).
