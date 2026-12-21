# 07 Security and privacy architecture

Status: findings marked **Verified (code)** were read in the source on 2026-12-21. Production settings (headers,
dashboards, provider accounts) were not accessible and are marked **Not verified**. Data-handling facts also draw on
`backend/docs/legal/data-inventory.md`, which records what the code does with personal data, checked again here
where it matters. **This is not legal advice.** The privacy policy, the terms and the legal points below need the
owner and a lawyer.

## Summary

- StudyMe's security basics are sound:
  - The user always comes from the session or token, never from a request's fields.
  - Every query is scoped to one user.
  - Supabase's public APIs are locked down.
  - The MCP audit log keeps no content.
  - Disconnecting an AI app revokes its tokens at once.
  - Account deletion removes stored files and rows, and is tested.
- Findings to act on, in order:
  1. **Sign-in rate limits may be shared by every user** (S-1). Better Auth reads the caller's IP from
     `X-Forwarded-For` and, as configured, trusts it only when it holds a single address. Behind Cloudflare and
     Railway it may hold more. Then every sign-in shares one counter per path: anyone can lock everyone out for a
     few seconds at a time. The pilot checklist already lists this; check the server log for Better Auth's warning.
     The fix differs from the checklist's suggestion, because Cloudflare is in front (SEC-1).
  2. **The consent page names the AI app as the app named itself** (S-3). Registration is open, so a fake client can
     call itself "ChatGPT".
  3. Owner tasks before Google Play: the privacy policy, the terms, a public way to request deletion, and the Data
     safety form, which must list ads and the AI providers that receive notes.
- For the ecosystem, the rule that matters most: **FocusMe's usage data is the most sensitive data in the family.**
  Raw usage never leaves the phone. Nothing about it reaches StudyMe or an AI app without the user's specific,
  revocable permission. Consent changes happen only on the owning product's own screens.

## Trust boundaries

```mermaid
flowchart LR
  subgraph DEV["Student's devices"]
    APP["StudyMe app<br/>(SQLite, SecureStore)"]
    WEB["Web app<br/>(behind an access code)"]
  end
  subgraph EDGE["Cloudflare"]
    CF["TLS, CDN, Workers"]
  end
  subgraph RW["Railway"]
    SRV["StudyMe server<br/>(sessions, OAuth, MCP, AI)"]
  end
  subgraph DATA["Data stores"]
    PG[("Supabase Postgres<br/>(owner role)")]
    R2[("Cloudflare R2<br/>(files)")]
  end
  subgraph EXT["Outside services"]
    AIP["OpenRouter, model makers"]
    MAIL["Resend"]
    ADS["AdMob"]
    PLAY["Google Play"]
  end
  AIAPP["AI apps<br/>(ChatGPT, Claude)"]
  APP -->|"session cookie"| CF
  WEB -->|"session cookie"| CF
  AIAPP -->|"OAuth bearer"| CF
  CF --> SRV
  SRV --> PG
  SRV --> R2
  SRV -->|"note text, images"| AIP
  SRV -->|"emails"| MAIL
  APP -->|"ad requests"| ADS
  ADS -.->|"signed reward callbacks"| SRV
  PLAY -.->|"purchase notices (off)"| SRV
```

Boundaries:

- **Device to server:** sessions in SecureStore on phones, cookies in browsers.
- **AI app to server:** OAuth, scoped to `/mcp`.
- **Server to providers:** each provider gets only what its job needs.
- **Product to product (future):** OAuth grants with product scopes, never shared databases.

## Controls that exist

| Control | Where | Status |
| --- | --- | --- |
| Passwords: minimum length 12, refused if found in Have I Been Pwned (k-anonymity, 5 hash characters sent) | `backend/src/auth/auth.ts`, `/api/config` | Verified (code), Verified (live) |
| Social sign-in: Google live; Microsoft and Facebook in the code | `auth.ts`; `/api/config` lists `google` | Verified (live) |
| Sessions on phones in SecureStore, sent as a Cookie header | `mobile/src/services/auth-client.ts` | Verified (code) |
| Sign-in alerts by email (optional), list and end sessions | `backend/src/account/` | Verified (code) |
| CORS: app origins with credentials; MCP and OAuth paths open, without credentials | `backend/src/app.ts` | Verified (code) |
| User from the session or token only; per-user queries | Every route; `requireSession`, `requireMcpAuth` | Verified (code) |
| Supabase's REST and GraphQL APIs locked: row-level security on, no policies, grants revoked from `anon` and `authenticated` | `backend/drizzle/0003_lock_down_supabase_api.sql` | Verified (code); the live grants were not checked |
| SQL only through Drizzle or parameterised `sql` templates; no `sql.raw` | `backend/src/` | Verified (code) |
| Input limits: zod schemas, body size limits per route | Routes, MCP tools | Verified (code) |
| Rate limits per user: AI per minute, MCP per minute and per day, account changes per hour, purchases per hour | `createThrottle` uses, `quota.ts` | Verified (code); in memory |
| MCP: tokens bound to `/mcp`, consent rechecked on every request, audit without content | `backend/src/mcp/` | Verified (code) |
| Admin pages: verified email on the `ADMIN_EMAILS` list | `backend/src/admin/pages.ts` | Verified (code) |
| Email links: hashed tokens, single use, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`; opening a link changes nothing until a button is pressed | `backend/src/account/pages.ts`, `tokens.ts` | Verified (code) |
| Account deletion: files from storage first, then rows by cascade; a test searches every column for leftovers | `backend/src/account/deletion.ts`, `test/account.test.ts` | Verified (code) |
| AdMob rewards: signed callbacks verified on the server | `backend/src/ads/verify.ts` | Verified (code) |
| Development server refuses a remote database | `backend/src/server.ts` | Verified (code) |
| Secrets only in the environment; `.env` ignored by git | `.gitignore`, `backend/.env.example` (names only) | Verified (code) |

## Data classification

| Class | Examples | Rules |
| --- | --- | --- |
| **Sensitive** | FocusMe: which apps were used, when and for how long; unlock counts. Precise location (no product collects it today). | Stays on the device by default. Leaves it only as daily summaries, only with backup turned on. Never in logs, events, analytics, ads or AI prompts unless the user turned that on for that AI app. |
| **Personal content** | Notes, cards, handwriting photos, voice dictation, AI chats, tasks | Synced to the owning product's server. Sent to AI providers only when the student uses an AI feature. Never in logs or the MCP audit. |
| **Account data** | Name, email, profile photo, sessions with IP and device description | Owning product only. Shown to admins without content. |
| **Usage and billing** | AI requests (no text), credits, plans, purchases | Owning product only. Some rows outlive deletion without the account link (`deleted_ai_spend`, `play_purchases`). |
| **Operational** | Audit logs (ids and counts), error reports (no account) | Kept for set times (retention table below). |

## Findings

| # | Finding | Evidence | Risk | Recommendation |
| --- | --- | --- | --- | --- |
| S-1 | **Sign-in rate limits may be shared by everyone.** Better Auth's built-in limiter (on in production, in memory) keys counters by IP. With no `advanced.ipAddress` setting, it reads `X-Forwarded-For` and trusts it only if the header holds **one** address. Otherwise it "falls back to a single shared per-path bucket" and logs a warning once per start. Behind Cloudflare and Railway the header may hold more than one. **The production header was not seen.** Already recorded in `backend/docs/pilot-checklist.md` (section 6, found 2026-12-11), with a log search to run; whether it was run isn't recorded. | `auth.ts` has no `advanced` block; `@better-auth/core/dist/utils/ip.mjs` (`getIPFromHeader`); `better-auth/dist/api/rate-limiter/index.mjs` | If shared: one person, or a few students signing in at once, holds up sign-in and sign-up for everyone (the checklist gives Better Auth's limits: 3 every 10 seconds). Session IPs shown in Account → Security would be empty. | SEC-1 |
| S-2 | **One permission for everything per AI app** | `PERMISSIONS` fixed text; scopes only `openid profile email offline_access` | A student can't give an AI app less than full read and write. | MCP-4, MCP-8 in [05](05_MCP_ARCHITECTURE.md) |
| S-3 | **The consent page shows the AI app's self-chosen name.** Registration is open and unauthenticated. The page doesn't show where the sign-in will be sent back. | `backend/src/mcp/pages.ts` (`clientName`, the `/consent` page); `allowUnauthenticatedClientRegistration: true` | Consent phishing: a link that opens "Allow ChatGPT to use StudyMeAI?" for a client registered by someone else. PKCE doesn't help, because the attacker started the flow. | SEC-2 |
| S-4 | Registered clients are never cleaned up | No code removes `oauth_client` rows | The table grows with every registration, including abandoned and abusive ones. | SEC-3 (ID-5) |
| S-5 | The `client_credentials` grant is advertised | `/.well-known/oauth-authorization-server` lists it (Verified (live)) | Low today: `/mcp` refuses a token without a user (`sub`). It is still an unneeded grant on an open registration endpoint. | SEC-3 (ID-5) |
| S-6 | Rate limits are in memory | `backend/src/ai/throttle.ts` comment; Better Auth `storage: memory` | Correct with one server. A second instance doubles every limit; a restart resets them. | API-7 in [04](04_API_ARCHITECTURE.md), ADR-013 |
| S-7 | Sync trusts the device's clock | `writeChanges` | Silent wrong winners in conflicts. | EV-5 in [06](06_EVENT_AND_SYNC_ARCHITECTURE.md) |
| S-8 | Sync doesn't check a row's contents | `data: z.record(z.string(), z.unknown())` | A malformed row can break server readers. Content is the user's own, so it isn't a cross-user risk. | EV-6 |
| S-9 | The web app's access code has a default in the repository | `mobile/wrangler.jsonc`, `mobile/worker/index.js`; production uses the `ACCESS_CODE` secret (Project notes) | It is a gate, not security: real protection is the sign-in behind it. It also stands between Play's deletion requirement and a public web page. | SEC-4 |
| S-10 | **No data export** | No export endpoint in `backend/src/` | Students can't take their data. Likely expected by data-protection law (check with counsel). | SEC-6 |
| S-11 | AI providers receive note content | `backend/src/ai/model.ts` (OpenRouter); data inventory | Needed for the features. Must be in the privacy policy and the Data safety form. Retention and training settings at OpenRouter and the model maker are **Not verified**. | SEC-5 |
| S-12 | Admin access has no second factor | `isAdmin` (verified email on a list); no two-factor plugin in `auth.ts` | A stolen admin password gives the admin pages: plans, counts and account emails (no content). | SEC-7 |
| S-13 | The server connects to Postgres as the tables' owner | `DATABASE_URL` (name only); row-level security doesn't apply to the owner | Fine for one product. It means another product's server must never share this database (DB-2), and a leaked database URL is full access. | DB-2 in [03](03_DATABASE_ARCHITECTURE.md) |
| S-14 | Users added to a plan have no age or consent step | Data inventory; `backend/src/members/` | Some may be children. A legal question, not a code one. | Ask counsel; see "Law" |
| S-15 | Data inventory is partly out of date: its last section says the app shows no ads | `backend/docs/legal/data-inventory.md`, "Not found in the code"; ads were added on 2026-12-16 and are listed higher up in the same file | Whoever fills in the Data safety form may read the wrong line. | Fix the doc (no code) |

## Retention

| Data | Kept | Setting | Status |
| --- | --- | --- | --- |
| Account security log | 365 days, **and after deletion** | `ACCOUNT_AUDIT_DAYS` | Verified (code) |
| MCP audit log | 90 days | `MCP_AUDIT_DAYS` | Verified (code) |
| MCP retry keys and answers | 1 day | `KEY_HOURS` in `quota.ts` | Verified (code) |
| AI answer cache | 24 hours | `AI_CACHE_HOURS` | Verified (code) |
| AI request log (no text) | Until the account is deleted | none | Verified (code); no time limit |
| Learning-path drafts from AI apps | 72 hours | `MCP_DRAFT_HOURS` | Verified (code) |
| Uploads never attached | 24 hours | `UNATTACHED_HOURS` | Verified (code) |
| Profile photos waiting for review | 14 days | `MODERATION_REVIEW_DAYS` | Verified (code) |
| Handwriting imports | 7 days | `HANDWRITING_KEEP_DAYS` | Verified (code) |
| Files over Free's storage after a paid plan | 12 months, with warnings | `STORAGE_KEEP_MONTHS` | Verified (code) |
| Deleted rows (tombstones) | Until the account is deleted | none | Verified (code) |
| Error reports from the app | As long as Railway keeps logs | Railway | Not verified |
| Play purchases | For good, without the account link | none | Verified (code); needs an accountant's or lawyer's answer |

## Third parties

The full list is in `backend/docs/legal/data-inventory.md` ("Data sent to other services"). For the architecture,
three rules:

1. **A new provider is a new row in the data inventory first**: what it gets, why, and what to check.
2. **AI prompts carry only what the feature needs.** Today: the notes picked for the question (at most 12, chosen on
   the device). Later: never FocusMe data unless the user turned it on.
3. **The ecosystem adds no shared analytics.** Each product decides its own; nothing joins usage across products.

## Ecosystem rules

| Rule | Why |
| --- | --- |
| A link gives only the scopes shown on the owning product's consent screen | No hidden access |
| FocusMe's per-app usage is a separate scope from its totals, off by default, worded plainly | The most sensitive data needs its own yes |
| StudyMe never receives FocusMe history on linking. It reads from the link's start, or from a date the user picks. | The brief: no automatic history |
| Disconnecting from either side revokes the grant and removes imported data, unless the user keeps it | Revocation must mean something |
| Grants and permission changes only on the products' own screens, never through MCP | Prompt injection ([05](05_MCP_ARCHITECTURE.md), MCP-6) |
| Each product audits what other products and AI apps did with its data, without content | Accountability without copies |
| Each product's deletion removes its links, and the other side cleans up at its next call | No orphaned grants |

## FocusMe and Google Play

**Not verified against current policy text.** Google Play's rules for these permissions change, and each needs a
declaration and review. Check every row in Play Console and the policy pages before building (Phase 2a includes a
policy spike for this).

| Capability FocusMe may want | Android mechanism | Play policy risk |
| --- | --- | --- |
| Know which app is in front, to block it | `AccessibilityService`, or usage stats polled by a foreground service | High: accessibility use needs a declaration, and Play has restricted it for non-accessibility purposes. Usage stats is the safer first choice. |
| Screen-time totals | `UsageStatsManager` (special access) | Medium: needs a clear in-app explanation; a core-feature justification |
| Show a blocking screen | An activity launched over the blocked app, or `SYSTEM_ALERT_WINDOW` | Medium: overlay permission is sensitive |
| Run a focus session | Foreground service with the right type, and its own declaration | Medium |
| Start at an exact time | Exact alarms (`SCHEDULE_EXACT_ALARM` or `USE_EXACT_ALARM`) | Medium: restricted to apps whose core function needs them |
| Restore after restart | `RECEIVE_BOOT_COMPLETED` | Low |
| List installed apps to pick from | `<queries>` for launcher apps instead of `QUERY_ALL_PACKAGES` | High if `QUERY_ALL_PACKAGES` is used |
| Strict mode (hard to uninstall) | Device admin | Very high: avoid |

## Law

To check with counsel; listed so the architecture leaves room for the answers.

- **India's Digital Personal Data Protection Act, 2023 and its rules:** notice and consent, a way to withdraw
  consent, rights to access and erase, breach notice. It also expects verifiable parental consent for anyone under
  18, which matters for school students and for users added to a plan.
- **Google Play's Families policy**, if the target audience in Play Console includes children: ads SDK settings,
  data collection, and the teacher-approved programme. The answer changes how ads are requested.
- **EEA and UK users:** the app already shows Google's consent form where the law needs one (data inventory). GDPR
  applies if the app is offered there.

## Recommendations

### SEC-1: Make sign-in rate limits per person again

| | |
| --- | --- |
| Why | S-1: a shared counter lets anyone slow sign-in for everyone. |
| Problem solved | Limits count per caller; Account → Security shows real IPs. |
| When | **Before launch.** First check (no code): search the Railway log for "Rate limiting could not determine a client IP", and look at the IPs in Account → Security. |
| Complexity | Low. The pilot checklist suggests reading `X-Real-IP`, which Railway sets. But Cloudflare sits in front of the server (responses carry `Server: cloudflare`), so Railway's client is Cloudflare, and `X-Real-IP` would most likely hold a Cloudflare address shared by many students. Check what it holds before relying on it. The student's own address is in `CF-Connecting-IP`, which Cloudflare sets: `advanced.ipAddress.ipAddressHeaders: ['cf-connecting-ip']`. That is safe **only if** the server can't be reached without going through Cloudflare. Otherwise the header can be faked: turn off the Railway public domain, or have Cloudflare add a secret header that the server checks. The alternative is `trustedProxies` with Cloudflare's and Railway's address ranges. |
| Impact on StudyMe | `backend/src/auth/auth.ts` (a few lines), a test, and a Railway or Cloudflare setting. |
| Alternatives | Turn Better Auth's limiter off and rely on StudyMe's own throttles. Worse: sign-in needs per-IP limits. |

### SEC-2: Show where the sign-in goes back to

| | |
| --- | --- |
| Why | S-3. |
| Problem solved | A fake "ChatGPT" shows its real address. |
| When | Soon after launch. |
| Complexity | Low. The consent page adds "You'll be sent back to `<host of the redirect URI>`". Known apps (for example `chatgpt.com`, `claude.ai`) get a "verified" mark from a short list in code. |
| Impact on StudyMe | `backend/src/mcp/pages.ts`, tests. |
| Alternatives | Close dynamic registration and pre-register known apps. Breaks clients that rely on registration. Client ID Metadata Documents may later give verified identity (see [05](05_MCP_ARCHITECTURE.md), watch items). |

### SEC-3: Clean up unused clients and turn off unused grants

S-4 and S-5. This is ID-5 in [02](02_IDENTITY_AND_AUTH_ARCHITECTURE.md): an hourly sweep removes clients with no
consent after a set time, and `client_credentials` is turned off if Better Auth's options allow it. Listed here so
the findings are complete; the card is in 02.

### SEC-4: A public deletion request page

| | |
| --- | --- |
| Why | Google Play asks for a web page where people can ask for their account to be deleted, also without the app installed (check the current wording in Play Console). |
| Problem solved | The Play requirement, without opening the web app. |
| When | **Before launch.** |
| Complexity | Low: a page on the server under `/account` that takes an email address and always answers the same way. If an account exists, it emails the existing confirmation link, so the existing deletion runs. No account data is shown, and nothing is deleted without the link. |
| Impact on StudyMe | `backend/src/account/` (a page, an endpoint, a throttle by email and by IP), tests. Reuses `requestDeletion`'s email and `DELETE_PAGE`. |
| Alternatives | A form that emails the owner, who deletes by hand. Acceptable to Play if the steps are described, but slower and manual. |

### SEC-5: Write the processor list into the policy, and check the providers' settings

| | |
| --- | --- |
| Why | S-11. |
| Problem solved | An honest privacy policy and Data safety form. |
| When | Before launch (owner and lawyer). |
| Complexity | None in code. Check OpenRouter's data settings (logging and training) for the account, and the model makers' retention. |
| Impact on StudyMe | None. |
| Alternatives | None. |

### SEC-6: Data export

| | |
| --- | --- |
| Why | S-10. |
| Problem solved | Students can download what they made; likely expected by law. |
| When | Soon after launch, or before if counsel says so. |
| Complexity | Low to medium: an export job reads the user's `synced_rows` and files into a ZIP (JSON and files) in R2, behind a time-limited link emailed to the account. It runs on the existing job pattern. |
| Impact on StudyMe | A new module and endpoint, and possibly a small table for export jobs (a migration, with approval). |
| Alternatives | Export per note or deck in the app. Useful, but not a full export. |

### SEC-7: A second factor for admins

| | |
| --- | --- |
| Why | S-12. |
| Problem solved | A leaked admin password alone doesn't open the admin pages. |
| When | Before more than one person has admin access, or soon after launch. |
| Complexity | Low: admins sign in to `/admin` with Google only (whose account has two-step verification), or Better Auth's two-factor plugin for admin accounts. |
| Impact on StudyMe | `backend/src/admin/pages.ts`, maybe `auth.ts`. |
| Alternatives | IP allowlisting at Cloudflare for `/admin`. Simple, but awkward on mobile networks. |

### SEC-8: FocusMe privacy by design

| | |
| --- | --- |
| Why | Its data is the most sensitive in the family, and its permissions are among Play's most scrutinised. |
| Problem solved | Little data to leak, and a clear story for Play review and for users. |
| When | Phase 2a, from the first line of FocusMe. |
| Complexity | Low as a rule; needs discipline. Raw usage on the phone only, summaries opt-in, a separate scope for per-app usage, no ads SDK, and an early policy spike. |
| Impact on StudyMe | None. |
| Alternatives | Server-side analytics of usage. Rejected. |

## Open questions for you

1. Who is the target audience in Play Console: 13 and over, 18 and over, or including children? It changes the ads
   setup and the consent flow.
2. Is the Railway public domain (`*.up.railway.app`) on? It decides how SEC-1 is done.
3. Should FocusMe have no ads at all? This design assumes none.
