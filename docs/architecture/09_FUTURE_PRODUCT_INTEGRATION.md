# 09 Future product integration

Status: **Proposed.** Neither FocusMe nor TaskMe exists in the repository, and nothing here is to be built without
approval. This is the plan a future builder, a person or an AI agent, starts from.

## Summary

- **A new product is a sibling, not a module of StudyMe.**
  - It has its own app, server, database and accounts.
  - It works fully on its own.
  - It connects to StudyMe only through the same front doors any outside client uses: OAuth grants, the
    integration API and, for AI, the MCP gateway.
- **FocusMe** is the harder one. Its core runs in Kotlin on the phone, and it uses some of Google Play's most
  restricted permissions. Build it local-first (no account needed), and do a policy spike before writing features.
- **TaskMe** is close to StudyMe in shape: offline lists, with sync and reminders. It can reuse StudyMe's engine
  almost as is.
- **Integration starts small:**
  - FocusMe reads StudyMe's schedule.
  - StudyMe reads FocusMe's completed sessions.
  - Each is behind a scope the user grants, and each can be turned off from either side.

## Checklist for adding a product

Every new product goes through the same steps, in this order. Each step names where its design is.

| # | Step | Design |
| --- | --- | --- |
| 1 | Write what it owns: its data, its screens, its rules. Nothing it owns is stored by another product. | [01](01_PRODUCT_BOUNDARIES.md) |
| 2 | Its app works with no account and no network for its core job | [06](06_EVENT_AND_SYNC_ARCHITECTURE.md), "Offline-first in future products" |
| 3 | Its own accounts (Better Auth, like StudyMe) with the OAuth provider on, so other products and AI apps can ask for grants | [02](02_IDENTITY_AND_AUTH_ARCHITECTURE.md), ID-2, ID-3 |
| 4 | Its own database: a Supabase project of its own | [03](03_DATABASE_ARCHITECTURE.md), DB-2 |
| 5 | Its scopes: `<product>.<resource>.<read or write>`, each with plain wording for its consent screen | [02](02_IDENTITY_AND_AUTH_ARCHITECTURE.md), "Scopes" |
| 6 | Its integration API, `/integration/v1`, with OpenAPI and RFC 9457 errors; snapshots with ETags; feeds where needed | [04](04_API_ARCHITECTURE.md), [06](06_EVENT_AND_SYNC_ARCHITECTURE.md) |
| 7 | A "Connected products" screen: link, see scopes, disconnect | [02](02_IDENTITY_AND_AUTH_ARCHITECTURE.md), flows |
| 8 | Deletion that revokes its links; disconnect that removes imported data | [02](02_IDENTITY_AND_AUTH_ARCHITECTURE.md), [06](06_EVENT_AND_SYNC_ARCHITECTURE.md) |
| 9 | Its data inventory, privacy policy, Data safety form and Play listing | [07](07_SECURITY_AND_PRIVACY_ARCHITECTURE.md) |
| 10 | Its MCP tools: a provider in StudyMe's gateway, and optionally its own `/mcp` | [05](05_MCP_ARCHITECTURE.md) |
| 11 | Its deploy: a service, watch paths, secrets of its own | [08](08_DEPLOYMENT_ARCHITECTURE.md) |

## FocusMe

### What it is for

Android-first digital wellbeing for students:

- see screen time;
- plan focus sessions;
- block or limit distracting apps during them;
- set goals.

It must be useful alone, offline and without an account. With StudyMe, it can block distractions during planned
study sessions and give StudyMe the focus time.

### Building blocks

| Part | Built with | Notes |
| --- | --- | --- |
| Screens | React Native with Expo, like StudyMe | Shared UI pieces copied first, then extracted into a package on second use (PB-3) |
| Native layer | Kotlin, as Expo modules, added through config plugins | Expo's prebuild keeps the native projects generated, so upgrades stay manageable |
| Usage collector | `UsageStatsManager`, read on a schedule by WorkManager | Needs the user to grant usage access in system settings. Raw events stay on the phone. |
| Enforcement | Usage checks from a foreground service first; an `AccessibilityService` only if the policy spike says it is allowed and needed | It reads the rule store directly, so it works when JavaScript isn't running |
| Rule store | A small native store (Room or SQLite) owned by the Kotlin module | The JavaScript side reads and writes rules through the module, never around it |
| Focus session | A foreground service with a visible notification and the right service type | Survives the app being swiped away |
| Boot receiver | `RECEIVE_BOOT_COMPLETED` | Restores an active session and schedules after a restart |
| Local data and sync | expo-sqlite with outbox triggers: rules, schedules, sessions, goals, opt-in daily summaries | StudyMe's pattern, with server time for conflicts (EV-5) |
| Server (later) | Hono and Better Auth, like StudyMe | Accounts, backup, sync between devices, integration API |

### How it is built, in steps

| Step | What | Exit |
| --- | --- | --- |
| Policy spike | A throwaway build that uses each permission FocusMe needs, with Play's declarations drafted; a closed test track | Play's answer for each permission, or a decision to drop a feature |
| 2a: local only | Screen time, focus sessions, blocking schedules, goals; no account, no server | Works for a week on a few phones from different makers, including restarts and battery savers |
| 2b: accounts and backup | FocusMe's server: accounts, sync of rules and sessions, opt-in summaries. Shared packages extracted from StudyMe where the second use has arrived. | Two devices stay in step; deletion and export work |
| 2c: reads StudyMe | Link to StudyMe with `studyme.schedule.read`; study sessions become planned focus blocks | Linking, the schedule and disconnecting work from both sides |
| 2d: StudyMe reads FocusMe | StudyMe links with `focusme.sessions.read`; completed sessions show in StudyMe | Imported once, removed on disconnect |

### Risks

| Risk | Why it matters | Response |
| --- | --- | --- |
| Play refuses or restricts a permission | Blocking may need permissions Play reviews strictly (see [07](07_SECURITY_AND_PRIVACY_ARCHITECTURE.md), "FocusMe and Google Play") | The policy spike comes first; design for the least powerful mechanism that works |
| Phone makers stop background work | Battery savers on many Android phones popular in India stop services and scheduled work, beyond standard Doze | Test on several makers. Show the user how to exempt FocusMe. Design so a stopped collector loses accuracy, not data. |
| Blocking is bypassed | A blocker that is easy to switch off is weak; one that is hard to switch off is a policy and trust problem | Aim for "a helpful nudge with friction", not lock-down. No device admin. |
| Sensitive data | Usage data shows habits | Raw on the phone only; summaries opt-in; a separate scope for per-app usage (SEC-8) |
| Kotlin skills | Most of the work is native | Keep the native layer small, with clear interfaces and tests on real devices |

## TaskMe

### What it is for

Tasks, projects and deadlines for students: offline lists, reminders, and simple projects.

### Building blocks

| Part | Built with | Notes |
| --- | --- | --- |
| App | React Native with Expo | Mostly JavaScript; no special permissions beyond notifications |
| Local data and sync | StudyMe's engine, extracted into a package on this second use (or third, after FocusMe) | Field-level conflict times for title, status and due date ([06](06_EVENT_AND_SYNC_ARCHITECTURE.md)) |
| Reminders | Local notifications, like StudyMe's | A push service only if a server-side trigger is needed |
| Server | Hono, Better Auth, Postgres | Accounts, sync, integration API |

### Integration

- **With StudyMe:** exams and path sessions can appear as tasks (`studyme.schedule.read`). A task marked done can
  tick off a StudyMe session, but only through StudyMe's integration API, with a scope StudyMe grants.
- **With FocusMe:** "focus on this task" plans a focus session with `focusme.sessions.write`.

## Integration matrix

Who reads or writes what, with which scope. **Proposed**; the first two rows are the only ones planned for
Phase 2.

| From | To | Scope | Purpose | Phase |
| --- | --- | --- | --- | --- |
| FocusMe | StudyMe | `studyme.schedule.read` | Plan focus blocks around study sessions | 2c |
| StudyMe | FocusMe | `focusme.sessions.read` | Count focus time on the study statistics | 2d |
| StudyMe | FocusMe | `focusme.summary.read` | Show a day's screen time next to study time (if the user wants it) | Later |
| TaskMe | StudyMe | `studyme.schedule.read` | Show exams and sessions as tasks | 3 |
| StudyMe | TaskMe | `taskme.tasks.read` | Show study tasks on StudyMe's calendar | 3 |
| TaskMe | FocusMe | `focusme.sessions.write` | Plan a focus session for a task | 3 |
| FocusMe | TaskMe | `taskme.tasks.read` | Pick a task for a focus session | 3 |
| AI apps | All | Via StudyMe's gateway, with per-AI-app permissions | One connector for the family | 4 |

**No product reads another's raw content** (notes, cards, task notes) through a link. Links carry schedules,
totals and statuses. Content stays where it was written.

## Shared code, extracted on second use

| Candidate package | From | Second use |
| --- | --- | --- |
| Sync engine: device side (`sync_outbox` triggers, push and pull loop) | `mobile/src/data/sync.ts`, `db.ts` | FocusMe 2b |
| Sync engine: server side (`writeChanges`, `lockUser`, `sync`) | `backend/src/sync/` | FocusMe 2b |
| Auth setup (Better Auth with Expo, OAuth provider, JWT) | `backend/src/auth/auth.ts` | FocusMe 2b |
| Rate limiting (`createThrottle`, shared counters when they come) | `backend/src/ai/throttle.ts` | FocusMe 2b |
| MCP framework (wrapper, audit, quota, idempotency) | `backend/src/mcp/` | Phase 4, or a FocusMe `/mcp` |
| Server pages (`page`, `escapeHtml`) | `backend/src/html.ts` | FocusMe 2b |
| UI kit (theme, common components) | `mobile/src/components/` | FocusMe 2a |
| Integration client (OAuth client, retries, idempotency keys) | New | 2c |

A package is extracted when the second product needs it, keeping StudyMe's tests passing at each step. The first
user's code isn't moved in advance.

## Anti-patterns

| Don't | Because |
| --- | --- |
| Read another product's database, even "just for a report" | Couples schemas; bypasses permissions (DB-3) |
| Share user ids as keys across products | Ties deletion and identity together; use the link's opaque subject |
| Put another product's data in events or webhooks | Leaks after revocation; use thin events (EV-2) |
| Let an AI tool connect, disconnect or change permissions | Prompt injection (MCP-6) |
| Make one product's core feature depend on another being up | Each must work alone |
| Build a shared "ecosystem service" before three products need it | One more deployable that everything depends on |
| Copy StudyMe's row shapes into another product | Use the integration API's DTOs; StudyMe's rows are internal |
| Add a push service, broker or analytics SDK "for later" | Infrastructure and data processors are added for a measured need |

## Recommendations

### FP-1: FocusMe starts local-only, after a policy spike

| | |
| --- | --- |
| Why | Play's permission policies are the biggest unknown, and an offline core is required anyway. |
| Problem solved | No server work is wasted if a permission is refused; the core works without accounts. |
| When | Phase 2a. |
| Complexity | Medium: native Kotlin modules, device testing. |
| Impact on StudyMe | None. |
| Alternatives | Server-first. Rejected: blocking must work offline. |

### FP-2: Kotlin owns enforcement; React Native owns screens

| | |
| --- | --- |
| Why | Enforcement must run when the JS runtime isn't loaded, and survive restarts. |
| Problem solved | A blocker that keeps working in the background, offline, after reboot. |
| When | Phase 2a. |
| Complexity | Medium. |
| Impact on StudyMe | None. |
| Alternatives | A fully native app. Loses shared UI and skills. Pure JS enforcement isn't reliable on Android. |

### FP-3: Integrations behind scopes, two at first

| | |
| --- | --- |
| Why | The brief's example needs exactly schedule in, sessions out. |
| Problem solved | A useful link with the least data shared. |
| When | 2c and 2d. |
| Complexity | Medium: OAuth client, link registry, two endpoints, a feed, an importer. |
| Impact on StudyMe | `/integration/v1`, `product_links`, `linked_records`, a Connected products screen; migrations, with approval then. |
| Alternatives | Everything at once. Rejected: scope creep and more consent to explain. |

### FP-4: TaskMe reuses the sync engine, with field-level times

| | |
| --- | --- |
| Why | Tasks are edited on several devices more often than notes. |
| Problem solved | Fewer lost edits, with little new code. |
| When | Phase 3. |
| Complexity | Low to medium. |
| Impact on StudyMe | None, unless StudyMe later adopts field-level times too. |
| Alternatives | CRDTs. Too heavy for tasks. |

## Open questions for you

1. FocusMe's first feature: screen-time insight, focus sessions with blocking, or both?
2. Should FocusMe have any paid plan, and through whose billing? (PB-2: commerce stays per product.)
3. Is TaskMe still wanted after FocusMe, or would StudyMe's Calendar and reminders cover it?
