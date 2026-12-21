# 01 Product boundaries

Status: **Proposed**, on top of the **Verified (code)** module map of StudyMe at `79c5204`.

## Summary

- Three products, three bounded contexts: StudyMe (learning), FocusMe (attention and device use) and TaskMe (tasks
  and plans). Each owns its app, server, accounts, data and rules.
- Nothing is shared at run time. They share **code** (packages in this repository), **vendors** (Railway,
  Supabase, Cloudflare, Expo) and **written contracts**: scope names, the event envelope and error formats.
- StudyMe's server is already organised by module. Its modules fall into four groups: learning, identity and account,
  commerce, and platform. Only the platform group is a candidate for sharing as code.
- Commerce (plans, AI credits, billing, offers, ads) stays per product. A bundle across products is a later business
  decision. It is not designed here, and nothing here prevents it.

## What each product owns

| | StudyMe (exists) | FocusMe (Phase 2) | TaskMe (Phase 3) |
| --- | --- | --- | --- |
| Purpose | Learn: notes, flashcards, quizzes, learning paths, the study assistant | Attention: screen time, blocking, focus sessions, detox goals | Do: tasks, projects, deadlines, reminders, planning |
| Owns (data) | Notes, folders, tags, tabs, attachments, decks, cards, quizzes and attempts, study events, AI chats, learning paths with their sessions and exercises, calendar reminders and exams, plans and AI credits | Block rules and schedules, focus sessions, goals, daily usage summaries (opt-in), devices | Tasks, projects, deadlines, reminders, task history |
| Owns (rules) | Mastery and progress, scheduling of path sessions, feature locks per plan, AI credit prices | What counts as focus, when to block, goal progress | Due dates, recurrence, priorities |
| Accounts | Its own (Better Auth, exists) | Its own; the app works without one | Its own; the app works without one |
| Offers to others | Study schedule; progress summary | Focus session results; daily focus summary | Tasks and deadlines |
| Takes from others | Focus session results; task completions | Study schedule; task deadlines | Exams and study deadlines; focus sessions |

"Offers" and "takes" only ever happen for a user who linked both accounts, and only with the scopes they allowed.
See [02](02_IDENTITY_AND_AUTH_ARCHITECTURE.md) and [06](06_EVENT_AND_SYNC_ARCHITECTURE.md).

## StudyMe's modules today

**Verified (code)**: folders under `backend/src/`, composed in `backend/src/app.ts`.

```mermaid
flowchart TB
  subgraph Learning["Learning (StudyMe domain)"]
    PATHS["paths<br/>schedule, mastery, progress"]
    HW["handwriting<br/>photo and PDF import, job queue"]
    SHARE["share<br/>note links, /s pages"]
    AIM["ai<br/>actions, model, cache, log"]
  end
  subgraph Identity["Identity and account"]
    AUTH["auth<br/>Better Auth, OAuth server"]
    ACC["account<br/>profile, photo, email, password,<br/>sessions, deletion, audit"]
    MEM["members<br/>users on one plan"]
  end
  subgraph Commerce["Commerce and entitlements"]
    PLANS["plans<br/>catalog, versions, trial, features"]
    CRED["ai credits<br/>ledger, ceiling"]
    BILL["billing<br/>Google Play, off"]
    OFF["offers"]
    ADSM["ads"]
  end
  subgraph Platform["Platform"]
    SYNC["sync<br/>POST /api/sync"]
    FILES["files<br/>R2, quota, retention"]
    MCP["mcp<br/>/mcp, tools, quota, audit,<br/>connections"]
    ADM["admin<br/>/admin pages"]
    ERR["app-errors"]
  end
  MCP --> PATHS
  MCP --> SYNC
  MCP --> FILES
  AIM --> CRED
  CRED --> PLANS
  FILES --> PLANS
  MCP --> PLANS
  HW --> AIM
  HW --> FILES
  SHARE --> SYNC
  ACC --> AUTH
  MEM --> AUTH
  PLANS --> MEM
```

What the code shows:

- **Modules are plain folders with explicit dependencies.** `createApp` receives the database, auth, storage, AI
  model, mailer, ceiling and Play client, so each can be faked in tests. This is a modular monolith in good shape.
  Nothing needs restructuring.
- **The learning domain's schema belongs to the app.** Each record is the app's SQLite row stored as JSON in
  `synced_rows` (`backend/src/db/schema.ts`). Server code that reads or writes those records builds the same row
  shapes as the app: `backend/src/mcp/store.ts` says so in its header. Tests keep the copies in step
  (`test/path-parity.test.ts` runs the app's own path code on the server, and `test/share.test.ts` fails when the
  copied renderer drifts).
- **Commerce is StudyMe-specific.** Prices are in INR, credits are counted on India days, and plans carry
  StudyMe features (`learning_paths`, `memories`, `themes`, and so on) in `backend/src/plans/catalog.ts`.

## How the products relate

**Proposed.** In domain-driven design terms, each product is an upstream supplier of a small *published language* (its
integration API) and a downstream consumer of the others' languages. Each consumer keeps an *anti-corruption layer*,
a small adapter that turns the other product's DTOs into its own records, so a change on one side never ripples
through the other.

```mermaid
flowchart LR
  S["StudyMe"] -->|"published: schedule, progress summary"| F["FocusMe"]
  F -->|"published: focus sessions, focus summary"| S
  S -->|"published: exams, study deadlines"| T["TaskMe"]
  T -->|"published: task completions"| S
  T -->|"published: tasks to focus on"| F
  F -->|"published: focus sessions"| T
```

Every arrow is optional and exists per user only after that user links the two accounts.

### What is shared, and how

| Shared | Form | Example |
| --- | --- | --- |
| Code | Packages in this repository, extracted when a second product needs them (ADR-014) | the sync engine, the MCP tool wrapper, the throttle, the R2 storage adapter, Better Auth setup helpers |
| Contracts | Written documents with versions | scope names, the event envelope, the error format, ID formats |
| Vendors | Separate projects, services or keys per product where the vendor allows it | Railway services, R2 buckets or prefixes, EAS projects, Play listings |
| Nothing else | No shared tables, sessions, cookies or background jobs | |

## Rules at the boundary

1. A product's server holds credentials for its own database only (ADR-005).
2. A product calls another only through that product's `/integration/v1` API, with a token from a link the user made.
3. A product never stores another product's internal records as they are. It stores what it needs in its own shape,
   with a mapping from the remote id to its own id.
4. Disconnecting a link stops all flow at once, deletes copies kept only for the link, and leaves each product's own
   data in place.
5. The MCP gateway is just another consumer. It follows rules 2 to 4.

## Recommendations

### PB-1: One app, one backend service and one data store per product

| | |
| --- | --- |
| Why | The brief requires independent products, accounts and data. Separate services make that true at run time, not only on paper. |
| Problem solved | A FocusMe release can't break StudyMe. FocusMe's sign-in can't collide with StudyMe's cookies, which are tied to the `api.studymeai.com` host. Each Play listing has a server it controls. |
| When | Phase 2, when FocusMe gets a server (Phase 2b). Nothing to do now. |
| Complexity | Low to medium: one more Railway service, one more host name and one more database (see DB-2 in [03](03_DATABASE_ARCHITECTURE.md)). |
| Impact on StudyMe | None. |
| Alternatives | (a) **FocusMe as a module inside the StudyMe server.** Cheaper to host, but it shares failure, deploys and the host's cookies, and two Better Auth instances in one process need separate base paths and cookie prefixes. Rejected for now; still possible if hosting cost matters more than isolation. (b) **Microservices per capability** (a separate auth service, sync service and so on). Rejected: no measured need, and much more to run. |

### PB-2: Commerce stays per product

| | |
| --- | --- |
| Why | Plans, credits and features are StudyMe concepts today, with INR prices and StudyMe features. |
| Problem solved | It avoids a shared billing system before anyone knows whether bundles are wanted, and lets each product price on its own. |
| When | Decide bundles, if ever, after FocusMe has users. |
| Complexity | None now. |
| Impact on StudyMe | None. |
| Alternatives | A shared "ecosystem plan" service. Rejected: speculative, and it would couple every product to one billing path. If bundles come, each product can recognise a bundle through a link scope such as `bundle.read`. |

### PB-3: Extract shared code on second use, not before

| | |
| --- | --- |
| Why | The sync engine, the MCP wrapper and the auth setup are proven in StudyMe. Copying them is fast, but two copies drift. |
| Problem solved | It avoids premature frameworks, and later avoids drift. |
| When | Phase 2b: extract only what FocusMe actually uses. |
| Complexity | Medium: npm workspaces in this repository, and moving files with their tests. |
| Impact on StudyMe | Moderate when it happens: imports change, behaviour must not. It needs its own approval and a green CI. |
| Alternatives | (a) Extract now. Rejected: no second user yet. (b) A separate repository per product. Possible, but sharing code across repositories means publishing packages. One repository is simpler for one team. |

## Open questions for you

1. Product names and domains: `FocusMe` or `StudyMe Focus`, and which host names, for example `focus-api.studymeai.com`.
2. Will the products be sold as a bundle someday? It changes nothing now, but it decides whether PB-2 is revisited.
