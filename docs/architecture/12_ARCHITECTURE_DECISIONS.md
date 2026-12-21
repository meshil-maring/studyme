# 12 Architecture decisions

Status: every record here is **Proposed**, waiting for the owner's acceptance. Accepting a record accepts the
direction; it doesn't approve any code or schema change, which still goes item by item ([11](11_IMPLEMENTATION_ROADMAP.md),
"Approval gates").

To change a decision later, add a new record that replaces the old one, and mark the old one "Replaced by ADR-0xx".
Don't edit an accepted record's decision.

## Index

| ADR | Decision | When it applies | Details |
| --- | --- | --- | --- |
| 001 | Keep the TypeScript stack; future products use it too | Now | [00](00_MASTER_ARCHITECTURE.md) |
| 002 | One app, one server and one database per product; StudyMe stays a modular monolith | Phase 2 | [01](01_PRODUCT_BOUNDARIES.md) |
| 003 | No central identity provider; each product has its own accounts | Now | [02](02_IDENTITY_AND_AUTH_ARCHITECTURE.md) |
| 004 | Accounts link through OAuth grants with product scopes, recorded in a distributed link registry | Phase 2c | [02](02_IDENTITY_AND_AUTH_ARCHITECTURE.md) |
| 005 | A separate database per product; no cross-product foreign keys or joins | Phase 2b | [03](03_DATABASE_ARCHITECTURE.md) |
| 006 | Keep `/api/*` as it is; add a versioned `/integration/v1` for other products | Phase 2c | [04](04_API_ARCHITECTURE.md) |
| 007 | The Ecosystem MCP grows out of `/mcp` with tool providers; existing tool names stay | Phase 4 | [05](05_MCP_ARCHITECTURE.md) |
| 008 | Consent and permission changes happen only in the products' own screens | Phase 2c, 4 | [05](05_MCP_ARCHITECTURE.md), [07](07_SECURITY_AND_PRIVACY_ARCHITECTURE.md) |
| 009 | Products write only their own data; others pull snapshots and feeds; outbox only when needed; no broker | Phase 2c | [06](06_EVENT_AND_SYNC_ARCHITECTURE.md) |
| 010 | FocusMe's raw usage stays on the phone | Phase 2a | [06](06_EVENT_AND_SYNC_ARCHITECTURE.md), [07](07_SECURITY_AND_PRIVACY_ARCHITECTURE.md) |
| 011 | New products reuse StudyMe's offline sync pattern, with server time limiting device clocks | Phase 2b | [06](06_EVENT_AND_SYNC_ARCHITECTURE.md) |
| 012 | No retrieval (RAG) or vector store now | Now | [00](00_MASTER_ARCHITECTURE.md) |
| 013 | One server instance until a measurement says otherwise | Now | [08](08_DEPLOYMENT_ARCHITECTURE.md) |
| 014 | Shared code is extracted on its second use, not before | Phase 2b | [01](01_PRODUCT_BOUNDARIES.md) |

---

## ADR-001: Keep the TypeScript stack

| | |
| --- | --- |
| Status | Proposed |
| Context | The brief assumed Python and FastAPI. The code is Node 22, TypeScript, Hono, Better Auth, Drizzle and the MCP TypeScript SDK on the server, and Expo with React Native on phones. There is no Python in the repository. |
| Decision | Keep it. FocusMe and TaskMe use the same stack, with Kotlin modules for FocusMe's native work. |
| Consequences | One language end to end: types and code can be shared between app and server, and between products. Native Android work for FocusMe is the one place a second language is needed. |
| Alternatives | Rewrite in Python with FastAPI (the brief). Rejected: a rewrite with no gain, against the rule "do not rewrite the existing project". A different stack per product. Rejected: one maintainer. |
| When | Now. |
| Complexity | None. |
| Impact on StudyMe | None. |

## ADR-002: One app, one server and one database per product; StudyMe stays a modular monolith

| | |
| --- | --- |
| Status | Proposed |
| Context | The brief asks for independent products that can be used alone, and warns against unnecessary microservices. StudyMe is one deployable with clear modules (identity, learning, commerce, platform). |
| Decision | Each product is one deployable with its own database. Inside, each is a modular monolith. No product is split into services without a measured reason. |
| Consequences | Three deployables at most, one per product. Products fail independently. Boundaries inside StudyMe stay as modules and folders. |
| Alternatives | One server for all products: couples releases and failures. Microservices per domain: too much infrastructure for one maintainer. |
| When | Phase 2, when FocusMe gets a server. |
| Complexity | Low. |
| Impact on StudyMe | None. |

## ADR-003: No central identity provider; each product has its own accounts

| | |
| --- | --- |
| Status | Proposed |
| Context | The brief requires separate accounts, optional linking, and no automatic merging. StudyMe's Better Auth setup works, and serves OAuth to AI apps. A central provider would be a new deployable every product depends on. |
| Decision | Each product runs its own Better Auth. Linking uses OAuth between products (ADR-004). "Continue with StudyMe" may come later as a convenience, not a requirement. |
| Consequences | A FocusMe user doesn't need a StudyMe account. There is no single sign-on across products by default. Each product handles its own deletion and export. |
| Alternatives | A central identity service, or a hosted provider such as Auth0, Clerk or Supabase Auth: a migration of StudyMe's working sign-in, against the rule not to replace authentication without reason. Shared user tables: merges accounts by design. |
| When | Now. |
| Complexity | None now. |
| Impact on StudyMe | None. |

## ADR-004: Link accounts with OAuth grants and product scopes, in a distributed link registry

| | |
| --- | --- |
| Status | Proposed |
| Context | Linking must be explicit, scoped and revocable from either side. StudyMe already has an OAuth 2.1 server (for AI apps) with consent and revocation. |
| Decision | A product asks another for a grant with scopes such as `studyme.schedule.read`. Each product records its outbound links (`product_links`); its OAuth consents record the inbound ones. No central mapping table. |
| Consequences | Linking reuses OAuth machinery that exists. Each product can show and end its links alone. Scopes need plain wording on consent screens. |
| Alternatives | A central mapping service: a new dependency for every product. Shared secrets between servers: no user consent, no per-user revocation. |
| When | Phase 2c. |
| Complexity | Medium. |
| Impact on StudyMe | New scopes, a consent page for product clients, later `product_links` and an outbound client (migrations, with approval then). |

## ADR-005: A separate database per product; no cross-product foreign keys or joins

| | |
| --- | --- |
| Status | Proposed |
| Context | StudyMe connects to Postgres as the tables' owner, so row-level security can't separate products sharing one database. The brief asks that each product own its data. |
| Decision | Each product gets its own database: a Supabase project by default. The cheaper fallback is a separate schema with its own role, without access to StudyMe's tables. Products refer to each other only by opaque ids. |
| Consequences | A leaked database URL exposes one product. No cross-product SQL, so reports across products go through APIs. Each product runs its own migrations and backups. |
| Alternatives | One database with a schema per product under the owner role: no real isolation. Renaming StudyMe's `public` schema to `studyme`: risk with no gain. |
| When | Phase 2b. |
| Complexity | Low. |
| Impact on StudyMe | None. |

## ADR-006: Keep `/api/*`; add a versioned `/integration/v1`

| | |
| --- | --- |
| Status | Proposed |
| Context | `/api/*` serves StudyMe's own apps, and old builds in students' hands depend on it. Other products need a stable, documented contract that doesn't expose app row shapes. |
| Decision | `/api/*` stays StudyMe's app API, changed only compatibly. Other products use `/integration/v1`: consumer DTOs, OpenAPI, RFC 9457 errors, frozen except for additions. |
| Consequences | Two surfaces, each with one kind of caller. The app API can keep evolving with the app; the integration API evolves slowly. |
| Alternatives | Version everything as `/api/v1/studyme/...`: breaks old builds or doubles routes for nothing. Let other products call `/api/*`: couples them to the app's internals. |
| When | Phase 2c. |
| Complexity | Medium. |
| Impact on StudyMe | New routes only. |

## ADR-007: The Ecosystem MCP grows out of `/mcp`, with tool providers

| | |
| --- | --- |
| Status | Proposed |
| Context | `/mcp` is live with 43 tools, OAuth and consents that AI apps depend on. The brief asks for one ecosystem MCP with product namespaces. |
| Decision | Keep `/mcp`, every tool name and every consent. Add a provider mechanism: StudyMe's tools are the first provider; other products' tools come through adapters that call their integration APIs. New tools use `focusme_`, `taskme_` and `ecosystem_` prefixes. A user sees only the tools they can use. |
| Consequences | No breakage for connected AI apps. One connector covers the family. StudyMe's server becomes the gateway, so its availability matters for other products' AI tools (not for the products themselves). |
| Alternatives | Rename StudyMe's tools with a `studyme_` prefix: breaks name matching. One MCP per product, no gateway: simpler, but several connectors; kept as an optional extra. |
| When | Phase 4. |
| Complexity | Medium. |
| Impact on StudyMe | `backend/src/mcp/tools.ts` and `routes.ts` refactored, with behaviour guarded by tests and a tool-list snapshot (MCP-2). |

## ADR-008: Consent and permission changes only in the products' own screens

| | |
| --- | --- |
| Status | Proposed |
| Context | AI apps read text written by others: notes, web pages, shared documents. Such text can try to steer the AI (prompt injection). |
| Decision | No MCP tool connects products, disconnects them or changes permissions. Tools may read link status and return a link that opens the right screen. |
| Consequences | Granting access always takes the user's own action, in the product that holds the data. Slightly more steps for the user. |
| Alternatives | Tools with confirmation prompts: the confirmation is shown by the AI app, which the injected text may influence. |
| When | Phase 2c (product links), Phase 4 (ecosystem tools). |
| Complexity | Low. |
| Impact on StudyMe | None now. |

## ADR-009: Products write only their own data; others pull; outbox only when needed; no broker

| | |
| --- | --- |
| Status | Proposed |
| Context | A handful of events per user per day across three small products. The brief asks for idempotency and retries without unnecessary infrastructure. |
| Decision | A product never writes another's data; it asks through the owning product's API. Consumers pull snapshots (with ETags) and append-only feeds (with cursors). Events are thin and versioned. A transactional outbox is added only when a feed can't be built otherwise. Webhooks only nudge. No Kafka, RabbitMQ or managed queue. |
| Consequences | Permission checks happen on every read; revocation is immediate. Some data arrives minutes late rather than seconds. |
| Alternatives | A message broker: infrastructure for a volume that doesn't exist. Data-carrying webhooks: leaks after revocation, hard retries. Shared tables: rejected by ADR-005. |
| When | Phase 2c. |
| Complexity | Low to medium. |
| Impact on StudyMe | New read endpoints; an outbox inside sync only if ever needed. |

## ADR-010: FocusMe's raw usage stays on the phone

| | |
| --- | --- |
| Status | Proposed |
| Context | Which apps someone uses, when, and for how long is the most sensitive data in the family. The brief says StudyMe must not automatically receive FocusMe history. |
| Decision | Raw usage events never leave the phone, and are pruned there after a set time. Daily summaries leave it only if the user turns on backup. Per-app usage is a separate scope, off by default. |
| Consequences | A server breach can't leak usage history. Some cross-device views aren't possible without backup. Play review and the privacy policy have a simple story. |
| Alternatives | Server-side usage analytics: rejected for privacy. Full backup by default: rejected; it stays an option behind its own consent. |
| When | Phase 2a. |
| Complexity | Low. |
| Impact on StudyMe | None. |

## ADR-011: Reuse StudyMe's offline sync pattern, with server time limiting device clocks

| | |
| --- | --- |
| Status | Proposed |
| Context | StudyMe's engine (SQLite outbox triggers, one push-and-pull endpoint, JSON rows with a global revision, a per-user lock) works offline and never skips a row. It trusts device clocks. |
| Decision | FocusMe and TaskMe reuse the pattern, extracted into packages on second use. Stored times are limited to the server's time plus a small tolerance (EV-5). TaskMe adds per-field times for fields that change independently. |
| Consequences | Offline-first from day one, with known behaviour. Whole-row conflicts remain for StudyMe until field-level times are needed there. |
| Alternatives | A sync service or CRDT library: heavier, new dependencies, and a migration of StudyMe's data. Server-assigned logical clocks: better, and a bigger change. |
| When | Phase 2b (EV-5 possibly in Phase 1). |
| Complexity | Low for the limit; medium for extraction. |
| Impact on StudyMe | `backend/src/sync/sync.ts` for the limit; packages extracted with behaviour unchanged. |

## ADR-012: No retrieval (RAG) or vector store now

| | |
| --- | --- |
| Status | Proposed |
| Context | The brief assumed a RAG architecture. None exists: the assistant picks at most 12 notes on the device by keyword and sends their text. Models with long context make this workable for one student's notes. |
| Decision | Don't add embeddings or a vector store now. Revisit when students' note collections exceed what keyword choice plus long context handles well, measured by answer quality or by cost. |
| Consequences | No vector infrastructure to run or keep in step. Retrieval quality depends on the keyword choice. |
| Alternatives | pgvector in Postgres: the least infrastructure when the time comes. A hosted vector database: another processor and dependency. |
| When | Now, revisited on evidence. |
| Complexity | None now. |
| Impact on StudyMe | None. |

## ADR-013: One server instance until a measurement says otherwise

| | |
| --- | --- |
| Status | Proposed |
| Context | Rate limits live in memory, migrations take no lock, and sweeps run in every process. All of that is correct with one instance. |
| Decision | Run one instance, and scale it up first. Before ever running two: shared rate-limit counters, a migration lock, and sweeps that run once. |
| Consequences | Simple operations, and correct limits. A restart briefly drops in-memory counters. Capacity is bounded by one machine, which is far above launch needs. |
| Alternatives | Scale out now: adds Redis or similar and coordination code with no measured need. |
| When | Now. |
| Complexity | None now; low when the prerequisites are built. |
| Impact on StudyMe | None now; later `createThrottle`, Better Auth storage, `db/client.ts`, `server.ts`. |

## ADR-014: Extract shared code on its second use

| | |
| --- | --- |
| Status | Proposed |
| Context | FocusMe and TaskMe will need parts of StudyMe: sync, auth setup, throttling, the MCP wrapper, UI pieces. Extracting early guesses at the interface and slows StudyMe's launch. |
| Decision | Code moves into a shared package in this repository when a second product needs it. It moves with StudyMe's tests passing at each step and its behaviour unchanged. |
| Consequences | No speculative abstractions. Some copying in the short gap between a product starting and the extraction. |
| Alternatives | A shared platform library first: guesses wrong, delays launch. Copy forever: drift and double fixes. |
| When | Phase 2b. |
| Complexity | Medium per package. |
| Impact on StudyMe | Files move into packages, imports change, behaviour doesn't. |
