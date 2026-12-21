# 10 Architecture gap analysis

Status: each row carries its evidence mark. **Verified (code)** and **Verified (live)** were checked during this
assessment, on 2026-12-21. **Project notes** come from the owner's own documents (`backend/docs/pilot-checklist.md`,
`backend/docs/legal/`) or earlier notes, and were not re-checked against dashboards.

## Summary

- **StudyMe's architecture is ready for a Google Play launch.** The remaining launch gaps are owner decisions,
  dashboard settings, legal text and a few small code items, not structural changes.
- The biggest launch risks:
  1. **AI capacity.** Every student shares one free-model quota at OpenRouter (Project notes).
  2. **The package id.** It is permanent once published.
  3. **Legal text and Play's forms.**
  4. **Sign-in rate limits** that may be shared by everyone.
- **The ecosystem needs new pieces, all additive:**
  - product scopes;
  - an outbound OAuth client;
  - `/integration/v1`;
  - feeds with an inbox;
  - link tables;
  - a provider framework in the MCP gateway.
  Nothing existing must be rewritten.
- **The technical debt is moderate and known:**
  - sync trusts device clocks;
  - limits live in memory;
  - migrations take no lock;
  - two places know the app's row shapes.
  Some documents have drifted from the code.

## A. Before Google Play

| # | Gap | Evidence | Who | Fix | Mark |
| --- | --- | --- | --- | --- | --- |
| A1 | **AI capacity: one free-model quota for every student.** The production model is a free OpenRouter model. Its quota is per OpenRouter account: 50 requests a day, or 1,000 once the account has bought US$10 of credits, and 20 a minute. On the trial's 10 requests a day, five students can use up everyone's AI for the day. The code has no fallback for text requests (only `AI_VISION_FALLBACK_MODEL`, for handwriting pages). | Pilot checklist B1 (read 2026-12-11); `backend/src/ai/model.ts`, `backend/src/env.ts` | Owner; a fallback needs code (approval) | Buy past the US$10 threshold at least, or move to a paid model with a budget; choose a fallback model | Project notes (quota); Verified (code) (no text fallback) |
| A2 | **Package id** `com.revisionflashcards.app` | `mobile/app.json` | Owner decides | Choose the permanent id before the first Play upload; a new id after publishing means a new app listing | Verified (code) |
| A3 | **AdMob ids are samples.** The app id in `app.json` is Google's sample id. Ad unit ids are read at build time (`EXPO_PUBLIC_ADMOB_*`) and fall back to Google's test ads; the production profile in `eas.json` doesn't set them. | `mobile/app.json`, `mobile/src/lib/ad-sdk.ts`, `mobile/eas.json` | Owner (AdMob account), then a native build | Real ids in `app.json`; unit ids in EAS environment variables (whether any are set in EAS: Not verified) | Verified (code) |
| A4 | **Privacy policy and terms** are placeholders; their links at sign-up and in settings aren't built | `backend/docs/legal/`, `PLACEHOLDER (Gate 4, legal)` in `mobile/src/app/account.tsx`, `settings-links.tsx` | Owner and lawyer, then a small app change | Write, publish at a public address, link | Verified (code) |
| A5 | **No public deletion request page** for Play | Deletion needs a session in the app; the web app is behind an access code | Code (approval) | SEC-4 | Verified (code) |
| A6 | **Play's Data safety form** must match the data inventory: ads and advertising ID, AI processors, microphone (`RECORD_AUDIO`), error reports | `backend/docs/legal/data-inventory.md`; `mobile/app.json` permissions | Owner | Fill in from the inventory, after fixing its stale "no ads" line (D4) | Verified (code) |
| A7 | **Sign-in rate limits may be shared by everyone** | S-1 in [07](07_SECURITY_AND_PRIVACY_ARCHITECTURE.md); pilot checklist section 6 | Owner checks the log; code if needed (approval) | SEC-1 | Code verified; production Not verified |
| A8 | **Railway: Wait for CI off; health check and draining unconfirmed** | Project notes; README "Deploys" | Owner | DEP-1, DEP-2 | Project notes |
| A9 | **Backups and uptime alert** | No record of a restore; no monitor | Owner | DEP-4 | Not verified |
| A10 | **No production update script** | `mobile/package.json` has `update:preview` only | Code (approval) | DEP-3 | Verified (code) |
| A11 | **Target audience and children** | Not decided; users added to a plan may be children | Owner and lawyer | 07, "Law"; open question there | Not verified |
| A12 | **Billing is off; no Play Console account yet** | Pilot checklist; `BILLING_PLAY` | Owner | Launch with Free and plans given by hand, or wait for billing; the server's side is built | Project notes |
| A13 | **Network route** | The owner's requests reached Cloudflare in Madrid with 300 ms round trips and packet loss (Project notes, December 2026). Whether students' networks see the same isn't known. | Owner | Check `https://api.studymeai.com/cdn-cgi/trace` from a few students' networks; if they route far away, look at Cloudflare's plan and settings | Project notes |

## B. Before the ecosystem

None of these is needed for the launch. Each appears in the phase that needs it ([11](11_IMPLEMENTATION_ROADMAP.md)).

| # | Gap | Today | Needed | Design |
| --- | --- | --- | --- | --- |
| B1 | Product scopes | Only `openid profile email offline_access` | `studyme.schedule.read` and the rest | ID-4 |
| B2 | Per-AI-app permissions | One consent gives everything | Capabilities per AI app, off by default for other products | MCP-4 |
| B3 | Outbound OAuth client | StudyMe only issues tokens | StudyMe asks FocusMe for grants, and stores and refreshes them | ID-3 |
| B4 | Integration API | None; `/api/*` is the app's own | `/integration/v1` with DTOs, OpenAPI, RFC 9457 errors | API-2, API-6 |
| B5 | Feeds and inbox | None | Append-only feeds with cursors; inbox with retries and parking | EV-1, EV-4 |
| B6 | Link records | None | `product_links`, `linked_records` (migrations, with approval then) | [03](03_DATABASE_ARCHITECTURE.md) |
| B7 | Connected products screen | Connect AI screen only | Link, see scopes, disconnect | [02](02_IDENTITY_AND_AUTH_ARCHITECTURE.md) |
| B8 | MCP providers | One server, StudyMe tools only | Provider framework, capability checks | MCP-3 |
| B9 | Tool contract check | None | A snapshot test of the tool list | MCP-2 |
| B10 | Shared packages | None | Extracted on second use | PB-3 |
| B11 | Server time in sync | Device clock decides | Limit future times | EV-5 |
| B12 | Data export | None | A full export per product | SEC-6 |
| B13 | Deletion across products | Single product | Revoke links; the other side cleans up | [02](02_IDENTITY_AND_AUTH_ARCHITECTURE.md), [06](06_EVENT_AND_SYNC_ARCHITECTURE.md) |

## C. Technical debt

| # | Debt | Evidence | Impact | Fix | When |
| --- | --- | --- | --- | --- | --- |
| C1 | Sync trusts device clocks | `writeChanges` | Silent wrong winners | EV-5 | Phase 1, with approval |
| C2 | Whole-row last writer wins | `SET data = excluded.data` | Lost field edits, more likely with AI edits | Field-level times if users report it | Later |
| C3 | Polling every 20 s | `SYNC_EVERY_MS` | Load grows with open apps | Longer interval when idle; nudges later | When measured |
| C4 | Tombstones kept for good | No purge | Growing table, slower first syncs | EV-7 | When measured |
| C5 | Row contents not checked | `z.record(z.string(), z.unknown())` | Server features can break on a malformed row | EV-6 | Phase 2 |
| C6 | **Two places know the app's row shapes**: the app's schema and the server's MCP store | `mobile/src/data/db.ts`, `backend/src/mcp/store.ts` (its header says so) | An app schema change without the matching server change makes AI apps write rows the app reads wrongly. `path-parity` runs the app's and the server's learning-path *rules* on the same inputs; no test compares the server's rows with the app's table columns (searched `backend/test`). | A test that builds the app's SQLite schema and inserts the rows each MCP tool writes | Phase 2, or with the next schema change |
| C7 | Limits in memory | `createThrottle`; Better Auth memory storage | Wrong with two instances; reset on restart | API-7 | Before a second instance |
| C8 | No migration lock | Drizzle `migrate()` | Overlapping starts could run a migration twice | DEP-5 | Before a second instance |
| C9 | Sweeps in every process | `setInterval` in `server.ts` | Duplicate work and emails with two instances | DEP-5 | Before a second instance |
| C10 | TypeScript run through `tsx` in production, with dev dependencies in the image | `Dockerfile`, `npm start` | Bigger image, slower start; works | Compile at build time | Later, low priority |
| C11 | No device end-to-end tests | No Detox, Maestro or Appium configuration found | Native regressions are caught by hand only | A few Maestro flows for sign-in, sync and study | Before FocusMe's native work |
| C12 | Mixed error shapes on `/api/*` | 55 `{ error }` responses, 13 with a `code` | The app matches some errors by text | Keep for `/api/*`; RFC 9457 for new APIs | With API-6 |
| C13 | No app version on requests | Fetch helpers send none | The server can't tell old builds apart | API-5 | Phase 1, with approval |
| C14 | Open client registration never cleaned up | No sweep | Growing table | ID-5 | Soon after launch |

## D. Documentation drift

The code was taken as the truth. These documents say otherwise:

| # | Document | Says | The code shows |
| --- | --- | --- | --- |
| D1 | `backend/README.md` | 41 MCP tools, 12 of them reads | 43 tools, 13 reads (`MCP_TOOL_NAMES`, `READ_TOOLS`; live `/health` lists 43) |
| D2 | `backend/README.md` | The app's link scheme is `flashcards://` | `studyme` (`mobile/app.json`, `auth-client.ts`) |
| D3 | `backend/README.md` | Deleting a user leaves their files in R2 | `deleteAccount` removes stored files first (`backend/src/account/deletion.ts`) |
| D4 | `backend/docs/legal/data-inventory.md`, last section | No ads SDK; the app shows no ads | `react-native-google-mobile-ads` with break and rewarded ads; the same file's table lists AdMob |
| D5 | `backend/docs/pilot-checklist.md`, section 6 | Ads: a flag only, the app shows none | As D4. The checklist is dated, so this may simply be older than the ads. |
| D6 | Root `README.md` | Describes the app before AI features, plans, learning paths and the calendar | All of those exist |
| D7 | The brief for this assessment | FastAPI, Supabase Auth and Storage, RAG | Hono on Node, Better Auth, R2, no RAG ([00](00_MASTER_ARCHITECTURE.md)) |

Fixing D1 to D6 changes no code. They are listed in Phase 1 for approval.

## E. What could not be verified

| Area | Why | How to check |
| --- | --- | --- |
| Railway settings, region, logs | No dashboard access | Railway dashboard; search the log for Better Auth's IP warning |
| Supabase plan, backups, live grants, connection limits | No dashboard access | Supabase dashboard; `npm run launch:check` |
| Cloudflare rules, Workers secrets, routing for students | No dashboard access | Cloudflare dashboard; `/cdn-cgi/trace` from students' networks |
| EAS environment variables, which updates are live per channel | No dashboard access | `eas env:list`, `eas update:list` |
| Play Console, AdMob, OpenRouter, Resend settings | No accounts seen | Their dashboards |
| Tests passing on `main` | Not run in this assessment, by design | GitHub Actions for commit `79c5204` |
| App behaviour on phones | No device used | A preview build |
| Whether an added user can reach the AI consent page | No test exists | A test, before product links ship (ID-7) |
| How long Better Auth keeps expired tokens and sessions | Library internals not read in full | Better Auth's documentation, or a scratch database |
| Whether the staging rehearsal happened | Not recorded | The owner |
