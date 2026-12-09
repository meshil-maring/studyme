# Learning paths through ChatGPT (MCP)

Students can ask ChatGPT (or Claude) to create, preview, save, schedule and update a StudyMe
learning path. The AI app writes the roadmap, and the StudyMe server checks it with the same rules
as the in-app AI. Nothing is saved until the student has seen a preview and approved it. The saved
path uses the same synced rows as one made in the app, so it appears under **Learning paths** on the
student's devices at the next sync.

This builds on the MCP server that already exists at `{BETTER_AUTH_URL}/mcp`: Streamable HTTP with
OAuth 2.1, dynamic client registration and discovery. Setting that up is covered in
[README.md](../README.md#connect-an-ai-app).

## How it fits together

```
ChatGPT ──OAuth 2.1 + PKCE──▶ /api/auth/oauth2/*        (Better Auth: sign-in, consent, tokens, refresh, revoke)
ChatGPT ──Bearer JWT───────▶ /mcp                       (src/mcp/routes.ts)
                               │  token check (signature, audience = /mcp, expiry)
                               │  consent still there?  → 401 if the student disconnected
                               │  rate limits per user   → 429
                               ▼
                             src/mcp/path-tools.ts       thin handlers: check and convert input
                               ▼
                             src/paths/service.ts        drafts, preview, save, calendar
                             src/paths/exercises.ts      exercise checks (reuses src/ai/path-actions.ts)
                             src/paths/progress.ts       progress and mastery
                             src/paths/update.ts         changes; never deletes progress
                               │  ported app rules: schedule.ts, mastery.ts (checked by test/path-parity.test.ts)
                               ▼
                             synced_rows (learning_paths, path_nodes, path_sessions, path_exercises, notes…)
                               ▼  next sync
                             StudyMe app: Learning paths screens
```

- **Identity.** The user is always the access token's `sub`. No tool accepts a user id. Every read and
  write is scoped to that user, so another student's path, draft, topic or session ID gives "not found".
- **Same business rules as the app.**
  - Roadmaps go through `checkPlan` and exercises through `checkExercises`, the same checks the
    in-app AI's answers go through.
  - The calendar uses the app's scheduler and the progress report uses the app's mastery rules.
    Both are ported to `src/paths`, and `test/path-parity.test.ts` runs the app's original code
    against the port on hundreds of random inputs. If you change one, change the other.
  - The rows written match the app's SQLite tables column for column.
- **Atomic.** Each write tool saves inside one transaction that holds the user's sync lock
  (`inTransaction`). Either all of its rows are saved or none are.
- **No new copies of existing data.**
  - Paths, roadmap, sessions and exercises go into the app's existing synced tables.
  - Lessons and syllabi become ordinary notes in `Learning paths / <path>`, with a Key points tab.
  - Quiz sessions are scheduled. The app makes each topic's quiz when the student starts it.
  - Multiple-choice practice is saved as `mcq` exercises.

## Tools

| Tool | Changes the account? | What it does |
|---|---|---|
| `get_user_learning_preferences` | no | Level, preferred language, study days and times, minutes a day, time zone, learning style, existing paths, and `askTheStudent` (what to ask for). |
| `generate_learning_path` | no (keeps a server-side draft) | Takes the roadmap ChatGPT wrote plus the student's settings and checks them. It returns warnings for fixes and an over-budget roadmap, and a `draftId`. With `draft_id`, it replaces that draft, which then needs previewing again. |
| `preview_learning_path` | no | Title, duration and projected finish, counts, daily schedule with the first week's sessions, practice requirements, projects and milestones. Marks the draft as previewed. |
| `create_learning_path` | yes | **Refuses a draft that has not been previewed.** Saves the path, stages, modules, topics, projects, milestones, prerequisites and syllabus note in one transaction, then reads them back. Idempotent: the same draft always gives the same `pathId`, even with two calls at once. The path is saved with status `draft`. |
| `create_learning_schedule` | yes | Plans the sessions in the student's time zone: learn, practice, quiz, revision after 1, 3 and 7 days, projects, and breaks between sessions. They stay inside the study times and never overlap another active path. Sets the path `active`. Safe to repeat: planned sessions are replaced, and done, missed and moved ones are kept. The saved calendar is checked for overlaps before the transaction commits. |
| `create_learning_exercises` | yes | Saves `mcq`, `coding` (with test cases), `problem`, `assignment`, `mini_project` and `project` exercises linked to a topic. Exercises that fail a check are listed with the reason. Titles already on the topic are skipped. |
| `get_learning_progress` | no | Completed modules and topics, quiz and exercise performance, mastery per topic, upcoming sessions, weak topics, revision due, recommendations. Also returns the IDs the other tools need. |
| `update_learning_path` | yes | Title, goal, target level, duration, study days and times, new modules and topics (prerequisites by ID, key or title), moving planned sessions (refused on overlap), lessons, exercises. An active path is replanned afterwards. **Nothing is deleted.** |

### Approval is enforced in two places

1. **Server-side.** Before preview and approval, nothing reaches `synced_rows`; the draft lives in
   `mcp_path_drafts`. `create_learning_path` refuses any draft without `previewed_at`, and changing a
   draft clears it.
2. **ChatGPT-side.** The read tools carry `readOnlyHint: true`. ChatGPT treats tools without it as
   write actions and asks the user to confirm them. The tool descriptions tell the model to save
   only after the student says yes.

### Coding exercises

The server cannot run code. Coding exercises in JavaScript or Python are saved without
`spec.verified`. The first time the student opens the topic's **Practice** screen, the app runs each
solution against its tests (`checkSavedExercises` in `mobile/src/data/path-lessons.ts`):

- Exercises that pass are marked verified.
- Exercises that fail are removed, and the student is told.
- If the sandbox itself isn't working (for example offline), they wait for the next visit.

Other languages are marked "AI review only", as the app does for its own.

## Security

- **OAuth 2.1** with PKCE, dynamic client registration, consent, refresh tokens (`offline_access`) and
  short-lived JWT access tokens. Better Auth handles expiry and refresh.
- **Revocable straight away.** StudyMe → More → **Connect AI** lists connected apps and has a
  Disconnect button (`POST /api/connections/:clientId/disconnect`). Disconnecting deletes the
  consent and revokes the refresh and access tokens. The MCP route checks the consent on every
  request, so an access token that hasn't expired stops working at once.
- **Rate limits per user.**
  - `MCP_PER_MINUTE` (default 120) covers all MCP requests.
  - `MCP_WRITES_PER_MINUTE` (default 30) covers tool calls that change the account.
  - Over the limit, the server returns `429` with `Retry-After`. Limits are counted in this server's
    memory, so each instance counts separately if there are several.
- **Daily changes per plan.** On top of those, the user's plan sets how many changes AI apps may make
  a day: 10 on Free, 50 on Starter, no daily limit from Plus up. Reads never count; one tool call is one
  change; failed changes are given back; a retry with the same `idempotency_key` isn't counted twice.
  See the backend README, "Daily changes".
- **Audit log.** `mcp_audit_log` stores user, app, tool, status, duration, and the IDs and counts
  from the result. It never stores the student's text. Entries are kept for `MCP_AUDIT_DAYS`
  (default 90), and the student sees recent activity in Connect AI.
- **Secrets stay on the server.** ChatGPT only ever gets tool results. Database credentials, the
  Supabase keys and the AI provider key are never in any response.

## Database

Migration `drizzle/0007_mcp_learning_paths.sql` adds three server-only tables. They are not synced,
and like every other table they have row-level security.

| Table | Purpose |
|---|---|
| `mcp_path_drafts` | Unapproved roadmaps: `previewed_at`, `saved_path_id` (idempotency), `expires_at` (`MCP_DRAFT_HOURS`, default 72). |
| `mcp_audit_log` | What AI apps did. |
| `mcp_user_settings` | Time zone and preferred learning language, which the app itself doesn't keep, so ChatGPT needn't ask again. |

The migration only adds tables, so the running server keeps working while it applies. It runs on
start-up like the earlier migrations. An hourly sweep in `src/server.ts` removes expired drafts and
old audit entries.

## Configuration

| Variable | Default | |
|---|---|---|
| `APP_URL` | first `CORS_ORIGINS` entry | StudyMe web app, for the "open it in StudyMe" links (`{APP_URL}/paths/<id>`; the phone link is `studyme://paths/<id>`). |
| `MCP_PER_MINUTE` | 120 | Requests per user per minute (0 = no limit). |
| `MCP_WRITES_PER_MINUTE` | 30 | Changing tool calls per user per minute. |
| `MCP_FLAG_WRITES_PER_DAY` | 2000 | A paid plan's day with more changes is flagged for review, never blocked (0 = never). |
| `MCP_AUDIT_DAYS` | 90 | How long audit entries are kept. |
| `MCP_DRAFT_HOURS` | 72 | How long unsaved drafts are kept. |

## Deploying

1. **Deploy the server first.** Railway builds `backend/` on push to `main`, and the migration
   applies on start. To confirm the deploy, check that `/health` lists the new tools under
   `mcpTools`.
2. **Then release the website and the app.**
   - Older apps already show ChatGPT-made paths: same tables.
   - Only the new version has the **Start this path** button for a path still in `draft`, and
     checks ChatGPT's coding exercises before showing them.
3. **Production must use HTTPS.** ChatGPT only connects to `https://` servers. `BETTER_AUTH_URL` must
   be the public https address, and the connector URL must be exactly `{BETTER_AUTH_URL}/mcp`.

## Connecting ChatGPT

**Requirements and plan limitations:** custom MCP connectors with write actions need ChatGPT's
**Developer mode**, which is a beta on the web. Which plans get it has changed over time:

- OpenAI's developer guide lists Plus, Pro, Business, Enterprise and Education.
- The help center describes full MCP (write) support rolling out to Business, Enterprise and Edu.
- On Business, only admins or owners can turn developer mode on and deploy an app. On Enterprise
  and Edu, admins choose which members get it.

Check [ChatGPT Developer mode](https://developers.openai.com/api/docs/guides/developer-mode) and the
[help article](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-connectors) for
your plan before promising it to students. The Free plan cannot add custom connectors.

Steps (the app's Connect AI screen shows these too):

1. In a web browser, go to https://chatgpt.com and sign in.
2. In the left sidebar, click **Plugins** (or look under **More**).
3. Top right: **Add → Add custom MCP server**.
4. **Name** StudyMe AI, **Connection → Server URL** `https://<your server>/mcp`, **Authentication** OAuth.
   Leave **Advanced OAuth settings** alone: ChatGPT discovers them and registers itself.
5. Tick **I understand and want to continue**, click **Create as a plugin**, then **Continue to StudyMe AI**.
6. Sign in with the same account (e.g. the same Gmail address) the student uses in the app, check the
   signed-in email on the consent page, and click **Allow**. Another account's notes never reach their app.
7. In a new chat, pick StudyMe AI from the **+** menu.

Test prompt, which tries a note, both revision tabs and an image in one go (the Connect AI screen copies it):

> Using StudyMe AI, write a note on photosynthesis in my folder "StudyMe Test". Add a Key points tab and a
> Questions & answers tab with 5 questions. Put a labelled diagram of photosynthesis in the note: a clear image
> from a public link such as Wikimedia Commons, with its source.

Expect `create_note_with_images` (or `create_note`), `upload_image` with `image_url`, and two `add_note_tab`
calls (`key_points`, `qa`). In the app: the note under StudyMe Test, marked ChatGPT, with the image, a Key
points tab, a Questions & answers tab, and the folder's Good to know page. If no image link works, ChatGPT
falls back to an SVG `:::diagram` (see `DIAGRAM_ORDER` in `src/mcp/formatting.ts`).

## In the app

Students don't have to write the prompt themselves. **Learning paths → Plan a learning path → ChatGPT or
Claude** (or **Use ChatGPT or Claude** on the empty Learning paths screen) builds it from the same choices as
the in-app planner:

- the goal, current and target level, study days and times, and length
- optionally: learning style, practice share, the language for lessons, syllabus notes and anything else
- the phone's time zone

The code is in `mobile/src/lib/path-prompt.ts`. The prompt answers everything `get_user_learning_preferences`
lists in `askTheStudent`, so the AI app can draft straight away, and it spells out the approval step:

> Using StudyMeAI, plan a learning path for me in my StudyMe account.
> Goal: Learn Python for data analysis.
> Level: beginner now; I want to reach intermediate.
> Study time: Monday to Friday, 18:00–19:00 (1 h a day). Length: about 2 months (56 days).
> My time zone is Asia/Kolkata. Teach me in English.
> Build it up from my level, with practice in every topic, a project at the end of each module and a milestone for each stage.
> Show me the roadmap first and wait for my OK before you save it. When I say yes, save it, plan my study sessions on my StudyMe calendar, and give me the link to open it.

The tab copies the prompt or opens it in ChatGPT (`https://chatgpt.com/?q=…`) or Claude
(`https://claude.ai/new?q=…`). It also lists follow-ups to copy: the first module's lessons, practice
exercises, progress, moving a session, and adding a module. It works while the in-app AI is off, and it
doesn't use the student's StudyMeAI credits. The in-app help topic is **Learning paths with ChatGPT or
Claude** (`ai-learning-paths` in `mobile/src/lib/guide.ts`).

## Example prompts

- "Create a 90-day Python Programming learning path in my StudyMe account. I am a beginner and can
  study two hours every day, 6 to 8:30 pm, India time. Include daily topics, explanations, coding
  exercises, quizzes, projects and revision sessions."
- "Show me the plan first. Make the first month slower and add a project on files."
  (ChatGPT calls `generate_learning_path` again with the same `draft_id`, then previews it.)
- "Looks good, save it."
- "Add five coding exercises to each topic in the first module."
- "Write the lesson for 'Control flow' in my Python path."
- "How am I doing on my Python path? What should I revise this week?"
- "I can't study tomorrow evening. Move that session to 7 am."
- "Add a module on databases before the API module, and stretch the path to 120 days."

The expected flow is:

`get_user_learning_preferences` → `generate_learning_path` → `preview_learning_path` → *student
approves* → `create_learning_path` → `create_learning_schedule` → (optionally)
`create_learning_exercises`.

ChatGPT should report success only from the `pathId` and counts these tools return, and should give
the student the returned `open.web` link.

## Tests

- `test/mcp-paths.test.ts` covers the whole workflow against a real server and database:
  - discovery, auth, preferences, drafting, refusing to save without a preview, re-preview after
    changes
  - saving with prerequisites, idempotent and concurrent saves, the calendar (time zone, study
    times, breaks, no overlaps, repeatable)
  - exercises (checks, duplicates), progress from device activity, updates that keep completed
    progress, moving sessions with overlap refusal
  - the audit log, tenant isolation, rollback, the time zone requirement, disconnecting, rate limits
- `test/path-parity.test.ts` checks the server's scheduler and mastery rules against the app's.
- `test/mcp.test.ts` checks the full tool list.

Run them with `npm test` in `backend/`.
