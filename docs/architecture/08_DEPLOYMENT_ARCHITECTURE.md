# 08 Deployment architecture

Status: what the repository shows is **Verified (code)**: `backend/Dockerfile`, `mobile/eas.json`,
`.github/workflows/tests.yml`, `backend/README.md` "Deploys", `backend/docs/pilot-checklist.md`. Dashboard settings
(Railway, Supabase, Cloudflare, EAS, Play Console, AdMob) were not accessible. They are marked **Project notes**
where the owner's notes record them, and **Not verified** otherwise.

## Summary

- **Production today:**
  - One Railway service runs the StudyMe server from `main`, behind Cloudflare.
  - Postgres is on Supabase, in Singapore; files are in Cloudflare R2.
  - The web app runs on Cloudflare Workers, behind an access code.
  - Phone apps are built with EAS, and take over-the-air JavaScript updates on their channel.
- The deploy design is careful:
  - Migrations run before the health check answers, so a server that can't start never gets traffic.
  - The old server drains requests in progress before it stops.
  - Rolling back to the previous commit works, because migrations only add.
- **Gaps to close before Google Play** are owner settings, not code:
  - "Wait for CI" was off (2026-12-16), so a commit that fails its tests still deploys.
  - The health-check path and draining time aren't confirmed.
  - Backups aren't confirmed, and there is no uptime alert.
  - Production over-the-air updates have no script of their own.
- **Scale-out stays out of scope** until a measurement asks for it. Its prerequisites are known: shared rate-limit
  counters, a migration lock, and sweeps that run once.
- Future products deploy the same way, **each with its own service, database and secrets**.

## Production today

```mermaid
flowchart TB
  subgraph GH["GitHub"]
    MAIN["main branch"]
    CI["Actions: backend and mobile tests<br/>on every push"]
  end
  subgraph RWY["Railway"]
    SVC["StudyMe server<br/>(Docker: node 22, tsx)<br/>one instance"]
  end
  subgraph CFL["Cloudflare"]
    PROXY["Proxy for api.studymeai.com"]
    WK["Workers: web app<br/>+ access-code worker"]
    R2[("R2: files")]
  end
  subgraph SB["Supabase (Singapore)"]
    PG[("Postgres")]
  end
  subgraph EXPO["Expo (EAS)"]
    BLD["Builds: development,<br/>preview (APK), production"]
    UPD["Updates: channels<br/>development, preview, production"]
  end
  PHONE["Android phones"]
  BROWSER["Browsers"]
  MAIN --> CI
  MAIN -->|"deploys on push"| SVC
  MAIN -->|"rebuilds on push"| WK
  PROXY --> SVC
  SVC --> PG
  SVC --> R2
  BLD --> PHONE
  UPD --> PHONE
  PHONE --> PROXY
  BROWSER --> WK
  WK --> PROXY
```

| Part | How it runs | Evidence |
| --- | --- | --- |
| Server image | `node:22-slim`; `npm ci --include=dev`; `CMD npm start`, which runs TypeScript through `tsx` | `backend/Dockerfile`, `backend/package.json` |
| Commit shown in `/health` | `GIT_COMMIT` from `RAILWAY_GIT_COMMIT_SHA` | Dockerfile; live `/health` showed `79c5204` on 2026-12-21 |
| Start-up | Reads settings and warns about risky ones, connects to the database, runs new migrations, then answers `/health` | `backend/src/server.ts`, `backend/README.md` "Deploys" |
| Shutdown | On SIGTERM: refuses new connections, lets requests finish within the draining time, stops imports for the next server to pick up, closes the database | `backend/src/shutdown.ts`, README "Deploys" |
| Background work | Hourly sweeps and a one-minute import recovery, in the same process | `backend/src/server.ts` |
| Database | Supabase Postgres in Singapore, through Supabase's connection pooler | Data inventory (confirmed 2026-12-13); Project notes |
| Front door | Cloudflare proxies `api.studymeai.com` | Verified (live): `Server: cloudflare`, `CF-RAY` |
| Web app | Cloudflare Workers, rebuilt from `main` on every push; an access-code worker in front | `mobile/wrangler.jsonc`, `mobile/worker/index.js`; pilot checklist, section 2 |
| Phone builds | EAS profiles: `development` (dev client), `preview` (internal APK), `production` (`autoIncrement`). **Both preview and production builds use `https://api.studymeai.com`.** | `mobile/eas.json` |
| Over-the-air updates | `runtimeVersion` follows the app version, so an update reaches only builds of the same version. `scripts/publish-update.mjs` publishes to any channel; `package.json` has only `update:preview`. | `mobile/app.json`, `mobile/package.json`, `mobile/scripts/publish-update.mjs` |
| CI | Both test suites on every push, Node 22; newer runs cancel older ones, except on `main` | `.github/workflows/tests.yml` |

## Environments

| Environment | Server | Database | Apps | Status |
| --- | --- | --- | --- | --- |
| Local | `npm run dev` on the owner's computer | Local Postgres or PGlite; the dev server refuses a remote database | Expo dev client, pointed at the computer's LAN address | Verified (code); Project notes |
| Staging | Planned as a rehearsal: a Railway service with a copy of the data, deleted afterwards | A copy | A dev build pointed at it | Planned in pilot checklist section 0; **whether it exists isn't recorded** |
| Production | Railway, from `main` | Supabase | Preview and production builds | Verified (code) |

Testers' preview builds write to production. That is fine for a small group, but it means "preview" tests the app,
not the server.

## Release flows

### Server

```mermaid
sequenceDiagram
  autonumber
  participant DEV as Owner
  participant GH as GitHub main
  participant CI as GitHub Actions
  participant RW as Railway
  participant NEW as New server
  participant OLD as Old server
  DEV->>GH: push or merge
  GH->>CI: run tests
  GH->>RW: deploy (does not wait for CI: setting off on 2026-12-16)
  RW->>NEW: build image, start
  NEW->>NEW: connect, run new migrations
  RW->>NEW: GET /health (if Healthcheck Path is set)
  NEW-->>RW: 200
  RW->>OLD: SIGTERM, traffic to the new server
  OLD->>OLD: finish requests in the draining time, then exit
```

- **Rollback:** redeploy the previous commit. It works because migrations only add tables and columns, and the
  older server ignores them (pilot checklist, section 7, checked with `test/upgrade.test.ts`). Removing a
  migration's tables is a separate, manual step with its own SQL.
- **Rule to keep:** expand, then migrate, then contract. A release never removes or renames something that the
  previous server, or an app build still in use, reads.

### App

| Change | Path | Reaches |
| --- | --- | --- |
| JavaScript only | `node scripts/publish-update.mjs <channel>` (EAS Update) | Builds of the same app version on that channel, at their next start |
| Native (a new module, permission, icon or SDK) | EAS build with the `production` profile, uploaded to Play Console, review, staged rollout | Users who update from Play |
| Server only | Deploy to Railway | Every build at once, which is why the server must keep old builds working |

## Settings outside the repository

| Setting | Where | Should be | Status |
| --- | --- | --- | --- |
| Wait for CI | Railway service | On | **Off** on 2026-12-16 (Project notes) |
| Healthcheck Path | Railway service settings | `/health` | Not verified |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | Railway variables | `200` (README) | Not verified; the server warns at start when it is unset |
| Custom start command | Railway | Empty (the Dockerfile's command) | Empty on 2026-12-13 (Project notes) |
| Service region | Railway | Near the database (Singapore) | Not verified |
| Public Railway domain | Railway | Off, if SEC-1 relies on Cloudflare's header | Not verified |
| Proxy for `api.studymeai.com` | Cloudflare DNS | Proxied | Verified (live) |
| `ACCESS_CODE` | Cloudflare Worker secret | Set | Project notes |
| Backups, point-in-time recovery | Supabase | At least daily backups, restore tested | Not verified. What exists depends on the Supabase plan and add-ons. |
| Production channel | EAS | Production builds on `production` | Verified (code) |
| AdMob app id | `mobile/app.json` | The real app's id | **Google's sample ids** today (Verified (code)) |
| Play Console account | Google | Exists | None yet on 2026-12-14 (Project notes) |

## Observability

| Today | Where |
| --- | --- |
| Logs | Railway's log: server output, Better Auth warnings, `App crash` and `App error` lines from the apps |
| Health | `/health`: commit, start time, MCP tools. Railway calls it during deploys only. |
| Database time | `Server-Timing` on the admin pages |
| Business checks | Admin pages; `npm run launch:check`, `npm run ai:costs` |
| Alerts | Emails when AI spend reaches the budget's thresholds (pilot checklist) |

What's missing: nothing tells the owner the server is down, outside a deploy. **A free external uptime check** on
`/health` every few minutes, with an email or phone alert, closes that gap without code (DEP-4). Error tracking
(Sentry or similar) can come later; it would be a new data processor, listed in the data inventory first.

## Backup and recovery

| Item | Today | Proposed |
| --- | --- | --- |
| Database | Supabase backups, plan unknown | Confirm the plan's backups. Restore once into a scratch project and run `npm run launch:check` against it. Write down how long it took. |
| Files (R2) | No versioning seen | Acceptable: files are re-uploadable from devices that still hold them, and deletion is meant to be final |
| Secrets | In Railway, Cloudflare and EAS | Keep a private list of which secrets exist and where (names only, as in `.env.example`), so they can be recreated |
| Targets | None written | Suggested for launch: lose at most a day of data (RPO 24 h); back within a working day (RTO). Tighten when revenue justifies point-in-time recovery. |

## Before a second server instance

**Not needed now** (ADR-013). One instance serves the launch; scale up the instance first. Before ever running two:

| # | Prerequisite | Why | Where |
| --- | --- | --- | --- |
| 1 | Shared rate-limit counters | In-memory limits would count per instance | `createThrottle`, Better Auth `storage` (API-7) |
| 2 | A lock around migrations | Drizzle's `migrate()` takes no lock (`drizzle-orm/pg-core/dialect.js`); two instances starting together could both run a migration | `backend/src/db/client.ts`: `pg_advisory_lock` around `migrate` |
| 3 | Sweeps that run once | Each instance would run every hourly sweep; emails could go twice | `server.ts`: a `pg_try_advisory_lock` per sweep |
| 4 | Database connections | Each instance has its own pool, within Supabase's limits | `backend/src/db/client.ts`; the Supabase plan |
| — | Already safe | Sync's per-user lock, the import queue (`SKIP LOCKED`), stateless MCP, sessions in Postgres | — |

## Future products

| Rule | Why |
| --- | --- |
| Each product has its own server service, database (a Supabase project of its own: DB-2), domain, secrets and JWT signing keys | A leak or outage in one doesn't reach the others |
| Same tools as StudyMe: Railway, Supabase, Cloudflare, EAS, GitHub Actions | One person can run three products with one set of skills |
| **One repository** with a folder per product and shared packages extracted on second use (PB-3) | One CI, shared code without publishing packages, one place to search. Each Railway service uses watch paths, so a FocusMe change doesn't redeploy StudyMe. |
| Each app is its own EAS project and Play listing | Separate store identities, reviews and policies |
| A product's deploy must never require another product's deploy | Independence: API versions (`/integration/v1`) carry compatibility |

## Recommendations

### DEP-1: Turn on Wait for CI

| | |
| --- | --- |
| Why | A commit whose tests fail still reaches production today. |
| Problem solved | A red build never deploys. |
| When | Before launch (an owner setting). |
| Complexity | None. Deploys wait a few minutes longer. |
| Impact on StudyMe | None in code. |
| Alternatives | Deploy only from tags. More ceremony than one person needs. |

### DEP-2: Confirm the health check and draining time

| | |
| --- | --- |
| Why | Without the health check, Railway sends traffic as soon as the container starts. Without draining, a deploy cuts off requests in progress, AI answers included (README "Deploys"). |
| Problem solved | Deploys without dropped requests or traffic to a server that isn't ready. |
| When | Before launch (owner settings). |
| Complexity | None. |
| Impact on StudyMe | None in code. |
| Alternatives | None. |

### DEP-3: A production update script

| | |
| --- | --- |
| Why | `npm run update:preview` exists; production updates need the command typed by hand, with the risk of the wrong channel. |
| Problem solved | One obvious command per channel. |
| When | Phase 1, if you approve it: one line in `mobile/package.json`. |
| Complexity | Very low. |
| Impact on StudyMe | `mobile/package.json` (and the README line that lists the scripts). |
| Alternatives | Keep typing the command. |

### DEP-4: An uptime check and a backup drill

| | |
| --- | --- |
| Why | Nobody learns of an outage, and an untested backup is a hope. |
| Problem solved | Outages are noticed within minutes; recovery time is known. |
| When | Before launch. |
| Complexity | Low: a free monitoring service, one restore into a scratch project. |
| Impact on StudyMe | None in code. |
| Alternatives | Railway's own alerts, if the plan has them (not verified). |

### DEP-5: Migration lock and run-once sweeps, before a second instance

| | |
| --- | --- |
| Why | Prerequisites 2 and 3 above. |
| Problem solved | Safe scale-out and safe overlapping deploys. |
| When | Before any second instance (ADR-013). Not needed with one. |
| Complexity | Low: advisory locks around `migrate` and around each sweep. |
| Impact on StudyMe | `backend/src/db/client.ts`, `backend/src/server.ts`, tests. |
| Alternatives | A separate scheduler service. More infrastructure. |

### DEP-6: Staging on demand for risky releases

| | |
| --- | --- |
| Why | Preview builds write to production, and some changes (billing, migrations on big tables) deserve a rehearsal. |
| Problem solved | Risky releases are tried on a copy first, as the pilot checklist planned. |
| When | Before switching on billing, and before the first ecosystem migration. |
| Complexity | Low to medium: a Railway service and a Supabase project, made from the checklist's steps, then deleted. A copy holds real students' data, so it gets the same care and is deleted soon after. |
| Impact on StudyMe | None in code. |
| Alternatives | A permanent staging environment. Costs money and needs keeping in step. |

### DEP-7: Future products in this repository, deployed separately

| | |
| --- | --- |
| Why | One maintainer, shared tooling, code shared on second use. |
| Problem solved | Independence at runtime without separate tooling per product. |
| When | Phase 2a (FocusMe's first folder). |
| Complexity | Low: watch paths per Railway service, one CI workflow with path filters. |
| Impact on StudyMe | CI path filters so StudyMe's tests run only when StudyMe or shared code changes. |
| Alternatives | A repository per product. Cleaner separation, but shared code then needs publishing. |

## Open questions for you

1. Can you turn on Wait for CI, and confirm the health check and draining time?
2. Which Supabase plan is production on, and has a restore ever been tried?
3. A repository per product, or one repository (recommended)?
