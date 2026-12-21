# 04 API architecture

Status: "Today" is **Verified (code)** (`backend/src/app.ts` and the routes it mounts, and the API table in
`backend/README.md`). Everything from "Target: three surfaces per product" onward is **Proposed**.

## Summary

- StudyMe's API is JSON over HTTP, served by one Hono app. Routes live under `/api/<area>`, with no version in the
  path. Besides the app API there are OAuth endpoints, `/mcp`, and server-rendered pages for sign-in, consent,
  account emails, shared notes, offers and admin.
- **Keep `/api/*` exactly as it is.** Installed app builds call those paths, and renaming them would break every
  phone that hasn't updated. Treat them as StudyMe's app API, version 1 by convention.
- **Add one new surface for other products: `/integration/v1`.** It is versioned, documented with OpenAPI, takes
  OAuth tokens with product scopes, and returns stable DTOs that never expose `synced_rows` JSON.
- Each product gets its own host and the same three surfaces: app API, integration API, MCP. No API gateway is
  needed. Cloudflare already sits in front.

## Today

### Surfaces, by how callers prove who they are

| Caller proves | Routes | Notes |
| --- | --- | --- |
| Nothing (public) | `GET /health`, `GET /api/config`, `GET /api/plans`, `POST /api/app-errors`, `GET /s/<token>` and its files, `GET /api/shared/<token>`, `GET /offer/<code>`, `/.well-known/*` | Share links use 144-bit tokens. Error reports are limited to 30 a minute from all apps together. |
| A session cookie (StudyMe's app and web app) | `/api/sync`, `/api/files/*`, `/api/ai/*`, `/api/handwriting/*`, `/api/plans/mine`, `/api/billing/play/purchases`, `/api/offers*`, `/api/ads/*`, `/api/connections*`, `/api/shares*`, `/api/account/*`, `/api/members*`, `/api/auth/*` (Better Auth) | `requireSession` puts the session on the request; every query uses that user's id. |
| An OAuth bearer token (AI apps) | `POST /mcp` | See [05](05_MCP_ARCHITECTURE.md). |
| Being an OAuth client | `/api/auth/oauth2/register`, `token`, `revoke`, `introspect`, `userinfo`, `/api/auth/jwks` | Open CORS (any origin, no cookies). |
| A signed machine callback | `POST /api/billing/play/notifications` (Google Pub/Sub, signed), the AdMob reward callback under `/api/ads` (Google's keys, `backend/src/ads/verify.ts`) | Billing is off (`BILLING_PLAY`). |
| A single-use link token | `/account/verify-email`, `/account/cancel-email-change`, `/account/delete-account`, `/account/reset-password`, `/upload/<token>` | Tokens are stored as SHA-256 hashes (`account_tokens`). |
| An admin session | `/admin/*` | A verified email in `ADMIN_EMAILS`, plus an HMAC form token tied to the session. |

```mermaid
flowchart LR
  subgraph Callers
    APP["StudyMe app and web app"]
    AI["AI apps"]
    ANY["Anyone with a link"]
    G["Google callbacks"]
    ADMIN["Admins"]
  end
  subgraph Server["api.studymeai.com"]
    API["/api/*<br/>session cookie"]
    OAUTH["/api/auth/oauth2/*<br/>/.well-known/*"]
    MCP["/mcp<br/>OAuth bearer"]
    PAGES["/s, /offer, /account,<br/>/oauth, /upload pages"]
    ADM["/admin"]
    HOOKS["Play and AdMob callbacks"]
  end
  APP --> API
  AI --> OAUTH
  AI --> MCP
  ANY --> PAGES
  G --> HOOKS
  ADMIN --> ADM
```

### Conventions in the code

| Topic | What the code does |
| --- | --- |
| Validation | zod schemas on request bodies, with length and count limits (for example sync, MCP tools, account routes). |
| Body size | Per route: sync 10 MB, error reports 16 KB, `/mcp` sized to fit one image as base64. |
| Errors | `{ error: "<message for the student>" }` with an HTTP status, plus a machine `code` in many places (`storage_full`, `feature_locked`, `ai_paused`, `out_of_credits`, `purchase_other_account`, …). Statuses in use: 400, 401, 403, 404, 409, 410, 413, 422, 429, 502 and 503. |
| Idempotency | `Idempotency-Key` header on AI requests (kept a day, `credit_ledger`). `idempotency_key` argument on MCP changes (`mcp_idempotency`). App-made ids make handwriting imports and uploads safe to retry. |
| CORS | The app's own origins, with cookies, for `/api/*`. Any origin, without cookies, for `/mcp`, `/.well-known/*` and the OAuth client endpoints. Preflight answers cached for a day. |
| Compression | On `/api/sync`, `/api/ai/*` and `/api/handwriting/*`. |
| Rate limits | In process memory, per user: AI per minute, MCP per minute and writes per minute, account changes and photo uploads per hour, reset emails per hour. Better Auth's own limiter covers `/api/auth/*`. With one server instance these counts are exact (`backend/src/ai/throttle.ts` says so). |
| Versioning | None in the paths. Compatibility comes from additive changes and from checking older app builds against the new server before a release (**Project notes**). |
| API documentation | The table in `backend/README.md`. No OpenAPI. |
| App version | The app does not send its version on API calls (only in error reports). |

## Target: three surfaces per product

**Proposed.**

| Surface | Path | For | Auth | Stability |
| --- | --- | --- | --- | --- |
| App API | `/api/*` (StudyMe, unchanged) | The product's own app and web app only | Session cookie | Changes with the app. Additive. Old builds keep working. |
| Integration API | `/integration/v1/*` | Other products' servers, and the MCP gateway's adapters | OAuth bearer token from a product link, audience `/integration`, product scopes | A published contract: frozen in v1 except for additions. |
| MCP | `/mcp` | AI apps | OAuth bearer token, audience `/mcp` | See [05](05_MCP_ARCHITECTURE.md). |

Each product has its own host, for example `api.studymeai.com` and a FocusMe host to be chosen. Separate hosts keep
cookies, CORS rules, OAuth issuers and outages apart.

### Why not `/api/v1/studyme/...`

| | Rename existing routes | Keep `/api/*`, add `/integration/v1` |
| --- | --- | --- |
| Installed app builds | Break, unless every old path is kept as an alias forever | Unaffected |
| Over-the-air updates | Need a release of every route change | Not needed |
| Clarity | Product in the path, but the host already says which product it is | The host names the product; the path names the audience |
| Effort | High: every app service file, tests, the README, the web build | Low: a new module |

### Integration API v1 for StudyMe (sketch)

Only what the first link (Phase 2c) needs. **Proposed; nothing exists.**

| Endpoint | Scope | Returns |
| --- | --- | --- |
| `GET /integration/v1/me` | any | The link: the subject id, granted scopes, StudyMe's display name for the account |
| `GET /integration/v1/schedule?from=&to=` | `studyme.schedule.read` | Study sessions of learning paths, exams and study reminders in the range. Supports ETag and `If-None-Match`, so polling costs a `304` when nothing changed. |
| `GET /integration/v1/progress/summary?from=&to=` | `studyme.progress.read` | Daily minutes studied, cards reviewed, path progress |
| `POST /integration/v1/link/disconnect` | any | Deletes the consent and revokes the tokens for this user and client |
| `GET /integration/v1/openapi.json` | none | The contract |

A schedule item is a DTO made for consumers, not the app's row:

```json
{
  "id": "ps_8d1f0c",
  "kind": "path_session",
  "title": "Organic chemistry: practice",
  "starts_at": "2026-12-22T17:00:00+05:30",
  "ends_at": "2026-12-22T17:45:00+05:30",
  "all_day": false,
  "open_url": "https://studymeai.com/path/abc/session/ps_8d1f0c"
}
```

It carries no note text, card content or answers. `id` is stable and opaque. The fields come from
`path_sessions` and `reminders`, read through StudyMe's own services.

### Cross-product call

```mermaid
sequenceDiagram
  autonumber
  participant FS as FocusMe server
  participant CF as Cloudflare
  participant SI as StudyMe /integration/v1
  participant SV as StudyMe services
  FS->>CF: GET /integration/v1/schedule, Bearer, If-None-Match
  CF->>SI: forwarded
  SI->>SI: checks the JWT (issuer, audience /integration, expiry), the scope and the consent
  SI->>SV: schedule for the token's user only
  SV-->>SI: path sessions and reminders
  SI-->>FS: 200 with ETag, or 304 when nothing changed
```

## API gateway

**Not needed.** It is worth reconsidering only when outside partners call the APIs, or when there are many services.

| Need | Already covered by |
| --- | --- |
| TLS, DDoS protection, caching, edge rate limits | Cloudflare, in front of `api.studymeai.com` (**Verified (live)**: `Server: cloudflare`) |
| Authentication and authorization | Hono middleware: `requireSession`, `requireMcpAuth`, and a new `requireIntegrationToken` |
| Routing to products | DNS: one host per product |
| Rate limits per user | In the server (below) |

## Versioning policy

| Surface | Rule |
| --- | --- |
| App API | Additive only: new fields, routes and optional parameters. A field the app reads is never removed while a supported build reads it. Before a breaking change, the app must first be able to refuse to run when it is too old. **Proposed:** the app sends `X-App-Version` and `X-App-Platform` on every request, and the server can answer `426` with a message for builds below a minimum. |
| Integration API | `v1` is a contract: additions only. A breaking change becomes `v2`, served alongside `v1`, which gets `Deprecation` and `Sunset` headers and at least 90 days. |
| MCP | Tool names and arguments never change meaning. See [05](05_MCP_ARCHITECTURE.md). |
| Events | `type` plus an integer `version`. See [06](06_EVENT_AND_SYNC_ARCHITECTURE.md). |

## Errors

- **App API:** keep today's `{ error, code? }`. Add `code` wherever the app needs to react, and say so in the README
  table.
- **Integration API:** RFC 9457 problem details (`application/problem+json`): `type`, `title`, `status`, `detail`,
  plus `code`. Consumers are programs, so a standard format pays for itself.

```json
{
  "type": "https://api.studymeai.com/problems/insufficient-scope",
  "title": "This link can't read the schedule",
  "status": 403,
  "detail": "The link was made without studyme.schedule.read.",
  "code": "insufficient_scope"
}
```

## Rate limits

| Surface | Today | Proposed |
| --- | --- | --- |
| App API | Per user, in memory: AI per minute, account changes per hour | Same |
| MCP | Per user, in memory: all requests and writes per minute. Daily changes per plan, in Postgres. | Same, plus each product's API applies its own limits to gateway calls |
| Integration API | n/a | Per link, for example 60 requests a minute, answering `429` with `Retry-After` |
| Better Auth `/api/auth/*` | Per IP, in memory. It reads the client IP from `X-Forwarded-For` only (**Project notes**). | Confirm which address Cloudflare and Railway pass, and use the real client IP (Cloudflare sends `CF-Connecting-IP`) |

Every in-memory counter is exact with one server instance and splits across several. Before a second instance,
move the counters into Postgres, a simple table updated with `INSERT … ON CONFLICT`, or into Redis if Postgres load
says so (ADR-013).

## OpenAPI

- **Integration API:** generate OpenAPI 3.1 from the zod schemas with `@hono/zod-openapi`, which fits the existing
  Hono and zod code, and publish it at `/integration/v1/openapi.json`. A contract test fails when the generated
  document changes without a version bump.
- **App API:** optional later. The README table is enough while only StudyMe's own app calls it.

## Recommendations

### API-1: Keep `/api/*` unchanged as StudyMe's app API

| | |
| --- | --- |
| Why | Phones run older builds for weeks. Every path is a contract with them. |
| Problem solved | No breakage, no aliases to maintain. |
| When | Now. This means changing nothing. |
| Complexity | None. |
| Impact on StudyMe | None. |
| Alternatives | Rename to `/api/v1/studyme/*` with aliases. Rejected: cost, with nothing gained. |

### API-2: A separate, versioned integration API for other products

| | |
| --- | --- |
| Why | Other products need a stable contract that doesn't move with the app's internals. |
| Problem solved | Consumers never depend on `synced_rows` shapes, and StudyMe stays free to change its app API. |
| When | Phase 2c, when FocusMe first reads StudyMe's schedule. |
| Complexity | Medium: a new module (`backend/src/integration/`), a token check, DTO mappers, OpenAPI and contract tests. |
| Impact on StudyMe | Additive. A new mount in `app.ts`; no existing route changes. |
| Alternatives | (a) **Reuse the app API with OAuth tokens.** Rejected: couples consumers to app internals, and the app API takes cookies. (b) **GraphQL.** Rejected: more machinery than a few read endpoints need. |

### API-3: One host per product

| | |
| --- | --- |
| Why | Cookies, CORS, OAuth issuers and outages are per host. |
| Problem solved | Two products' sign-ins can't collide, and one product's outage stays its own. |
| When | Phase 2b. |
| Complexity | Low: DNS and a Railway service. |
| Impact on StudyMe | None. |
| Alternatives | Paths on one shared host. Rejected: shared cookies and failure (see PB-1). |

### API-4: No API gateway

| | |
| --- | --- |
| Why | Cloudflare and middleware already cover what a gateway would. |
| Problem solved | One less thing to run and pay for. |
| When | Revisit only for outside partners. |
| Complexity | None. |
| Impact on StudyMe | None. |
| Alternatives | Kong, Tyk, a cloud gateway, Cloudflare API Shield. Not needed yet. |

### API-5: The app sends its version, and the server can refuse very old builds

| | |
| --- | --- |
| Why | Today the server can't tell which build is calling, so a breaking change is risky to plan. |
| Problem solved | A safe way to retire old behaviour, and data on which builds are still in use. |
| When | Phase 1 if you approve it, since builds made now will be around for a long time; otherwise early Phase 2. |
| Complexity | Low: a header added in the app's fetch helpers, and a middleware that reads it and does nothing until a minimum is set. |
| Impact on StudyMe | The app's fetch helpers (`mobile/src/services/*`) and one server middleware. It is JavaScript, so an over-the-air update carries it. Builds that never update won't send it, so the server treats a missing header as "unknown, allow". |
| Alternatives | Read the `User-Agent`. Unreliable on React Native. |

### API-6: RFC 9457 errors and OpenAPI for the integration API

| | |
| --- | --- |
| Why | Consumers are programs that need machine-readable errors and contracts. |
| Problem solved | Fewer integration bugs, and contract tests catch breaking changes. |
| When | With API-2. |
| Complexity | Low. |
| Impact on StudyMe | Only the new module. |
| Alternatives | The app API's `{ error, code }`. Acceptable, but problem details are the standard. |

### API-7: Shared rate-limit counters before a second instance

| | |
| --- | --- |
| Why | In-memory counts split across instances. |
| Problem solved | Limits stay exact when the server scales out. |
| When | Before a second instance (ADR-013). Not for launch. |
| Complexity | Low to medium: one table, or Redis. |
| Impact on StudyMe | `backend/src/ai/throttle.ts` and its callers. |
| Alternatives | Cloudflare rate-limiting rules at the edge: good against floods, but they can't see users. |
