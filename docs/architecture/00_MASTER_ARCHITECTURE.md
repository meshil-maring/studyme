# StudyMe Ecosystem: master architecture

| | |
| --- | --- |
| Status | **Proposed.** Assessment and design only. No code, schema, migration or setting was changed. |
| Assessed | 2026-12-21, repository commit `79c5204` (`main`, which is also what production runs) |
| Covers | StudyMe as built today, FocusMe and TaskMe as future products, and the StudyMe Ecosystem MCP |
| Package | Documents 00 to 12 in this folder |

## How to read this package

Statements that matter carry a mark:

| Mark | Meaning |
| --- | --- |
| **Verified (code)** | Read in the repository at `79c5204`. |
| **Verified (live)** | Seen on the public endpoints of `https://api.studymeai.com` on 2026-12-21: `/health`, `/api/config` and the two OAuth metadata documents. |
| **Project notes** | From notes kept during earlier work on this project. Can't be proven from the repository, for example a Railway or Supabase dashboard setting. |
| **Not verified** | Could not be checked. Treat it as unknown. |
| **Proposed** | A recommendation. Nothing marked Proposed exists yet. |

Every recommendation has a card with the same six lines: why it is needed, the problem it solves, when, complexity,
impact on StudyMe's code, and the alternatives considered. All decisions are collected as ADRs in
[12_ARCHITECTURE_DECISIONS.md](12_ARCHITECTURE_DECISIONS.md).

## Summary

1. **StudyMe is a TypeScript system.** The brief lists Python, FastAPI and Uvicorn for the backend, plus an existing
   RAG and embedding architecture. Neither exists. The server is Node 22 + TypeScript (Hono, Better Auth, Drizzle,
   Postgres), and the study assistant finds notes by keyword on the device. Details are in the table below. Nothing in
   this package recommends adding Python.
2. **StudyMe's architecture is sound for launch.** It is a modular monolith: one Node server with clear modules, an
   offline-first app (SQLite on the device, a cursor-based sync), and Postgres on Supabase. It already contains the
   hardest pieces an ecosystem needs:
   - an OAuth 2.1 authorization server with consent, revocation and dynamic client registration;
   - an MCP server with an audit log, per-plan daily quotas, idempotency keys and per-minute limits;
   - account deletion that removes data and files.
3. **The ecosystem asks almost nothing of StudyMe before launch.** The mechanism for linking accounts (OAuth grants with
   consent and revocation) already exists in StudyMe's sign-in system. Product scopes, the link flow, integration
   APIs, change feeds and the MCP extension mechanism belong to Phases 2 to 4.
4. **Recommended decisions** (each one is an ADR in document 12):
   - Each product is its own app with its own backend service, its own accounts and its own data. They share code,
     never a running server or tables.
   - No central identity provider now. Accounts link through explicit, scoped, revocable OAuth grants between
     products. Nothing is merged automatically.
   - A separate database per product. A separate Supabase project is the default; a schema with its own role in
     StudyMe's project is the cheaper fallback. No cross-product joins or foreign keys, ever.
   - StudyMe's `/api/*` routes stay exactly as they are. Other products get a separate, versioned `/integration/v1`
     surface. `/mcp` stays.
   - The StudyMe Ecosystem MCP grows out of today's `/mcp`. Existing tool names never change. Other products plug in as
     tool providers that call those products' APIs, never their databases.
   - A product only writes its own data. Facts move between products by pulling: snapshots, then cursor feeds, then a
     transactional outbox when that is needed. No Kafka, no queue service.
   - FocusMe keeps raw app-usage history on the phone. Only summaries the user agrees to share ever leave it.
5. **Before Google Play, the gaps are mostly decisions and settings, not architecture.** The full list, with evidence,
   is in [10_ARCHITECTURE_GAP_ANALYSIS.md](10_ARCHITECTURE_GAP_ANALYSIS.md). The first items:
   - AI capacity: every student shares one free-model quota at OpenRouter (50 requests a day, or 1,000 once US$10 of
     credits are bought), and there is no fallback model for text. Five students on the trial can use up the day.
     **Project notes** (pilot checklist), with the missing fallback **Verified (code)**
   - Sign-in rate limits may be shared by every user, depending on the forwarded-IP header behind Cloudflare and
     Railway. The pilot checklist already lists it; the fix differs because Cloudflare is in front. **Verified (code)**;
     production **Not verified** ([07](07_SECURITY_AND_PRIVACY_ARCHITECTURE.md), S-1)
   - The Android package id `com.revisionflashcards.app` is permanent once published. Decide it. **Verified (code)**
   - The AdMob app ids in `mobile/app.json` are Google's sample ids, and the production build profile sets no ad unit
     ids, so ads would fall back to Google's test ads. **Verified (code)**; EAS environment variables **Not verified**
   - The privacy policy and terms are placeholders (`backend/docs/legal/*.PLACEHOLDER.md`). **Verified (code)**
   - Google Play asks for a web page where people can request account deletion. Deletion exists in the app, and its
     email link opens a page on the server, but no public page lets someone without the app ask for it. The web app
     sits behind an access code. **Verified (code)**; check the Play requirement in Play Console.
   - Over-the-air updates: `npm run update:preview` publishes to the `preview` channel only, and Play builds use the
     `production` channel. **Verified (code)**
   - Railway settings that live outside the repository: Wait for CI, Healthcheck Path and draining time. Wait for CI was
     off on 2026-12-16. **Project notes**

## What the brief assumed and what the code shows

| The brief said | What the code shows | What follows |
| --- | --- | --- |
| Backend: Python, FastAPI, Uvicorn | Node 22 + TypeScript run with `tsx`; Hono 4; Better Auth 1.7.28 with its OAuth provider, MCP, JWT and Expo plugins; Drizzle ORM; node-postgres; MCP TypeScript SDK 1.32. No Python file in the repository. **Verified (code)** | The design uses the TypeScript stack. Future products reuse it. |
| PostgreSQL, Supabase, Supabase CLI | Postgres hosted by Supabase, used as plain Postgres. The repository has no Supabase client library, no Supabase Auth, Storage or Realtime, and no Supabase CLI project. Migration `0003` closes Supabase's REST API on every table. Development and tests use PGlite (Postgres in-process). **Verified (code)** | The ecosystem doesn't depend on any Supabase-only feature. Any Postgres would do. |
| Existing RAG and embedding architecture | None. The study assistant picks at most 12 notes on the device by keyword match (`mobile/src/lib/assistant.ts`, `pickSources`) and sends their text with the question (`backend/src/ai/actions.ts`, up to 160,000 characters). No embeddings, no vector index. Handwriting import reads photos and PDFs with a vision model, which is document ingestion, not indexing. **Verified (code)** | There is no vector infrastructure to preserve. ADR-012 says not to add one yet. |
| Mobile: React Native + TypeScript | Expo SDK 58, React Native 0.88, React 19.3, Expo Router, expo-sqlite, TanStack Query, the Better Auth Expo client. There is also a web build, an installable PWA hosted on Cloudflare Workers. **Verified (code)** | Same stack for FocusMe's and TaskMe's apps, plus Kotlin modules for FocusMe. |
| Cloudflare R2 storage | R2, private bucket, 15-minute signed links. The app uploads and downloads directly; the server checks ownership and plan storage. **Verified (code)** | Reusable by every product, each with its own key prefix or bucket. |
| AI through OpenRouter and several providers | OpenRouter by default, or any OpenAI-compatible provider (`AI_PROVIDER`). Smart, fast and vision model tiers, per-action prices in AI credits, a monthly spending ceiling and an answer cache. **Verified (code)** | AI stays a StudyMe concern. Other products can have their own AI later. |
| Existing MCP with OAuth DCR | Confirmed. `/mcp` serves 43 tools, protected by OAuth 2.1 with PKCE and dynamic client registration through Better Auth. **Verified (live)** | The Ecosystem MCP builds on it. |
| Docker | One `backend/Dockerfile`, built and run by Railway. No compose file. **Verified (code)** | Same for future product services. |
| REST APIs | JSON over HTTP under `/api/*`, with no version in the paths. **Verified (code)** | The versioning plan is in document 04. |

## The system today

**Verified (code)**, except where the diagram says otherwise.

```mermaid
flowchart LR
  subgraph Devices
    APP["StudyMe app<br/>Android, iOS (Expo)<br/>SQLite on the device"]
    WEB["StudyMe web app (PWA)<br/>studymeai.com<br/>Cloudflare Workers"]
  end
  AI["AI apps<br/>ChatGPT, Claude"]
  CF["Cloudflare<br/>DNS and proxy"]
  subgraph Railway
    SRV["StudyMe server<br/>Node 22, Hono<br/>api.studymeai.com"]
  end
  DB[("Postgres on Supabase")]
  R2[("Cloudflare R2<br/>files")]
  OR["OpenRouter<br/>AI models"]
  RS["Resend<br/>email"]
  GG["Google sign-in"]
  ADS["AdMob"]
  EAS["Expo EAS<br/>builds and updates"]

  APP -->|"HTTPS /api/*, sync"| CF
  WEB -->|"HTTPS /api/*, cookie"| CF
  AI -->|"HTTPS /mcp, OAuth bearer"| CF
  CF --> SRV
  SRV --> DB
  SRV -->|"signs links"| R2
  APP -->|"files, with signed links"| R2
  SRV --> OR
  SRV --> RS
  SRV --> GG
  APP --> ADS
  EAS -.->|"updates"| APP
```

Inside the server (detail in [01_PRODUCT_BOUNDARIES.md](01_PRODUCT_BOUNDARIES.md)):

- `backend/src/app.ts` composes about 15 modules: account, admin, ads, ai, app-errors, auth, billing, files,
  handwriting, mcp, members, offers, paths, plans, share and sync. Their dependencies are passed in, so tests run the
  whole server against an in-memory Postgres.
- Background work runs in the same process. Hourly sweeps clean up and send emails, and a database-backed job queue
  for handwriting imports claims work with `FOR UPDATE SKIP LOCKED` and heartbeats.
- Student content (notes, decks, cards, quizzes, learning paths, reminders and more) lives in one table,
  `synced_rows`: one JSON document per app record, kept in step with each device's SQLite database.

## The ecosystem later

**Proposed.**

```mermaid
flowchart TB
  subgraph SM["StudyMe (exists)"]
    SA["StudyMe app"] --> SS["StudyMe server<br/>/api, /integration/v1, /mcp"]
    SS --> SD[("StudyMe database<br/>accounts and data")]
  end
  subgraph FM["FocusMe (Phase 2)"]
    FA["FocusMe app<br/>works offline, account optional"] --> FS["FocusMe server<br/>/api, /integration/v1"]
    FS --> FD[("FocusMe database")]
  end
  subgraph TM["TaskMe (Phase 3)"]
    TA["TaskMe app<br/>works offline, account optional"] --> TS["TaskMe server<br/>/api, /integration/v1"]
    TS --> TD[("TaskMe database")]
  end
  AI["AI apps"] -->|"OAuth, /mcp"| SS
  FS -.->|"only for linked accounts:<br/>OAuth grant, pull"| SS
  SS -.->|"only for linked accounts"| FS
  TS -.->|"only for linked accounts"| SS
  TS -.->|"only for linked accounts"| FS
```

The dotted lines exist only for a user who linked those two accounts, and only for what they allowed. Without them,
each product is complete on its own.

## Ecosystem principles

1. **Each product works alone.** Installing one never requires another, and an outage of one never stops another.
2. **Each product owns its accounts, data and rules.** No product reads or writes another product's tables.
3. **Linking is optional, explicit, scoped and revocable from either side.** Nothing is merged automatically.
4. **A product only writes its own data.** It reads another product's data through that product's API, with a grant
   the user gave. Cross-product commands, such as an AI creating a task, go through the owning product's API under a
   write scope the user granted.
5. **MCP is an interface over product services.** It holds no business rules and never touches a database that isn't
   its product's own.
6. **Offline first.** Each app keeps working without a network. Servers back up, sync and connect.
7. **Privacy by default.** The least data leaves the device. FocusMe's per-app usage history stays on the phone.
8. **Infrastructure only on evidence.** Postgres and HTTP, until a measured need says otherwise.
9. **Keep what works.** No rewrites, no renames of live routes or tools, additive changes only.

## Document map

| Document | What it answers |
| --- | --- |
| [01_PRODUCT_BOUNDARIES.md](01_PRODUCT_BOUNDARIES.md) | What each product owns, StudyMe's modules today, and how products relate |
| [02_IDENTITY_AND_AUTH_ARCHITECTURE.md](02_IDENTITY_AND_AUTH_ARCHITECTURE.md) | Accounts, sign-in, the OAuth server, linking flows, scopes, tokens and collisions |
| [03_DATABASE_ARCHITECTURE.md](03_DATABASE_ARCHITECTURE.md) | Today's schema, data ownership, schemas and roles per product, ER diagrams and retention |
| [04_API_ARCHITECTURE.md](04_API_ARCHITECTURE.md) | Today's API surfaces, versioning, the integration API, errors, rate limits and OpenAPI |
| [05_MCP_ARCHITECTURE.md](05_MCP_ARCHITECTURE.md) | Today's MCP pipeline, and how it becomes the Ecosystem MCP without breaking anything |
| [06_EVENT_AND_SYNC_ARCHITECTURE.md](06_EVENT_AND_SYNC_ARCHITECTURE.md) | Device sync, cross-product data flow, events, idempotency and offline-first design |
| [07_SECURITY_AND_PRIVACY_ARCHITECTURE.md](07_SECURITY_AND_PRIVACY_ARCHITECTURE.md) | Trust boundaries, existing controls, findings, consent, retention, FocusMe privacy and Play policy |
| [08_DEPLOYMENT_ARCHITECTURE.md](08_DEPLOYMENT_ARCHITECTURE.md) | Hosting, environments, releases, settings outside the repository, observability and scaling |
| [09_FUTURE_PRODUCT_INTEGRATION.md](09_FUTURE_PRODUCT_INTEGRATION.md) | FocusMe and TaskMe designs, the integration matrix and the checklist for joining the ecosystem |
| [10_ARCHITECTURE_GAP_ANALYSIS.md](10_ARCHITECTURE_GAP_ANALYSIS.md) | Every gap and risk, with evidence, severity and phase |
| [11_IMPLEMENTATION_ROADMAP.md](11_IMPLEMENTATION_ROADMAP.md) | Phases 1 to 4: scope, exit criteria, what not to do, and the decisions needed from you |
| [12_ARCHITECTURE_DECISIONS.md](12_ARCHITECTURE_DECISIONS.md) | ADR-001 to ADR-014 |

## Limits of this assessment

- **Tests were not run for this assessment.** GitHub Actions runs the server's tests (57 Vitest files) and the
  app's tests (182 Jest files) on every push (`.github/workflows/tests.yml`). The architecture findings come from
  reading the code, not from test results.
- **Dashboards were not seen.** Railway, Supabase, Cloudflare, Expo, Google Cloud, AdMob and Play Console settings are
  marked Project notes or Not verified.
- **Production data was not inspected.** Only public, read-only endpoints were called.
- **Google Play policy and privacy law come up as checks, not legal advice.** Confirm each against current Play policy
  pages and with a lawyer before relying on it.
