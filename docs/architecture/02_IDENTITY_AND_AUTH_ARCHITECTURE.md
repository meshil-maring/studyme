# 02 Identity and authentication

Status: today's system is **Verified (code)** and **Verified (live)** where marked. Everything under "Target model"
and later is **Proposed**.

## Summary

- StudyMe's sign-in is Better Auth 1.7.28, running inside the StudyMe server. It is also a full **OAuth 2.1
  authorization server** (with OpenID Connect) for AI apps: dynamic client registration, PKCE, consent, short-lived
  JWT access tokens, refresh tokens and revocation. **Verified (live)**
- **A central identity provider is not needed now.** The recommended model gives each product its own accounts and
  links them through OAuth grants. StudyMe already runs the server side of that mechanism. A product link is an OAuth
  grant from one product to another, with product scopes, made only after the user consents, and revocable from
  either side.
- User ids are never shared across products. Each product keeps its own link records, mapping its user to the other
  product's opaque subject id.
- Nothing about StudyMe's identity has to change before launch. Two small hardening items are optional (ID-5).

## Today

### Sign-in

| | **Verified (code)** unless marked |
| --- | --- |
| Library | Better Auth 1.7.28 with the Drizzle adapter on Postgres (`backend/src/auth/auth.ts`) |
| Methods | Email and password, always on. Google, Microsoft and Facebook each switch on when their keys are set. Production offers Google only. **Verified (live)**: `GET /api/config` answers `{"providers":["google"],"passwordMinLength":12}` |
| Passwords | 12 to 128 characters, common and guessable ones refused, plus a Have I Been Pwned check in production. Only 5 characters of the SHA-1 hash leave the server. |
| Joining sign-ins | A Google sign-in joins an existing verified account with the same email (`trustedProviders: ['google']`). Microsoft and Facebook join only when their sign-in says the email is verified. Email-and-password sign-ups never verify their email, so no other sign-in joins them (`backend/README.md`, "Sign-in providers"). |
| Sessions | Rows in the `session` table, with no cookie cache, so revoking one takes effect at once. Better Auth's default lifetime applies; `auth.ts` sets none. |
| Phone | The Better Auth Expo client keeps the session cookie in the secure store and sends it as a `Cookie` header (`mobile/src/services/auth-client.ts`). |
| Web | Cookies with `credentials: 'include'`. The web app (`studymeai.com`) and the server (`api.studymeai.com`) must share a site for the browser to send them (`mobile/README.md`, "Web app"). |
| Hardening | Better Auth's own routes for profile, password, email, deletion and session changes are closed over HTTP. The account service performs them with its own checks, limits, notices and audit log (`ACCOUNT_SERVICE_PATHS`). |

### Kinds of identity

| Identity | What it is | Signs in by itself | Notes |
| --- | --- | --- | --- |
| Guest | Data on one device, no server account | No | The app works fully offline. At the first sign-in, the guest's data moves into the account (`mobile/src/providers/account.tsx`). |
| Main account | A `user` row with a sign-in method | Yes | Holds the plan. |
| Added user | A `user` row with the stand-in email `<id>@users.studymeai.invalid` and an `account_members` row | No. Reached only by switching on a device where its main account is signed in (`backend/src/members/switch.ts`) | Own notes and history. Shares the main account's plan, AI credits, storage and AI-app daily changes. Can't link a Google sign-in. |
| Admin | A main account whose **verified** email is in `ADMIN_EMAILS` | Yes | Server-rendered `/admin`, with HMAC form tokens tied to the session. |
| AI app | An `oauth_client` row created by dynamic registration | Gets tokens for one user, after consent | Its consent is checked on every MCP request. Disconnecting it deletes the consent and revokes its tokens (`backend/src/mcp/connections.ts`). |

Two meanings of "linking" appear in this package. **Sign-in linking** is Better Auth's "account linking": several
sign-in methods on one StudyMe account. **Product linking** is new: a StudyMe account connected to a FocusMe or
TaskMe account. They are unrelated.

### The OAuth server AI apps use

**Verified (live)** from `/.well-known/oauth-authorization-server/api/auth` and
`/.well-known/oauth-protected-resource/mcp`:

| Property | Value |
| --- | --- |
| Issuer | `https://api.studymeai.com/api/auth` |
| Protected resource | `https://api.studymeai.com/mcp` (RFC 9728 metadata; RFC 8707 `resource` filled in when an app leaves it out, `backend/src/app.ts`) |
| Registration | `/api/auth/oauth2/register`, open to anyone (dynamic client registration, RFC 7591) |
| Scopes | `openid`, `profile`, `email`, `offline_access` only |
| Grants | `authorization_code` with PKCE S256, `refresh_token`, and also `client_credentials` |
| Subject type | `public`: the `sub` claim is StudyMe's internal user id |
| Other | introspection, revocation, userinfo, end-session, back-channel logout, DPoP algorithms advertised |

Two observations matter for the ecosystem:

1. **Permissions are all or nothing.** With only OpenID scopes, a connected AI app may use every tool. The consent
   page shows a fixed list of permissions (`PERMISSIONS` in `backend/src/mcp/connections.ts`).
2. **`client_credentials` is advertised but useless on `/mcp`.** The MCP route refuses a token without a user, and
   requires a consent row for that user and client (`backend/src/mcp/routes.ts`). So this grant gives no access
   today. It is still unneeded surface (ID-5).

## Is a central identity provider needed now?

| Option | How it works | Independent accounts | Outage isolation | Effort now | Verdict |
| --- | --- | --- | --- | --- | --- |
| **A. One shared account for all products** | StudyMe's sign-in becomes the ecosystem account. FocusMe signs in through it. | No: one account by design | No: a StudyMe outage blocks FocusMe sign-in | Medium | **Rejected.** It contradicts the brief's independent accounts. |
| **B. Own accounts per product, linked by OAuth grants** | Each product runs Better Auth for its own users. A link is an OAuth grant with product scopes. | Yes | Yes | **None** before Phase 2 | **Recommended.** |
| **C. B, plus an optional "Continue with StudyMe" sign-in** | FocusMe offers StudyMe as one more sign-in method. It creates a separate FocusMe account and grants no data access. | Yes | Partly: the button fails while StudyMe is down, the other sign-ins still work | Low, later | **Optional add-on** (ID-6). |
| **D. An external identity provider** (Auth0, Clerk, Keycloak, Supabase Auth, Zitadel) | Move every product's sign-in to it. | Configurable | Depends on the vendor | High: migrate working sign-in and the MCP OAuth server | **Rejected.** It replaces a working system for no current need. |

The existing system supports option B incrementally:

1. **Phase 1:** no change.
2. **Phase 2b:** FocusMe's server runs its own Better Auth, with the same library and patterns, in its own schema.
3. **Phase 2c:** StudyMe registers FocusMe as a first-party OAuth client and adds product scopes. FocusMe adds the
   link flow.
4. **Phase 3 and 4:** a product that others read from, for example FocusMe when the StudyMe MCP gateway needs it,
   also turns on Better Auth's OAuth provider plugin, exactly as StudyMe has.

## Target model

**Proposed.**

```mermaid
flowchart LR
  subgraph S["StudyMe"]
    SU["StudyMe accounts"]
    SAS["StudyMe OAuth server<br/>(exists)"]
    SL["StudyMe link records<br/>(outbound grants)"]
  end
  subgraph F["FocusMe"]
    FU["FocusMe accounts"]
    FAS["FocusMe OAuth server<br/>(when others read FocusMe)"]
    FL["FocusMe link records<br/>(outbound grants)"]
  end
  FL -->|"grant: studyme.schedule.read"| SAS
  SL -->|"grant: focusme.sessions.read"| FAS
  SU --- SAS
  FU --- FAS
```

- A **link** is a directed grant: "FocusMe may read this StudyMe account's schedule." A two-way connection is two
  grants, each separately visible and revocable.
- The **consumer** stores the grant: the remote subject id, the scopes and an encrypted refresh token. The
  **producer** keeps it as an ordinary OAuth consent, the same `oauth_consent` row it keeps for AI apps today.
- **No id is shared.** FocusMe stores StudyMe's `sub` as an opaque string and never uses it as its own key.

### Identity mapping: distributed, not central

The brief asks for a central identity mapping. The recommended form is a **distributed link registry**: each product
keeps its own table of outbound links, and its OAuth consents record the inbound ones. Together they answer "which
accounts are linked to what" for every product, without a table that every product writes to.

**Proposed** link record, kept in each product's own schema (see [03](03_DATABASE_ARCHITECTURE.md) for the ER
diagram):

| Field | Meaning |
| --- | --- |
| `id` | The link's own id |
| `user_id` | This product's user |
| `product` | `studyme`, `focusme` or `taskme` |
| `remote_subject` | The other product's `sub`. Opaque, never a foreign key. |
| `scopes` | What this product may do there |
| `refresh_token_enc` | Encrypted at the application level (AES-256-GCM, key from the environment) |
| `status` | `active`, `revoked` (by either side) or `broken` (the token stopped working) |
| `created_at`, `revoked_at`, `last_used_at` | For the user's "Connected products" screen and the audit log |

Constraints: unique `(user_id, product)` and unique `(product, remote_subject)`. One account links to at most one
account of each other product.

A central mapping service would be an extra deployable that every product depends on, which is exactly the coupling
the brief forbids. It becomes worth building only if a single "account centre" across three or more products is
wanted. Even then, it can be built by reading each product's links API, without a shared table.

## Flows

### Signing in to StudyMe on a phone today

**Verified (code)**, simplified.

```mermaid
sequenceDiagram
  autonumber
  actor U as Student
  participant APP as StudyMe app
  participant SS as StudyMe server (Better Auth)
  participant G as Google
  U->>APP: Continue with Google
  APP->>SS: sign-in/social
  SS-->>APP: Google sign-in address
  APP->>G: opens it in a browser tab
  U->>G: picks an account
  G-->>SS: callback with a code
  SS->>SS: finds or makes the user, writes a session row
  SS-->>APP: back to the app (studyme scheme) with the session
  APP->>APP: keeps the cookie in the secure store
  APP->>SS: later requests send it as a Cookie header
```

### Connecting an AI app today

**Verified (code)** and **Verified (live)**.

```mermaid
sequenceDiagram
  autonumber
  actor U as Student
  participant AI as AI app
  participant MCP as StudyMe /mcp
  participant AS as StudyMe OAuth server
  participant PG as /oauth/sign-in and /oauth/consent
  AI->>MCP: request without a token
  MCP-->>AI: 401, WWW-Authenticate points at the metadata
  AI->>AS: reads metadata, registers itself
  AS-->>AI: client_id
  AI->>AS: authorize, with PKCE and resource /mcp
  AS->>PG: sign-in page, then consent page
  U->>PG: signs in, taps Allow
  PG-->>AI: redirect with a code
  AI->>AS: token request with the code and verifier
  AS-->>AI: JWT access token for /mcp, plus a refresh token
  AI->>MCP: tool call with Bearer token
  MCP->>MCP: checks the JWT, the consent and the limits
  MCP-->>AI: result
```

### Linking FocusMe to StudyMe

**Proposed.** FocusMe is a first-party confidential client, registered by hand at StudyMe, not through dynamic
registration. Tokens are audience-bound to StudyMe's integration API.

```mermaid
sequenceDiagram
  autonumber
  actor U as Student
  participant FA as FocusMe app
  participant FS as FocusMe server
  participant SAS as StudyMe OAuth server
  participant SI as StudyMe /integration/v1
  U->>FA: Connect StudyMe
  FA->>FS: start a link
  FS-->>FA: authorize address with PKCE, state and scopes
  FA->>SAS: opens it in a browser tab
  U->>SAS: signs in to StudyMe, reads what FocusMe may see, taps Allow
  SAS-->>FS: redirect to FocusMe's callback with a code
  FS->>SAS: token request with the code, verifier and client secret
  SAS-->>FS: access token for /integration, refresh token, sub
  FS->>FS: collision checks, stores the link, refresh token encrypted
  FS->>SI: GET /schedule with the access token
  SI-->>FS: only what the scopes allow
  FS-->>FA: linked, first schedule ready
```

The reverse grant, "StudyMe may read FocusMe's focus sessions", is the same flow with the roles swapped. The app can
offer both one after the other ("Connect both ways"), but each grant is shown and revoked on its own.

### Disconnecting

**Proposed.**

```mermaid
sequenceDiagram
  autonumber
  actor U as Student
  participant SA as StudyMe app
  participant SS as StudyMe server
  participant FS as FocusMe server
  alt From StudyMe
    U->>SA: Connected products, FocusMe, Disconnect
    SA->>SS: disconnect
    SS->>SS: deletes the consent, revokes the tokens (as for AI apps today)
    FS->>SS: next pull
    SS-->>FS: 401 invalid token
    FS->>FS: link revoked, deletes link-only copies, tells the user
  else From FocusMe
    U->>FS: Disconnect StudyMe (through the FocusMe app)
    FS->>SS: POST /integration/v1/link/disconnect
    SS->>SS: deletes the consent, revokes the tokens
    FS->>FS: deletes the link and link-only copies
  end
```

Revoking a refresh token alone would leave StudyMe's consent row behind, so the disconnect endpoint removes both,
exactly like `POST /api/connections/:clientId/disconnect` does for AI apps today.

### Deleting an account

- **StudyMe account deleted.** Its consents and OAuth tokens go with it, because their foreign keys cascade from
  `user` today (**Verified (code)**, `backend/src/db/auth-schema.ts`). Linked products notice on their next call
  (`401`), mark the link `broken`, and keep their own data.
- **FocusMe account deleted.** FocusMe calls StudyMe's disconnect endpoint for each link before deleting.
- Neither deletion deletes the other product's account or data. The deletion summary says so in one line:
  "Your linked StudyMe account stays. Only the connection is removed."

### "Continue with StudyMe" (optional, later)

**Proposed.** FocusMe adds StudyMe as an OpenID Connect sign-in provider through Better Auth's generic OAuth plugin.
A first sign-in creates a **new FocusMe account** with its own id, holding an `account` row for the StudyMe sign-in.
It asks only for `openid profile email`, so it grants no data access. Data still needs the separate link consent,
which the app can offer right after.

## Scopes

**Proposed.** Format: `<product>.<resource>.<read|write>`. A write scope never implies the read scope; each is
asked for explicitly.

| Scope | Gives | Never includes |
| --- | --- | --- |
| `studyme.schedule.read` | Upcoming learning-path sessions, exams and study reminders: date, time, length, title, and a link that opens in StudyMe | Note or card content, quiz answers |
| `studyme.progress.read` | Daily totals: minutes studied, cards reviewed, path progress | Individual answers, AI chats |
| `focusme.summary.read` | Daily totals: screen time, focus minutes, number of sessions | Per-app names or times |
| `focusme.app_usage.read` | Time per app per day | **Sensitive.** Not asked for by other products. For AI apps only behind an explicit toggle (see [07](07_SECURITY_AND_PRIVACY_ARCHITECTURE.md)). |
| `focusme.sessions.read` | Focus sessions: planned, started, ended, minutes focused, what each was for | |
| `focusme.sessions.write` | Plan a focus session, or log one by hand | Blocking rules |
| `focusme.goals.read` | Goals and how far along they are | |
| `taskme.tasks.read`, `taskme.tasks.write` | Tasks, due dates, status | |
| `taskme.projects.read`, `taskme.projects.write` | Projects | |

**AI apps.** StudyMe's existing AI-app consents keep meaning "everything StudyMe offers", so nothing breaks.
Access for AI apps to **other** products' data is a separate permission per AI app, stored by StudyMe and off by
default, shown on the Connect AI screen (see [05](05_MCP_ARCHITECTURE.md)). This doesn't depend on how each AI client
handles OAuth scopes, which isn't consistent across clients today.

## Tokens

| Token | Where it lives | Lifetime | How it ends |
| --- | --- | --- | --- |
| StudyMe app session (exists) | `session` row; phone secure store or browser cookie | Better Auth default, renewed with use | Sign-out, the Devices screen, a password reset, account deletion |
| AI app access token (exists) | Nowhere: a JWT checked against StudyMe's keys | Short (Better Auth default) | Disconnecting stops it at once: `/mcp` checks the consent on every request |
| AI app refresh token (exists) | `oauth_refresh_token` | Better Auth default | Disconnect revokes it |
| Product link access token (proposed) | Consumer server's memory | Minutes | Expiry |
| Product link refresh token (proposed) | Consumer server's link record, encrypted | Rotated on use, if the library supports it (to check) | Disconnect from either side |

Rules:

- A product's app talks only to its own server. Tokens for another product never reach a device.
- No token is ever logged or written to an audit record. Today's audit logs keep ids and counts only. **Verified (code)**
- Integration tokens are audience-bound (`resource` = `https://api.studymeai.com/integration`), so an MCP token can't
  call the integration API, and an integration token can't call `/mcp`.

## Collisions

| Situation | Behaviour |
| --- | --- |
| The same email in StudyMe and FocusMe, not linked | Two separate accounts. Nothing happens automatically. |
| A FocusMe account links to a StudyMe account | Allowed after the StudyMe sign-in and consent. Signing in proves control, so emails don't need to match. |
| The FocusMe account is already linked to another StudyMe account | Refused: "Disconnect the other StudyMe account first." |
| The StudyMe account is already linked to another FocusMe account | Refused by FocusMe's unique `(product, remote_subject)`: "This StudyMe account is connected to another FocusMe account." |
| An added user in StudyMe | Can't grant links (ID-7). |
| A guest (no account) | Must create an account first. |
| An email changes on either side | Nothing changes. Links follow the subject id, not the email. |
| "Continue with StudyMe" while a FocusMe account has the same email | Joined only if both emails are verified. Otherwise refused, as StudyMe does today for Microsoft and Facebook. |
| One side is down | The other keeps working. Link calls retry later. |

## Deletion and export per product

- Each product deletes its own data and revokes its own outbound grants. StudyMe's deletion already removes files and
  every row through `ON DELETE CASCADE`, then checks every table in tests (`backend/test/account.test.ts`).
  **Verified (code)**
- **Export does not exist yet.** There is no "download my data" in StudyMe. **Verified (code)**: none found. Each
  product should export its own data, plus its link records (which products, since when, which scopes), never
  another product's data. See SEC-6 in [07](07_SECURITY_AND_PRIVACY_ARCHITECTURE.md).

## Recommendations

### ID-1: Keep Better Auth as StudyMe's identity system; no central provider now

| | |
| --- | --- |
| Why | It works, it is tested, it is live, and it already is an OAuth 2.1 server, which is the hard part of linking. |
| Problem solved | It avoids a risky migration before launch and keeps the ecosystem path open. |
| When | Now. This means changing nothing. |
| Complexity | None. |
| Impact on StudyMe | None. |
| Alternatives | Options A, C and D in the table above. |

### ID-2: Each future product has its own accounts, and its app works without one

| | |
| --- | --- |
| Why | Independent products, and FocusMe must work offline. |
| Problem solved | Nobody needs an account, let alone a StudyMe account, to use FocusMe or TaskMe. |
| When | Phase 2b for FocusMe, Phase 3 for TaskMe. |
| Complexity | Low: the same Better Auth setup, in the product's own server and schema. |
| Impact on StudyMe | None. Shared setup code may move into a package (PB-3). |
| Alternatives | A shared account (option A), rejected. |

### ID-3: Link accounts with OAuth 2.1 grants between products

| | |
| --- | --- |
| Why | It is the standard way to share data between accounts with consent, scopes and revocation, and StudyMe already runs it. |
| Problem solved | Explicit authorization, no merged accounts, no shared ids, and revocable from either side. |
| When | Phase 2c. |
| Complexity | Medium: a first-party client registration, product scopes, consent wording per product, an audience check on `/integration/v1`, the link records, and a disconnect endpoint. |
| Impact on StudyMe | New code in `auth/` (client and scopes), a new `integration/` module, and the connections screen listing products. Existing routes and tokens are unchanged. |
| Alternatives | (a) **Matching accounts by email.** Rejected: unsafe, because emails aren't always verified (see "Joining sign-ins"). (b) **A key the user copies between apps.** Rejected: poor UX, and hard to scope and revoke. (c) **A shared user id.** Rejected: couples the products. |

### ID-4: Product scopes, and per-AI-app permissions for other products' data

| | |
| --- | --- |
| Why | Today a connected AI app can use everything. Cross-product data, FocusMe's above all, needs finer control. |
| Problem solved | StudyMe never gets FocusMe's whole history automatically, and each AI app gets only what the user turned on. |
| When | Scopes in Phase 2c, AI-app permissions in Phase 4. |
| Complexity | Medium. |
| Impact on StudyMe | A capability check in the MCP tool wrapper (`backend/src/mcp/tools.ts`), which is already the single place every tool passes through. Existing consents are treated as full StudyMe access. |
| Alternatives | OAuth scopes requested by the AI app itself. Possible later, but clients handle partial consent unevenly today. |

### ID-5: Trim unneeded OAuth surface (optional before launch)

| | |
| --- | --- |
| Why | Registration is open to anyone (it has to be, for ChatGPT and Claude), registered clients are never cleaned up (**Verified (code)**: no clean-up found), and `client_credentials` is advertised (**Verified (live)**). |
| Problem solved | Stops the `oauth_client` table from growing without bound through junk registrations, and removes a grant nothing needs. |
| When | Phase 1 if you approve it; otherwise Phase 2. |
| Complexity | Low: an hourly sweep that removes clients with no consent after, say, 30 days; a tighter rate limit on `/oauth2/register`; turning off `client_credentials` if Better Auth's options allow it (to check). |
| Impact on StudyMe | `backend/src/auth/auth.ts` and one sweep in `backend/src/server.ts`, with tests. |
| Alternatives | Leave it. Acceptable at today's scale, provided the per-IP limit on `/api/auth/*` really counts per IP. It may not: see S-1 and SEC-1 in [07](07_SECURITY_AND_PRIVACY_ARCHITECTURE.md). |

### ID-6: "Continue with StudyMe" in other products (optional, later)

| | |
| --- | --- |
| Why | Convenience for people who already use StudyMe. |
| Problem solved | One less password, without merging accounts. |
| When | After Phase 2c, and only if users ask for it. |
| Complexity | Low to medium. |
| Impact on StudyMe | A client registration only. |
| Alternatives | Without it, people sign up to FocusMe with email or Google, which also works. |

### ID-7: Only main accounts grant product links

| | |
| --- | --- |
| Why | Added users can't sign in by themselves and are often family members. A grant should come from someone who can sign in to both products. |
| Problem solved | Avoids grants nobody can later manage from another device. |
| When | Decide before Phase 2c. |
| Complexity | Low: one check on the consent page for product clients. |
| Impact on StudyMe | `backend/src/mcp/pages.ts` (consent) or the integration consent page. |
| Alternatives | Allow added users. Needs a reason first. Note: whether an added user's switched session can reach today's AI-app consent page in a browser is **Not verified**. The `/oauth` pages have no check for added users (**Verified (code)**). Worth a test before linking ships. |

## Open questions for you

1. Approve ID-5 for Phase 1, or leave it for Phase 2?
2. ID-7: may added users ever link products or connect AI apps?
3. When FocusMe exists, should "Continue with StudyMe" be offered (ID-6)?
