# 06 Event and sync architecture

Status: "Today" is **Verified (code)**: `backend/src/sync/`, `mobile/src/data/db.ts`, `mobile/src/data/sync.ts`,
`mobile/src/providers/account.tsx` and `backend/src/server.ts`. Everything from "Between products" onward is
**Proposed**.

## Summary

- StudyMe already has a good offline-first engine.
  - Devices write to SQLite, and triggers queue every change.
  - `POST /api/sync` pushes the queued changes and pulls everything newer than the device's cursor, in one call.
  - The server keeps one JSON row per record and a global revision number. Per user, writes take a lock, so a device
    never misses a row.
- Its known limits:
  - Conflicts are decided by the **device's clock**, for the whole row.
  - The app checks for changes every 20 seconds while it is open.
  - The server doesn't check what's inside a row.
  - Deleted rows are kept until the account is deleted.
- **Between products, pull first.** A product that needs another product's data reads it through the integration
  API: a snapshot with an ETag, or an append-only feed with a cursor. A transactional outbox comes only when
  something has to react to changes, and webhooks only as a nudge to pull sooner. **No message broker**: no Kafka,
  RabbitMQ or managed queue.
- Events are **thin**: an id, a type and a version, and as little data as possible. The consumer fetches details
  with its grant, so the producer's permission checks always apply, and revoking access stops the flow at once.
- **FocusMe must work with no network at all.** Its blocking runs from rules stored on the phone. Raw usage stays on
  the phone; only daily summaries may leave it, and only if the user turns that on.

## Today: device sync

### How a sync runs

```mermaid
sequenceDiagram
  autonumber
  participant UI as App screens
  participant DB as SQLite on the device
  participant SY as Sync loop (app)
  participant API as POST /api/sync
  participant PG as Postgres (synced_rows)
  UI->>DB: insert, update, delete (deleted_at)
  DB->>DB: trigger copies the change to sync_outbox
  Note over SY: every 20 s while the app is open, and when it returns to the foreground
  SY->>API: { cursor, changes (at most 1000) }
  API->>PG: lock this user (advisory lock)
  API->>PG: upsert each change if modifiedAt is at least as new
  API->>PG: rows with rev > cursor (at most 1000)
  API-->>SY: { cursor, changes, more }
  SY->>DB: apply the server's rows, clear what was sent
  SY->>API: again while more is true
```

| Element | What it does | Where |
| --- | --- | --- |
| `sync_outbox` (device) | Triggers on each synced table queue every change. Edits made offline wait there. | `mobile/src/data/db.ts`, `syncTriggers` |
| `synced_rows` (server) | One row per record: `user_id`, `table_name`, `row_id`, `data` (JSON), `modified_at`, `rev` | `backend/src/db/schema.ts` |
| `rev` | From the global sequence `sync_rev`. A device's cursor is the highest `rev` it has. | `writeChanges` in `backend/src/sync/sync.ts` |
| User lock | `pg_advisory_xact_lock(hashtext(userId))` around each write. Revisions become visible in order, so a cursor never skips a row still being written. | `lockUser` |
| Conflict rule | The change wins if its `modifiedAt` is at least as new as the stored copy's. A losing change comes back with the server's copy, so the device catches up. | `writeChanges`, `sync` |
| Deletes | A row is marked `deleted_at` and syncs like any change (a tombstone) | `mobile/src/data/db.ts` |
| Limits | 1000 changes per request, a 10 MB body, 500 rows per SQL statement | `MAX_ROWS`, `backend/src/sync/routes.ts`, `ROWS_PER_WRITE` |
| AI apps | MCP tools write through the same `writeChanges`, under the same lock, with the server's time as `modifiedAt` | `backend/src/mcp/store.ts` |
| Files | Uploaded separately to R2. Rows refer to them by key; files whose rows were deleted are removed after a sync. | `backend/src/files/`, `removeDeletedFiles` |

**Strengths.**

- It works fully offline.
- One call both pushes and pulls.
- No device ever misses a row.
- Retrying is safe: the same change twice gives the same result.
- AI apps and devices go through one path.
- A new synced table needs no server migration, only a name in `SYNCED_TABLES`.

### Limits

| # | Limit | Effect | Seen in |
| --- | --- | --- | --- |
| 1 | The **device's clock** decides conflicts. Nothing compares `modifiedAt` with the server's time. | A phone whose clock runs ahead wins every conflict on the rows it touches, against later edits from other devices and from AI apps, until real time catches up. A phone set far into the future makes its rows unchangeable from anywhere else. | `writeChanges`: `WHERE synced_rows.modified_at <= excluded.modified_at`; `modifiedAt` accepts any ISO time |
| 2 | **Whole-row** last writer wins | Two devices changing different fields of one note offline: one device's change is lost. Rare for one student, but the risk grows with AI apps editing notes the student is also editing. | `SET data = excluded.data` |
| 3 | **Polling every 20 s** while the app is open | Simple and reliable. Each check is a request with a lock and a query, even when nothing changed. Load grows with the number of open apps, not with activity. | `SYNC_EVERY_MS` in `mobile/src/providers/account.tsx` |
| 4 | `data` isn't checked | The server stores any JSON object for a known table. Its own readers (MCP tools, statistics, sweeps) must cope with a malformed row from an old or modified client. | `data: z.record(z.string(), z.unknown())` |
| 5 | Tombstones are kept for good | Rows deleted years ago still sync to every new device, and the table only grows. | No purge of `deleted_at` rows in `backend/src/` |
| 6 | One device's changes arrive in one transaction per request | Good for order. A very large first sync from a guest is split into many requests by the 1000-row limit. | `MAX_ROWS` |

None of these block the Play launch. Limit 1 is the one worth fixing early (EV-5): the fix is small, and the damage
from a wrong clock is silent.

## Other background work today

| Work | How it runs | Where |
| --- | --- | --- |
| Hourly sweeps: unattached uploads, old answers and keys, AI credit resets, MCP records, accounts, trial emails, Play to storage, the AI ceiling | One `setInterval` in the server process | `backend/src/server.ts` |
| Handwriting imports | A job queue in Postgres: claimed with `FOR UPDATE SKIP LOCKED`, kept alive with a heartbeat, picked up again by a recovery check every minute | `backend/src/handwriting/worker.ts`, `server.ts` |
| Coming in from outside | AdMob reward callbacks (signed); Google Play's purchase notifications through a Pub/Sub push (built, switched off with billing) | `backend/src/ads/verify.ts`, `backend/src/billing/` |
| Going out to other systems | **None.** No webhooks, no event bus, no outbox. | — |

The job queue already uses the pattern an outbox relay needs: claim with `SKIP LOCKED`, a heartbeat, recovery. A
future relay can copy it.

## Between products

**Proposed.**

### Ways to move data, compared

| Option | What it is | For | Verdict |
| --- | --- | --- | --- |
| Shared database or replication | One product reads another's tables | — | **Rejected** (DB-3): coupling, and no permission check |
| Pull a snapshot | `GET` the current state, with `ETag` and `If-None-Match` | Small, current state: today's study schedule, focus goals | **Level 0: start here** |
| Pull an append-only feed | `GET …/events?after=<cursor>`, in order | Things that happened: completed focus sessions, completed tasks | **Level 0** |
| Transactional outbox | The event is written in the same transaction as the change, then delivered or served from a table | When a consumer must not miss a change and a snapshot can't show it | **Level 1: only when needed** |
| Webhook nudge | "Something changed for link X." It carries no data; the receiver pulls. | Faster than polling when the product is open | **Level 2: optional** |
| Push with data in the webhook | The event carries the data | — | **Avoid**: it leaks data after revocation, and needs complex retries |
| Message broker (Kafka, RabbitMQ, SQS, Pub/Sub) | Infrastructure between products | High volume, many consumers | **Rejected**: three small products, few events per user per day |

### Level 0: snapshots and feeds

```mermaid
sequenceDiagram
  autonumber
  participant FS as FocusMe server
  participant ST as StudyMe /integration/v1
  participant SM as StudyMe server
  Note over FS: on its own schedule, or when its app opens
  FS->>ST: GET /schedule?from=&to=, If-None-Match: "v42"
  alt nothing changed
    ST-->>FS: 304 Not Modified
  else changed
    ST-->>FS: 200, ETag: "v43", schedule items
  end
  SM->>FS: GET /integration/v1/sessions/events?after=1287
  FS-->>SM: events 1288 to 1310, next_cursor 1310, has_more false
  SM->>SM: import each once (linked_records), remember cursor 1310
```

**Rules for a feed:**

- **Order:** by a server-made sequence number, never by time.
- **Cursor:** opaque to the consumer. It is the last sequence number it received; the next call returns only newer
  events.
- **Retention:** 30 days. A consumer whose cursor is older gets `410 Gone` and re-reads a snapshot.
- **Paging:** at most 500 events, with `has_more`.
- **Scope:** only events for the token's user, and only of types the token's scopes allow.
- **Delivery:** at least once. The same event may come twice, and the consumer drops duplicates by event id.

### Level 1: the outbox

When a feed needs events that a snapshot can't produce, the producer writes them to `integration_outbox` (fields in
[03](03_DATABASE_ARCHITECTURE.md)) **in the same transaction as the change**. The feed then serves that table. A
change and its event are saved together or not at all; nothing is lost if the process stops.

For StudyMe this means a call next to `writeChanges` inside the sync transaction. That is invasive (sync is the
hottest path), so StudyMe adds an outbox only for a concrete need. The first likely one is FocusMe wanting "a study
session was rescheduled" faster than a snapshot poll shows it.

### Level 2: nudges

When a feed has new events for a link, the producer POSTs `{ "link_id": "...", "feed": "sessions" }`, signed with an
HMAC key made for that link. The receiver checks the signature and pulls the feed. If a nudge is lost, nothing
breaks, because the next regular pull catches up. A nudge is retried at most three times, then dropped.

### Event envelope

```json
{
  "id": "evt_01JG7X9V3K8T2N4Q",
  "type": "focusme.focus_session.completed",
  "version": 1,
  "source": "focusme",
  "seq": 1311,
  "occurred_at": "2027-03-02T18:45:00Z",
  "subject": { "resource": "focus_session", "id": "fs_7c21" },
  "data": { "focused_minutes": 45, "source_ref": "ps_8d1f0c" }
}
```

| Field | Rule |
| --- | --- |
| `id` | Unique, made by the producer. The consumer's inbox key. |
| `type` | `<product>.<resource>.<what happened>`, past tense |
| `version` | Starts at 1. Additions don't change it; a breaking change is a new version, served alongside the old one until consumers move. |
| `seq` | The feed's order |
| `subject` | The producer's own opaque id. Never the other product's user id: the feed already belongs to one link's user. |
| `data` | The minimum a consumer needs to decide. Details come from the integration API with the consumer's grant. |

### Event catalogue

The first events, all **Proposed**, defined when their phase starts:

| Event | Producer | Consumer | Why | Phase |
| --- | --- | --- | --- | --- |
| `studyme.study_schedule.changed` v1 | StudyMe | FocusMe | Plan focus blocks around study sessions | 2c (a snapshot and ETag first; the event only if polling falls short) |
| `focusme.focus_session.completed` v1 | FocusMe | StudyMe | Count focused time on the study statistics | 2d |
| `focusme.focus_session.abandoned` v1 | FocusMe | StudyMe | Optional; only if StudyMe shows it | 2d |
| `taskme.task.completed` v1 | TaskMe | StudyMe | Tick off a study task made from a learning path | 3 |
| `taskme.task.deadline_changed` v1 | TaskMe | StudyMe | Move revision days for an exam | 3 |
| `studyme.exam.changed` v1 | StudyMe | TaskMe | Show exams next to tasks | 3 |

### Consumers: duplicates, retries and parking

- **Inbox:** before handling an event, the consumer inserts its id into `integration_inbox`. A duplicate is skipped.
  The handler and the inbox row commit in one transaction.
- **Retries:** an event that fails is retried on the next pull, with a growing wait (1 minute, 5, 30, 2 hours,
  12 hours).
- **Parking:** after 5 failures it is parked: kept with its last error, and skipped. The feed moves on, so one bad
  event never stops the others. A parked event shows up in an admin count, and can be retried by hand.
- **Order:** events of one subject are handled in `seq` order. Different subjects need no order.

### Disconnect and deletion

| Event | Producer side | Consumer side |
| --- | --- | --- |
| Disconnect from either side | The grant is revoked; the feed and the API return `401` | Stops pulling; marks the link `revoked`; **removes what it imported** through that link (`linked_records`), unless the user chose to keep it |
| Account deleted in one product | Its links are revoked as part of the deletion | The other product sees `401`, marks the link `broken`, and removes imported data the same way |
| An imported record deleted at the source | A `…deleted` event, or it is missing from the next snapshot | The consumer deletes its copy |

### The brief's example, step by step

"The student creates a study schedule in StudyMe. If linked, FocusMe receives it and blocks distractions during the
session. FocusMe records the session. If allowed, StudyMe receives it as completed study activity."

```mermaid
sequenceDiagram
  autonumber
  actor U as Student
  participant SA as StudyMe app
  participant SS as StudyMe server
  participant FS as FocusMe server
  participant FA as FocusMe app (phone)
  U->>SA: creates a learning path with study sessions
  SA->>SS: sync (path_sessions rows)
  Note over FS: link has studyme.schedule.read
  FS->>SS: GET /integration/v1/schedule (ETag)
  SS-->>FS: sessions, as schedule DTOs
  FA->>FS: FocusMe's own sync
  FS-->>FA: planned focus blocks (source studyme)
  Note over FA: offline from here is fine
  FA->>FA: at 17:00 blocks the chosen apps (rules stored on the phone)
  FA->>FA: session ends, writes a focus_session (done, 45 min)
  FA->>FS: sync when online
  Note over SS: link has focusme.sessions.read
  SS->>FS: GET /integration/v1/sessions/events?after=cursor
  FS-->>SS: focus_session.completed (source_ref ps_8d1f0c)
  SS->>SS: inbox check, records study activity, maps it in linked_records
  SS-->>SA: shows up at the app's next sync
```

Each step works without the next: if StudyMe is down, FocusMe still blocks with the plan it already has. If FocusMe
is offline, StudyMe sees the session later. If the link is revoked, both stop at the next call.

## Offline-first in future products

### FocusMe

FocusMe's key job, blocking distractions, must never depend on the network or on FocusMe's server.

```mermaid
flowchart TB
  subgraph PHONE["Android phone"]
    UI["React Native screens"]
    MOD["Kotlin native module<br/>(Expo module)"]
    RS[("Rule store<br/>(native, on the phone)")]
    ENF["Enforcement<br/>(accessibility service or usage checks)"]
    FSV["Focus session<br/>(foreground service)"]
    UC["Usage collector<br/>(usage stats, WorkManager)"]
    RAW[("Raw usage<br/>never leaves the phone")]
    SQ[("SQLite + sync_outbox<br/>(rules, sessions, summaries)")]
    BOOT["Boot receiver"]
    UI --> MOD
    MOD --> RS
    RS --> ENF
    FSV --> ENF
    UC --> RAW
    RAW -->|"daily totals"| SQ
    MOD --> SQ
    BOOT --> FSV
  end
  SQ -->|"sync when online,<br/>summaries only if backup is on"| SRV["FocusMe server"]
```

| Rule | Why |
| --- | --- |
| **Blocking reads only the rule store on the phone.** The native module owns it, so it works when the JavaScript side isn't running. | A blocker that waits for a server or for JS to start can be bypassed by going offline or by a restart. |
| Rules and planned sessions sync like StudyMe's rows. The phone applies the server's copy at the next sync, and keeps using its own copy until then. | Works offline; changes arrive when they can. |
| Sessions are written by the phone that runs them, one row each, never edited afterwards | No conflicts: each session has one writer. |
| **Raw usage** (which app, when, for how long) stays on the phone, pruned after a set time (for example 30 days) | The most sensitive data. A server that never has it can't leak it. |
| Daily summaries, one row per device per day, leave the phone only if the user turns on backup or sync between devices | Per-device rows never conflict: the device that measured a day is the only writer. |
| A boot receiver restores an active session after a restart | A restart mustn't end a session early. |
| Time comes from the phone for enforcement; the server's time is used for sync conflicts (EV-5) | Enforcement must work offline. Conflicts must not depend on a wrong clock. |

### TaskMe

TaskMe can reuse StudyMe's engine as it is: SQLite with outbox triggers on the phone, one sync endpoint, JSON rows.
Tasks are edited more often on more than one device than notes are, so its rows should record a time per field for
the few fields that change independently (title, status, due date), merged field by field. That is a small extension
of the same engine, worth building in TaskMe from the start rather than adding to StudyMe now.

### Conflict policy

| Data | Rule | Exists |
| --- | --- | --- |
| StudyMe notes, cards, decks, paths, reminders | Whole-row last writer wins, by `modifiedAt` | Yes (time clamped: EV-5) |
| StudyMe study events, reviews, quiz attempts | Append-only, unique ids: no conflicts | Yes |
| FocusMe rules and schedules | Last writer wins per rule; the phone keeps enforcing its copy until it syncs | Proposed |
| FocusMe sessions | One writer, the phone that ran it | Proposed |
| FocusMe usage summaries | One writer per device and day; never edited | Proposed |
| TaskMe tasks | Last writer wins per field for title, status and due date; per row for the rest | Proposed |
| Imported records (`linked_records`) | The source product wins. A local copy is replaced, never merged. | Proposed |

## Recommendations

### EV-1: Pull first: snapshots and feeds, no broker

| | |
| --- | --- |
| Why | Few events per user per day, three small products, one maintainer. |
| Problem solved | Products exchange data with permission checks on every read, and no new infrastructure. |
| When | Phase 2c and 2d. |
| Complexity | Low: ordinary endpoints. |
| Impact on StudyMe | New `/integration/v1` endpoints, read only. |
| Alternatives | A message broker (rejected); data-carrying webhooks (avoided). |

### EV-2: Thin events with a version

| | |
| --- | --- |
| Why | An event that carries data keeps the data alive after access is revoked, and bypasses scope checks. |
| Problem solved | The producer's permission checks always apply; revocation works at once. |
| When | With the first feed. |
| Complexity | Low. |
| Impact on StudyMe | None until then. |
| Alternatives | Fat events. Fewer calls, but leaks and harder versioning. |

### EV-3: An outbox only for a concrete need

| | |
| --- | --- |
| Why | Writing events inside StudyMe's sync transaction touches its hottest, most delicate path. |
| Problem solved | Avoids risk until there is a reason for it. |
| When | Level 1, only if snapshots and feeds aren't enough. |
| Complexity | Medium for StudyMe; low for new products that start with it. |
| Impact on StudyMe | `writeChanges` and the MCP store, and one migration (with approval then). |
| Alternatives | Change data capture from Postgres. Heavier, and it couples to tables. |

### EV-4: An inbox, retries and parking on every consumer

| | |
| --- | --- |
| Why | Feeds deliver at least once; failures happen. |
| Problem solved | No duplicates, and one bad event never blocks a feed. |
| When | With the first consumer (StudyMe reading FocusMe sessions, Phase 2d). |
| Complexity | Low. |
| Impact on StudyMe | A new table and a small consumer module. |
| Alternatives | Rely on each handler being naturally idempotent. Fragile. |

### EV-5: Limit how far into the future a device's `modifiedAt` can be

| | |
| --- | --- |
| Why | Limit 1: a phone's wrong clock silently decides conflicts, against other devices and AI apps. |
| Problem solved | A wrong clock can't lock rows or override later edits. |
| When | **Phase 1, if you approve it**: a small, contained server change. |
| Complexity | Low. In `writeChanges`, store `least(modifiedAt, now() + tolerance)` (for example 5 minutes). The device keeps its own time; only the stored copy is limited. Tests cover a clock ahead, a clock behind, and normal edits. |
| Impact on StudyMe | `backend/src/sync/sync.ts` and its tests. Devices need no update. A device whose clock is ahead gets its own row back at the same sync, with the limited time. The app compares a server copy with its own unsent change by time (`applyRemoteChanges` in `mobile/src/data/sync.ts`), and clears what it sent after each request, so it should settle on the server's copy. A test with a device clock hours ahead must show that before the change ships. |
| Alternatives | Server-assigned times (a hybrid logical clock). Better, and a bigger change to the app and the server. Worth it only if field-level merges come to StudyMe. |

### EV-6: Check the fields the server itself reads

| | |
| --- | --- |
| Why | Limit 4: MCP tools, statistics and sweeps read `data` and assume a shape. |
| Problem solved | A malformed row from an old or modified client can't break server features. |
| When | Phase 2 (not a launch blocker). |
| Complexity | Low to medium: per-table zod schemas for the fields the server reads only, allowing unknown fields so old and new apps keep working. |
| Impact on StudyMe | `backend/src/sync/`, and tests with rows from every app schema version. |
| Alternatives | Defensive reading everywhere (partly done today). |

### EV-7: Purge old tombstones (later)

| | |
| --- | --- |
| Why | Limit 5. |
| Problem solved | `synced_rows` stops growing with deleted rows, and new devices download less. |
| When | When `synced_rows` size or first-sync time is measured to be a problem. |
| Complexity | Medium: a device offline for longer than the purge age could bring a deleted row back. It needs a minimum cursor per user, and a full resync for devices older than it. |
| Impact on StudyMe | Sync on both sides. |
| Alternatives | Keep them all (today). Fine for now. |

## Open questions for you

1. EV-5 in Phase 1? It is the one sync change worth making before many students use several devices.
2. When FocusMe exists: should StudyMe's study statistics show focus sessions as study time, or as their own line?
