# 11 Implementation roadmap

Status: **Proposed.** Nothing here has started. Every item that changes code, a schema or a production setting
waits for the owner's explicit approval, item by item. This package changed no code.

## Summary

| Phase | Goal | StudyMe changes | Starts when |
| --- | --- | --- | --- |
| 1 | StudyMe on Google Play | Owner actions, plus a few small code items you approve one by one | Now |
| 1.5 | Hardening after launch | Export, admin second factor, row checks, tests | After launch, as you choose |
| 2a | FocusMe, local only, after a Play policy spike | None | When you decide to build FocusMe |
| 2b | FocusMe accounts and backup | Shared code extracted into packages; behaviour unchanged | After 2a's exit |
| 2c | FocusMe reads StudyMe's schedule | `/integration/v1`, scopes, consent for products | After 2b |
| 2d | StudyMe reads FocusMe's sessions | Outbound links, an importer, two or three tables | After 2c |
| 3 | TaskMe | Small: links | If still wanted |
| 4 | Ecosystem MCP | Provider framework, AI-app permissions | After at least one linked product is live |

Each phase ends with exit criteria, and none needs a rewrite of what came before.

## Phase 1: launch StudyMe on Google Play

### 1a. Owner actions (no code)

From [10](10_ARCHITECTURE_GAP_ANALYSIS.md), section A, in a sensible order:

1. **AI capacity (A1).** Buy past OpenRouter's US$10 threshold, or choose a paid model with a budget; choose a
   fallback model.
2. **Package id (A2).** Decide the permanent id before the first upload.
3. **Play Console account (A12).** Then decide: launch Free with plans given by hand, or wait for billing.
4. **Target audience (A11)** with the lawyer, since it shapes the ads setup and consent.
5. **Privacy policy and terms (A4)**, with the lawyer, published at a public address.
6. **AdMob (A3):** account, real app id and ad unit ids. Then a new native build.
7. **Railway (A8):** Wait for CI on, Healthcheck Path `/health`, `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=200`.
8. **Log check (A7):** search Railway's log for "Rate limiting could not determine a client IP".
9. **Backups and monitoring (A9):** confirm Supabase backups, try one restore, add an uptime alert.
10. **Network route (A13):** `/cdn-cgi/trace` from a few students' networks.
11. **Data safety form (A6)**, from the data inventory.

### 1b. Small code items, each for your approval

No migrations. Each is small, keeps every existing API, and comes with tests.

| # | Item | What changes | Complexity | Ref |
| --- | --- | --- | --- | --- |
| 1 | Sign-in limits per caller (only if the log check finds the warning) | `backend/src/auth/auth.ts`, a test; possibly a Railway or Cloudflare setting | Low | SEC-1 |
| 2 | Public deletion request page | A page and an endpoint under `/account` that email the existing confirmation link; tests | Low | SEC-4 |
| 3 | Links to the terms and policy at sign-up and in settings, once they exist | The two `PLACEHOLDER (Gate 4, legal)` places in the app | Low | A4 |
| 4 | `npm run update:production` | One line in `mobile/package.json` | Very low | DEP-3 |
| 5 | Limit how far ahead a device's time can be in sync | `backend/src/sync/sync.ts` and tests, including a device clock hours ahead | Low | EV-5 |
| 6 | The app sends its version | The app's fetch helpers, one server middleware; ships by over-the-air update | Low | API-5 |
| 7 | Snapshot test of the MCP tool list | Tests only | Low | MCP-2 |
| 8 | Consent page shows where the sign-in goes back to | `backend/src/mcp/pages.ts`, tests | Low | SEC-2 |
| 9 | Clean up unused OAuth clients; turn off `client_credentials` if Better Auth allows | A sweep, `auth.ts`, tests | Low | ID-5 |
| 10 | A fallback text model, if you choose one in 1a | `backend/src/ai/model.ts`, `env.ts`, tests | Low to medium | A1 |
| 11 | Fix documentation drift D1 to D6 | Docs only | Very low | [10](10_ARCHITECTURE_GAP_ANALYSIS.md), D |

Items 1 to 4 matter for the launch. Items 5 to 11 can come before or just after it.

### Not in Phase 1

- Renaming anything: tables, routes, MCP tools, the `public` schema.
- New tables for the ecosystem.
- A central identity provider.
- Event infrastructure: outbox, feeds, webhooks.
- Shared packages.
- The MCP provider framework.
- Any FocusMe or TaskMe code.

### Exit criteria

- StudyMe is on Play's production track, with the policy, terms, Data safety form and a deletion page.
- Wait for CI, the health check and draining are on; a backup restore has been tried; the uptime alert has fired
  once in a test.
- A week of real students with AI requests within capacity, and no sign-in or sync incident.

## Phase 1.5: hardening after launch

Optional, in any order you choose.

| Item | Ref | Note |
| --- | --- | --- |
| Data export | SEC-6 | May need a small table for export jobs: a migration, for approval |
| A second factor for admins | SEC-7 | |
| "Allow changes" switch per AI app | MCP-8 | One small migration, for approval |
| Check the row fields the server reads | EV-6 | |
| A test that the MCP store's rows fit the app's tables | [10](10_ARCHITECTURE_GAP_ANALYSIS.md), C6 | |
| A few device end-to-end flows | [10](10_ARCHITECTURE_GAP_ANALYSIS.md), C11 | Before FocusMe's native work |
| Switch on Play billing | `backend/docs/billing-design.md` | Already built on the server; the app's Buy buttons aren't |

## Phase 2: FocusMe

### 2a. Local only, after a policy spike

- **Policy spike first:**
  - a throwaway build with each permission;
  - Play's declarations drafted;
  - a closed test track;
  - Play's answer recorded.
- **Then the app:** screen time, focus sessions, blocking schedules, goals. No account, no server.
- **StudyMe:** untouched.
- **Exit:** a week on several phones from different makers, through restarts and battery savers; Play accepts the
  permissions on a closed track.

### 2b. Accounts and backup

- FocusMe's server: Better Auth, sync, backup of rules and sessions, opt-in summaries, deletion and export.
- Shared packages extracted from StudyMe where FocusMe is their second user. StudyMe's tests pass after each
  extraction, and StudyMe's behaviour doesn't change.
- **Exit:** two devices stay in step; deletion and export work.

### 2c. FocusMe reads StudyMe's schedule

- **StudyMe:**
  - `/integration/v1/me` and `/schedule`, with OpenAPI and RFC 9457 errors (API-2, API-6);
  - the `studyme.schedule.read` scope (ID-4);
  - a consent page for product clients, with a main-accounts-only rule (ID-7).
- **FocusMe:** an OAuth client, a link record, planned focus blocks from the schedule.
- **Both:** Connected products screens.
- **Exit:**
  - Linking, reading and disconnecting work from either side.
  - Revocation stops reads at the next call.
  - FocusMe still blocks with no network, using the plan it already has.

### 2d. StudyMe reads FocusMe's sessions

- **StudyMe:**
  - an outbound OAuth client (ID-3);
  - `product_links`, `linked_records` and `integration_inbox` (migrations, for approval then);
  - an importer with retries and parking (EV-4).
- **FocusMe:** a sessions feed (EV-1) with the `focusme.sessions.read` scope.
- **Exit:** each session is imported once; nothing from before the link is read unless the user asks; disconnecting
  removes what was imported.

## Phase 3: TaskMe

- TaskMe's app and server, with the shared packages and field-level conflict times (FP-4).
- One integration first, chosen from the matrix in [09](09_FUTURE_PRODUCT_INTEGRATION.md).
- **Exit:** works alone; one integration works both ways with revocation.

## Phase 4: the Ecosystem MCP

- The provider framework in the existing `/mcp` (MCP-3), with today's tools unchanged and the tool-list snapshot
  test as a guard.
- Capability checks and `integration_permissions` (MCP-4); toggles on the Connect AI screen.
- `focusme_*` and `taskme_*` providers through integration APIs only (MCP-5); `ecosystem_*` read-only tools (MCP-6,
  MCP-7).
- **Exit:**
  - An AI app sees another product's tools only after the user allows them, for that app.
  - Disconnecting or turning a permission off works at the next request.
  - Every existing tool and consent still works.

## Dependencies

```mermaid
flowchart TB
  P1A["1a: owner actions"] --> L["Launch on Play"]
  P1B["1b: small code items<br/>(each approved)"] --> L
  L --> P15["1.5: hardening (optional)"]
  L --> D1{"Build FocusMe?"}
  D1 -- yes --> SP["Policy spike"]
  SP --> P2A["2a: FocusMe local"]
  P2A --> P2B["2b: FocusMe accounts,<br/>shared packages"]
  P2B --> P2C["2c: FocusMe reads<br/>StudyMe's schedule"]
  P2C --> P2D["2d: StudyMe reads<br/>FocusMe's sessions"]
  P2B --> P3["3: TaskMe"]
  P2D --> P4["4: Ecosystem MCP"]
  P3 --> P4
  EV5["EV-5: sync time limit"] --> P2D
  MCP2["MCP-2: tool snapshot test"] --> P4
```

## Decision points

| When | Decision | Options | Recommended |
| --- | --- | --- | --- |
| Before the first Play upload | Package id | Keep `com.revisionflashcards.app`, or choose a StudyMe id | A StudyMe id, since the name is permanent |
| Before launch | AI model and budget | Free model with bought credits; a paid model with a budget | A paid model with a budget and a fallback, if the budget allows |
| Before launch | Target audience | 13+, 18+, or including children | With the lawyer |
| Months after launch | Billing | Switch on when Play Console is ready | When the first students would pay |
| Before Phase 2 | Build FocusMe at all, and when | On StudyMe's traction | After StudyMe's launch has settled |
| Before 2a | FocusMe's first feature | Screen-time insight; focus sessions with blocking; both | Focus sessions with blocking: the one the StudyMe link uses |
| Before 2b | One repository or one per product | | One repository (DEP-7) |
| Before 2c | May added users grant links? | Yes; main accounts only | Main accounts only (ID-7) |
| Before 2d | How focus time shows in StudyMe | As study time; as its own line | Its own line |
| Before Phase 3 | TaskMe still wanted? | | Decide on evidence from StudyMe's calendar use |
| Before Phase 4 | Gateway in StudyMe, or one MCP per product | | The gateway, with an optional per-product endpoint |

## Approval gates

Nothing is changed without an explicit yes:

- **Each Phase 1b item**, one by one.
- **Each migration**, named, with its SQL shown before it is written.
- **Each new data processor or SDK.** Its data inventory row comes first.
- **Each new deployable** (a service, a worker, a database).
- **Each production setting change**, even ones only the owner can make. This package lists them; it doesn't make
  them.
