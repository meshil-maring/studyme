# 05 MCP architecture

Status: "Today" is **Verified (code)** (`backend/src/mcp/`) and **Verified (live)** (`/health` lists the tools).
Everything from "Target: the StudyMe Ecosystem MCP" onward is **Proposed**. **No FocusMe or TaskMe tool is to be
built now.**

## Summary

- StudyMe's MCP server is at `https://api.studymeai.com/mcp`. It uses Streamable HTTP, stateless with JSON
  responses, and creates a fresh MCP server for each request. It offers 43 tools: 13 that read and 30 that change
  something.
- Every call passes one wrapper that writes the audit log, applies the plan's daily changes, honours
  `idempotency_key`, gives back the count when a change fails, and mends LaTeX. Tools work through StudyMe's own
  service modules, and their writes go through the same sync path as a device's.
- What's missing for an ecosystem: permissions are all or nothing per AI app, tools have no versions, and there is
  no way to plug in another product's tools.
- **The Ecosystem MCP grows out of `/mcp`.** It keeps every existing tool name and consent, adds a *tool provider*
  mechanism (one provider per product), shows another product's tools only to users who linked it and allowed it,
  and reaches those products only through their integration APIs. Consent changes happen only in the apps, never
  through a tool.

## Today

### The request pipeline

```mermaid
flowchart TB
  A["AI app: POST /mcp"] --> B["body size limit"]
  B --> C{"requireMcpAuth:<br/>JWT valid, audience /mcp?"}
  C -- no --> C1["401 + WWW-Authenticate<br/>(points at the metadata)"]
  C -- yes --> D{"token has a user,<br/>client not disabled,<br/>consent still there?"}
  D -- no --> D1["401: this app was disconnected"]
  D -- yes --> E{"per-minute limits:<br/>requests, changes"}
  E -- over --> E1["429 + Retry-After<br/>(logged as refused)"]
  E -- ok --> F["new McpServer for this user<br/>(43 tools through the wrapper)"]
  F --> G{"tool reads or changes?"}
  G -- reads --> H["run, then audit"]
  G -- changes --> I["idempotency_key claim<br/>plan, daily count<br/>mend LaTeX, run<br/>give back on failure<br/>keep the answer, audit"]
  H --> J["services: store, edits, parts, tabs,<br/>note-images, paths, reminders, stats"]
  I --> J
  J --> K["writeChanges under the user's lock<br/>synced_rows"]
  K --> L["the student's devices,<br/>on their next sync"]
```

Sources: `backend/src/mcp/routes.ts` (authentication, consent, limits), `backend/src/mcp/tools.ts` (the wrapper
and tools), `backend/src/mcp/quota.ts` (reads, daily counts, idempotency) and `backend/src/mcp/audit.ts`.

### Tools

| Group | Read | Change |
| --- | --- | --- |
| Study statistics | `get_study_stats` | |
| Decks and cards | `list_decks`, `get_deck` | `create_deck`, `add_cards`, `update_deck`, `delete_deck`, `update_cards`, `move_cards`, `delete_cards` |
| Folders and notes | `list_folders`, `list_notes`, `get_note`, `get_note_part` | `create_note`, `update_note`, `edit_note_part`, `move_notes`, `delete_notes`, `rename_folder`, `move_folder`, `delete_folder`, `add_good_to_know` |
| Note tabs | | `add_note_tab`, `update_note_tab`, `delete_note_tabs` |
| Images | `list_note_attachments` | `upload_image`, `attach_image_to_note`, `create_note_with_images`, `remove_note_attachment` |
| Learning paths | `get_user_learning_preferences`, `generate_learning_path`, `preview_learning_path`, `get_learning_progress` | `create_learning_path`, `create_learning_schedule`, `create_learning_exercises`, `update_learning_path` |
| Calendar | `list_reminders` | `add_reminders`, `update_reminders`, `delete_reminders` |

`generate_learning_path` and `preview_learning_path` keep a draft on the server (`mcp_path_drafts`), but nothing
reaches the student's account until they approve. That is why they count as reads.

### What the wrapper guarantees

| Property | How | Where |
| --- | --- | --- |
| The user comes only from the token | `sub` of the verified JWT; tools never take a user id argument | `routes.ts`, and the comment at the top of `path-tools.ts` |
| Reads and changes are told apart safely | An allowlist of read tools; **any other tool counts as a change**, so a new tool is limited until someone marks it as a read | `READ_TOOLS` in `quota.ts` |
| Audit | Every call: user, AI app, tool, status, duration, and the ids and counts from the result, **never the student's text**. Kept `MCP_AUDIT_DAYS` (90). | `audit.ts` |
| Daily changes per plan | Counted before the change runs, so two at once can't both take the last one, and given back when it fails. Free 10, Starter 50, no daily limit from Plus up; a very busy day is flagged, never blocked. | `quota.ts`, `plan_versions.mcp_writes_per_day` |
| Retries | `idempotency_key` on every changing tool, kept a day. The same key with other arguments is refused. | `quota.ts`, `mcp_idempotency` |
| Feature locks | New learning paths and Memories need a plan that has them | `backend/src/plans/features.ts` |
| Input validation | zod schemas with lengths and counts on every argument | `tools.ts` and the other tool files |
| Hints for the AI app | `readOnlyHint`, `destructiveHint` (also for overwrites, so apps ask first), `idempotentHint`, `openWorldHint` | `tools.ts` |
| Errors the AI can act on | A tool's own problem (an unknown id, a used-up day) comes back as an `isError` result in plain words; anything else is a JSON-RPC error | `run()` in `tools.ts` |
| Revocation at once | Disconnecting deletes the consent and revokes the tokens; the next request is refused even with an unexpired token | `connections.ts`, `routes.ts` |
| The student sees activity | The Connect AI screen lists each app, when it connected, when it was last used, and the last 20 calls | `GET /api/connections` |

### Assessment against the brief

| Brief's requirement | Today |
| --- | --- |
| Secure authentication, OAuth authorization | Yes: OAuth 2.1, PKCE, dynamic registration, JWTs bound to the `/mcp` resource |
| User-specific permissions | **Partly.** One consent per AI app gives all tools. The fixed permission text is the same for everyone. |
| Tool-level authorization | **Partly.** Plan feature locks and the read/change split, but no permission per tool or per AI app |
| Read/write separation | **Partly.** Classified and limited separately, but the user can't make an app read-only |
| Audit logging | Yes, without content |
| Rate limiting | Yes: per minute in memory, per day in Postgres |
| Tool versioning | **No.** Names are stable in practice; there is no policy or check. |
| Input validation, error handling | Yes |
| Tenant and user isolation | Yes: the user comes only from the token, and every query is per user |
| Calls services, not tables | **Mostly.** Tools call service modules (`store.ts`, `edits.ts`, `paths/service.ts`, `reminders.ts`), which write through sync's `writeChanges`. Those modules build the app's row shapes themselves, which is acceptable inside StudyMe. Other products must never do it (MCP-5). |

## Target: the StudyMe Ecosystem MCP

**Proposed.**

### Shape

```mermaid
flowchart TB
  AI["AI app"] -->|"OAuth bearer, /mcp"| GW
  subgraph GW["StudyMe server: /mcp gateway"]
    AUTH["token, consent,<br/>per-minute limits"]
    POL["policy: AI-app permissions,<br/>plan, daily changes"]
    REG["provider registry:<br/>which providers this user can use now"]
    WR["tool wrapper (exists):<br/>audit, idempotency, give-back"]
    AUTH --> POL --> REG --> WR
  end
  WR --> P1["studyme provider<br/>(StudyMe's own services, in process)"]
  WR --> P2["focusme provider<br/>(adapter)"]
  WR --> P3["taskme provider<br/>(adapter)"]
  WR --> P4["ecosystem provider<br/>(StudyMe's link records, read only)"]
  P2 -->|"HTTPS /integration/v1,<br/>token from the product link"| F["FocusMe server"]
  P3 -->|"HTTPS /integration/v1,<br/>token from the product link"| T["TaskMe server"]
```

### Tool providers

The extension mechanism is a small interface. Each product contributes one provider; the gateway decides per request
which providers to load. **A design sketch, not code to add now.**

```ts
type Access = 'read' | 'write';

interface ToolSpec {
  name: string;                 // 'focusme_get_focus_sessions'
  title: string;
  description: string;
  inputSchema: Record<string, z.ZodType>;
  access: Access;               // drives the daily count, idempotency_key and the audit status
  capability: string;           // 'focusme.sessions.read': checked against the AI app's permissions
  annotations: ToolAnnotations; // readOnlyHint, destructiveHint, ...
  handler: (args: unknown, ctx: CallContext) => Promise<unknown>;
}

interface ToolProvider {
  namespace: 'studyme' | 'focusme' | 'taskme' | 'ecosystem';
  version: string;              // the provider's tool-set version, for /health and the audit
  /** Whether this user can use it now: linked, allowed for this AI app. */
  available(ctx: CallerContext): Promise<boolean>;
  tools(ctx: CallerContext): ToolSpec[];
}
```

Today's `createMcpServer` already does what the gateway needs: it wraps `registerTool` once, so every tool passes
the same checks. The studyme provider would be today's tools, unchanged. The refactor happens when the first
non-StudyMe tool arrives (MCP-3), not before.

### Names and namespaces

| Namespace | Tool names | Why |
| --- | --- | --- |
| studyme | **Unchanged**: `list_decks`, `create_note`, … | Renaming breaks saved prompts, client allowlists and anything that matches names. No prefix means StudyMe. |
| focusme | `focusme_<verb>_<thing>` | Clear in long tool lists |
| taskme | `taskme_<verb>_<thing>` | |
| ecosystem | `ecosystem_<verb>_<thing>` | |

The prefix uses an underscore, not a dot. Some AI platforms accept only letters, digits, underscores and hyphens in
tool names, so `focusme.get_focus_sessions` may be refused or rewritten by a client.

**Only usable tools are listed.** A user who hasn't linked FocusMe, or hasn't allowed this AI app to use it, sees no
`focusme_*` tools. This keeps the list short, which helps the AI pick well, and reveals nothing about products the
user doesn't use. The list is computed per request, since the server is stateless. Some AI apps may only refresh their
tool list when a new conversation starts, so the app's linking screen should say: "Start a new chat to use FocusMe in
your AI app."

### Authorization, layer by layer

| Layer | Question | Where | Exists |
| --- | --- | --- | --- |
| 1. Token | Is this a valid StudyMe JWT for `/mcp`? | `requireMcpAuth` | Yes |
| 2. Consent | Does the user still allow this AI app? | `stillAllowed` | Yes |
| 3. Plan and limits | Per-minute limits, daily changes, feature locks | `routes.ts`, `quota.ts`, `features.ts` | Yes |
| 4. AI-app permission | Has the user allowed **this** AI app to use **this** capability? | `integration_permissions` (StudyMe) | Proposed |
| 5. Product link | Does StudyMe hold a grant to that product with that scope? | `product_links` (StudyMe) | Proposed |
| 6. Owning product | Does FocusMe itself accept it (its own limits and rules)? | FocusMe's `/integration/v1` | Proposed |

**AI-app permissions (layer 4):**

- StudyMe tools: existing consents keep full access, so nothing changes for anyone already connected. **Optional:**
  an "Allow changes" switch per AI app on the Connect AI screen. Off means read-only, enforced by the existing
  read/change split (MCP-8).
- Other products: **off by default**, per AI app, per product, for example "Let Claude see your FocusMe focus
  sessions". FocusMe's per-app usage is a separate switch, worded plainly ("which apps you used, and for how long").

### Ecosystem tools

| Tool | Access | What it does |
| --- | --- | --- |
| `ecosystem_get_connected_products` | read | Which products this account is linked to, since when, with which scopes, and which of them this AI app may use |
| `ecosystem_get_integration_permissions` | read | What this AI app may use, product by product |
| `ecosystem_get_connect_link` | read | A link that opens StudyMe's Connected products screen, where the user connects or disconnects |

**No tool connects, disconnects or changes permissions.** The brief's `connect_product`, `disconnect_product` and
`update_integration_permissions` become screens in the apps. A note, a web page or a shared document can contain text
written to steer an AI (prompt injection). If a tool could change access, such text could make an AI grant access to
data or remove it. Consent must come from the user's own hand, on a screen of the product that holds the data. MCP's
"elicitation" (the server asking the user through the AI app) is also mediated by the AI app, so it isn't used for
grants either.

### The brief's proposed tools, mapped

| Brief's tool | Recommendation | Access | Scope or capability | Phase |
| --- | --- | --- | --- | --- |
| `get_study_schedule` | Already covered: `list_reminders` with `from`/`to`, and the upcoming sessions in `get_learning_progress`. A combined read tool is optional later. | read | StudyMe access | exists |
| `get_learning_path` | Already covered: `get_learning_progress` with `path_id` | read | StudyMe access | exists |
| `get_study_progress` | Already covered: `get_study_stats` and `get_learning_progress` | read | StudyMe access | exists |
| `update_study_progress` | **Not as "set progress".** StudyMe measures progress from study activity (mastery isn't completion). If needed, a `log_study_activity` tool records evidence instead. Plans change with `update_learning_path`; days are ticked off with `update_reminders` (`done_on`). | write | StudyMe access | only if needed |
| `get_screen_time_summary` | `focusme_get_screen_time_summary`: daily totals; the per-app breakdown only with its own permission | read | `focusme.summary.read`, `focusme.app_usage.read` | 4 |
| `get_focus_sessions` | `focusme_get_focus_sessions` | read | `focusme.sessions.read` | 4 |
| `start_focus_session` | `focusme_plan_focus_session`: the server can only plan one. The phone starts it at its next sync, or at once only if FocusMe has a push channel. | write | `focusme.sessions.write` | 4 |
| `complete_focus_session` | `focusme_log_focus_session`: the phone that ran a session records its completion. Through AI, only a manual entry, marked as such. | write | `focusme.sessions.write` | 4 |
| `get_focus_goals` | `focusme_get_focus_goals` | read | `focusme.goals.read` | 4 |
| `create_task`, `update_task` | `taskme_create_task`, `taskme_update_task` | write | `taskme.tasks.write` | 4 |
| `get_tasks`, `get_deadlines` | `taskme_get_tasks`, `taskme_get_deadlines` | read | `taskme.tasks.read` | 4 |
| `create_project` | `taskme_create_project` | write | `taskme.projects.write` | 4 |
| `get_connected_products` | `ecosystem_get_connected_products` | read | StudyMe access | 4 |
| `connect_product` | `ecosystem_get_connect_link`, a link only | read | StudyMe access | 4 |
| `disconnect_product`, `update_integration_permissions` | Screens in the apps, not tools | n/a | n/a | 2c, 4 |
| `get_integration_permissions` | `ecosystem_get_integration_permissions` | read | StudyMe access | 4 |

### Rules for remote providers

1. Call only the owning product's `/integration/v1`, with the access token from that user's product link, refreshed
   from the stored refresh token. Never a database connection: with DB-2 the gateway has no credentials for another
   product's database anyway.
2. Time out after 10 seconds. Retry a read once. Send every write with an `Idempotency-Key`: the MCP call's
   `idempotency_key` when there is one, else a key made for the call.
3. Turn answers into plain tool errors the AI can relay:
   - `401`: "Your FocusMe connection needs renewing. Open StudyMe, Connected products."
   - `403`: name the missing permission.
   - `429`: pass on `Retry-After`.
   - A timeout or a `5xx`: "FocusMe isn't reachable right now. Your StudyMe tools still work."
4. Keep another product's data only for the length of the request.
5. Send `X-Request-Id` and the AI app's client id, so the owning product's audit log can say "through StudyMe's AI
   gateway, for ChatGPT".

### Tool versioning

- **Additive only:** new optional arguments, new result fields, new tools.
- **Never** rename a tool, remove an argument, or change what an argument or result means.
- A breaking change is a new tool (`…_v2`), served alongside the old one. The old one's description starts with
  "Deprecated: use … instead", and it is removed once `mcp_audit_log` shows it unused for an agreed time.
- `serverInfo.version` (today `1.0.0`): minor for additions, major for removals.
- **A snapshot test of the tool list** (names, input schemas, annotations) fails CI on any change, so every change is
  a deliberate one (MCP-2).

### Audit, limits and failures

- **Audit:** prefixed tool names already say which product a call was for, so `mcp_audit_log` needs no new column.
  Remote calls add the remote status to `detail`, as ids and counts only. The owning product keeps its own audit of
  what the gateway asked.
- **Limits:** the gateway keeps its limits per user. Each product limits gateway calls per link. StudyMe's daily
  changes per plan count StudyMe tools only. Other products' writes follow those products' own limits.
- **Partial failure:** a product being down affects only its own tools. StudyMe's tools and the other providers keep
  working.

### What existing users and AI apps can rely on

1. The address `/mcp` stays.
2. The OAuth metadata, dynamic registration, scopes and every existing consent keep working.
3. The 43 tool names, their arguments and their result fields keep their meaning.
4. Existing connections keep full StudyMe access until the user changes it.
5. The server instructions only gain sentences.
6. `/health` keeps listing the tools.

### Optional: an MCP endpoint per product

Someone who uses FocusMe without StudyMe can't use the StudyMe gateway. If AI access matters for them, FocusMe can
serve its own `/mcp` with only `focusme_*` tools, built with the same framework once it is a package (PB-3). Most
people will connect only one of the two.

### Watch items

- Newer revisions of the MCP authorization spec describe Client ID Metadata Documents (a URL as the client's
  identity) alongside dynamic client registration. Before changing anything, check what ChatGPT and Claude actually
  use, and what Better Auth supports.
- MCP's structured tool output (`outputSchema` with `structuredContent`) would make results typed. It is optional for
  new tools, and today's text-JSON results keep working.

## Recommendations

### MCP-1: Keep `/mcp`, every tool name and every consent

| | |
| --- | --- |
| Why | Connected AI apps and users' habits depend on them. |
| Problem solved | No breakage while the ecosystem grows. |
| When | Always. |
| Complexity | None. |
| Impact on StudyMe | None. |
| Alternatives | Prefix every StudyMe tool with `studyme_`. Rejected: breaks name matching for no gain. |

### MCP-2: A snapshot test of the tool list

| | |
| --- | --- |
| Why | Nothing today stops a refactor from quietly changing a tool's schema. |
| Problem solved | Every change to what AI apps see becomes deliberate and reviewed. |
| When | Phase 1 if you approve it (tests only, no behaviour change); otherwise early Phase 2. |
| Complexity | Low: list the tools through the MCP client the tests already use (`backend/test/mcp-client.ts`) and compare with a stored file. |
| Impact on StudyMe | One test and one snapshot file. |
| Alternatives | A review checklist. Easy to forget. |

### MCP-3: Turn the wrapper into a provider framework when the first other product's tool arrives

| | |
| --- | --- |
| Why | It is the extension mechanism the brief asks for. |
| Problem solved | New products plug in without touching StudyMe's tools. |
| When | Phase 4. |
| Complexity | Medium: a refactor of registration in `tools.ts`. Behaviour must stay identical, which the existing MCP tests and MCP-2 check. |
| Impact on StudyMe | `backend/src/mcp/tools.ts` and `routes.ts`. |
| Alternatives | One MCP server per product with no gateway. Simpler, but no single connector. It remains available as the optional per-product endpoint. |

### MCP-4: Capability checks and per-AI-app permissions

| | |
| --- | --- |
| Why | Cross-product data, FocusMe's above all, must not reach an AI app without the user's specific say-so. |
| Problem solved | StudyMe never gets FocusMe's whole history automatically; each AI app gets only what was allowed. |
| When | Phase 4, with the first remote provider. |
| Complexity | Medium: the `integration_permissions` table, toggles on the Connect AI screen, a check in the wrapper. |
| Impact on StudyMe | The wrapper, the connections API and screen, and one migration (with your approval when the time comes). |
| Alternatives | OAuth scopes chosen by the AI app. Possible later; client support for partial consent varies. |

### MCP-5: Remote providers use integration APIs only

| | |
| --- | --- |
| Why | MCP is an interface, not a back door. |
| Problem solved | Each product keeps its rules, limits and audit for everything done to its data. |
| When | Phase 4. |
| Complexity | Low to medium per product adapter. |
| Impact on StudyMe | New adapter files only. |
| Alternatives | Direct database reads. Rejected (DB-3), and impossible with DB-2. |

### MCP-6: Consent changes only in the apps

| | |
| --- | --- |
| Why | Prompt injection can steer an AI; it can't tap a button in StudyMe. |
| Problem solved | No AI-mediated grants or revocations. |
| When | Phase 4: the ecosystem tools ship read-only. |
| Complexity | Low. |
| Impact on StudyMe | None now. |
| Alternatives | Tools with confirmations. Rejected for grants. |

### MCP-7: `<product>_` prefixes for new namespaces

| | |
| --- | --- |
| Why | Long tool lists need clear names, and some clients refuse dots. |
| Problem solved | Readable lists, compatible everywhere. |
| When | Phase 4. |
| Complexity | None. |
| Impact on StudyMe | None. |
| Alternatives | Dots (`focusme.get_focus_sessions`). Rejected for compatibility. |

### MCP-8: An "Allow changes" switch per AI app (optional)

| | |
| --- | --- |
| Why | The brief asks for read/write separation, and some students will want an AI that only reads. |
| Problem solved | A read-only connection, using the read/change split that already exists. |
| When | Any time after launch; it is independent of the ecosystem. |
| Complexity | Low: a stored flag per user and AI app, checked in the wrapper's change path, plus a switch on the Connect AI screen. |
| Impact on StudyMe | The wrapper, the connections API and screen, and one small migration. |
| Alternatives | Rely on AI apps asking before destructive tools. They often do, but it isn't enforced. |

## Open questions for you

1. MCP-2 in Phase 1? It is tests only.
2. MCP-8: worth adding soon after launch?
3. Should FocusMe-only users ever get AI access (a FocusMe `/mcp`)?
