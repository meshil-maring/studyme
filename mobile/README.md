# StudyMeAI app

Expo (React Native) + TypeScript, Expo Router, Uniwind (Tailwind), expo-sqlite.

## Run it

```bash
cd mobile
npm install
cp .env.example .env     # set EXPO_PUBLIC_API_URL if the server isn't on localhost
npx expo start           # needs a development build: eas build --profile development
```

The app works without the server (guest mode). Sign-in and sync need `backend/` running.

```bash
npm test                 # Jest (see TESTING.md)
npx tsc --noEmit         # typecheck
npx expo lint            # lint
```

## Android builds and updates

- **Build** an installable app (`.apk`, uses the live server): `npx eas-cli@latest build -p android --profile preview`.
- **Update** installed builds without rebuilding (JavaScript/TypeScript changes only):
  `npm run update:preview -- "What changed"`. Phones get it the next time the app opens. Always use this
  command, not plain `eas update`: that would bundle your local `.env` server address into the update.
- **Rebuild** instead when native parts change: a new package with native code, the app icon or name,
  permissions, or an Expo SDK upgrade. Then also raise `version` in `app.json`, so updates made for the
  new build never reach phones running the old one (`runtimeVersion` follows the app version).

## Web app

The web app is hosted on **Cloudflare Workers** (static assets, set up in `wrangler.jsonc`), which
rebuilds it on every push to `main`, the same way Railway redeploys the server. It lives at
https://studymeai.com and the server at https://api.studymeai.com. Both have to be on the same domain:
browsers only send the sign-in cookie to the server when the page and the server share a site.

`npm run build:web` builds it into `dist/`, along with `public/_headers` (the isolation headers that the
web's local database needs). Any address that isn't a file opens the app (`not_found_handling` in
`wrangler.jsonc`). The server address gets baked in at build time from `EXPO_PUBLIC_API_URL`, so a local
build uses your `.env`. Try the built site locally with `npx wrangler dev`.

It installs as an app (PWA): `public/index.html` links `public/manifest.webmanifest` and the icons in
`public/icons/`, and registers `public/sw.js` (not on localhost, so development never serves stale code).
The service worker loads pages from the network first and keeps the last copy for offline use. To make
every installed copy drop its cache, change `CACHE` in `sw.js`.

### Access code

The web app isn't public yet. `worker/index.js` runs before every file is served and shows a code form
until the right code is entered; then a cookie keeps that browser in for a year. Without it, none of the
app's files are sent. `/sounds/` (which the phone app streams), the icons and the manifest stay open.

- The code is `24480` by default. To change it, add a **secret** named `ACCESS_CODE` under Cloudflare →
  Worker → Settings → Variables and Secrets. Changing the code signs every browser out.
- To make the site public, delete `main` and `run_worker_first` from `wrangler.jsonc`.

### Set it up (once)

1. **Cloudflare → Workers & Pages → Create → Import a repository**, then choose the repo:
   - Root directory (path): `mobile`
   - Build command: `npm run build:web`
   - Deploy command: `npx wrangler deploy`
   - Build variables: `NODE_VERSION` = `22`, `EXPO_PUBLIC_API_URL` = `https://api.studymeai.com`
2. **Worker → Settings → Domains & Routes → Add → Custom domain** → `studymeai.com`, and again for
   `www.studymeai.com`. The domain must use Cloudflare DNS.
3. **Railway → server → Settings → Networking → Custom Domain** → `api.studymeai.com`. Railway shows a
   CNAME record: add it in Cloudflare DNS with the proxy **off** (grey cloud), so Railway can issue the
   certificate.
4. **Railway → Variables**: `BETTER_AUTH_URL=https://api.studymeai.com` and
   `CORS_ORIGINS=https://studymeai.com,https://www.studymeai.com`.
5. **Google / Microsoft / Facebook sign-in**: add the redirect URI
   `https://api.studymeai.com/api/auth/callback/<provider>`. In Google, also add
   `https://studymeai.com` to the authorised JavaScript origins.
6. **Phones**: `eas.json` (preview) points at `https://api.studymeai.com`; once that answers, run
   `npm run update:preview -- "New server address"`.
7. **AI apps**: the MCP address becomes `https://api.studymeai.com/mcp`. Remove and re-add the
   connector in Claude and ChatGPT.

## Folders

```
src/
  app/          screens; each file is a route (Expo Router). (tabs)/ is the bottom tab bar
  components/
    ui/         the shared kit: buttons, icons, colours (index.tsx), sheets, forms, rich text, tips
    cards/      flashcard pieces: flip card, attachments, audio recorder
    study/      study session, auto-next picker, activity grid
    notes/      folder browser, share sheet
    tags/       tag chip, form and picker
    help/       the in-app guide
  data/         everything stored on the device (SQLite): one file per table, db.ts = migrations,
                sync.ts = sync with the account
  lib/          plain helpers with no React: dates, shuffle, revision, rich text, guide content…
  hooks/        React hooks
  services/     talking to the server: API URL, sign-in client, sync requests
  providers/    app-wide React context: the signed-in account and its sync
  test-utils/   in-memory database and router mock for tests
  __tests__/screens/   screen tests (tests can't live in app/, every file there is a route)
```

Unit tests sit next to their code in `__tests__/` folders. Import with the `@/` alias (`@/components/ui`,
`@/data/decks`), not relative paths.

## Consistency and statistics

Everything is worked out on the device, so it works for guests and offline.

- **Recorded:** `study_days` (cards and seconds per day, per device; streaks and totals use it) and
  `study_events` (`review`, `session`, `reading`, `goal`; added from schema v18, so accuracy, sessions,
  subjects' review history and due dates start from that version). Both sync.
- **Worked out, never stored** (so devices can't disagree, and nothing is awarded twice): streaks and freezes
  (`lib/streaks.ts`), spaced repetition (`lib/srs.ts`), goals, consistency score, challenges, achievements,
  reports and tips. Each file states its rules.
- **Screens:** the overview (`app/stats.tsx`, opened from Home's Consistency heading, with its own colours in
  `components/stats/dashboard-theme.ts`), `app/consistency.tsx` and `app/progress/`. A "subject" is a deck.
- **AI apps** read the numbers with the MCP tool `get_study_stats`; the server repeats the streak and
  spaced-repetition rules (`backend/src/mcp/stats.ts`), so change both together.
- **Reminders** and the other phone notifications are local (`expo-notifications`, a native module): they need a
  build with it, and older builds show a message instead. Not available on the web. See
  [Notifications](#notifications).
- **Quizzes:** `app/progress/quizzes.tsx` (`lib/quiz-stats.ts`) shows scores by topic (what a quiz was made from),
  improvement and attempts by week. Only full attempts count; retries of missed questions don't.
- **Learning insights** (`app/progress/insights.tsx`, `lib/learning.ts`): overview, strong and weak topics (subjects
  and quiz topics, the same thresholds: 10+ answers, 80%+ strong, under 60% needs work), revision recommendations,
  consistency, the last 7 days against the 7 before, and next actions. "Explain with AI" sends only that snapshot
  to the server's `learning_insights`, which strips anything the numbers don't back up.

When releasing, deploy the server before the app: an older server rejects a sync that contains `study_events`.

## Study assistant

A chat with the AI about the student's notes (signed-in only, like the rest of the in-app AI).

- **Screens:** `app/assistant.tsx` (the chats) and `app/assistant/[id].tsx` (one chat; `new?noteId=…` or
  `new?folderId=…` starts one about a note or folder). Opened from More → Study Assistant and a note's menu
  → Ask about this note.
- **What the AI reads** is picked on the device (`lib/assistant.ts`): all of one note, or, for a folder or all
  notes, the notes sharing the most words with the question and the one before it (titles count most), within a
  size budget. Each goes as a short ref (`N1`) that the answer cites; the app turns refs back into note links.
- **Answers say where they came from** (`basis`): from your notes, notes plus general knowledge, general
  knowledge, or not found in your notes. The server's `chat` action asks for this and won't let an answer
  claim to be from notes it doesn't cite.
- **Saved** in `ai_chats` (schema v21), one row per chat with its messages as JSON, synced like everything
  else. Any answer can be saved as a note (author "StudyMeAI AI").

When releasing, deploy the server before the app: an older server rejects a sync that contains `ai_chats`.

## Smart summarizer

`app/summarize.tsx?noteId=…` or `?folderId=…`, from a note's menu → Summarize, or Notes → select one note or
folder → More → Summarize with AI. Six formats (quick, detailed, exam preparation, key points, definitions,
last-minute revision) in three lengths. A folder's notes are put together oldest first, each under its title,
up to 90,000 characters (`lib/summaries.ts`); the screen says when only the first notes fit. The result is
checked, then saved as a new note in the same folder, or as a tab on the note. The server keeps summaries, so
asking again gives the same one without using a daily request; Regenerate asks for a new one.

## Quizzes

AI quizzes from a note, a folder, or several selected notes (`app/quiz-new.tsx?noteId=…|folderId=…|noteIds=a,b`),
from More → Quiz, a note's menu → Make a quiz, or Notes → select → More → Make a quiz (from these).

- **Making:** pick the kinds of question (multiple choice, true/false, fill in the blank, short answer, long
  answer, conceptual), how many and how hard. The server checks every question (see `quiz` in
  backend/README.md); the student then sees each one with its answer, removes any they don't want, and saves.
- **Taking** (`app/quiz-play.tsx`): one question at a time, with the explanation after checking. Multiple
  choice, true/false and fill in the blank are marked on the device (`lib/quiz.ts`; a filled-in word matches
  in any case or punctuation, or one of the accepted answers). Written answers show the model answer and its
  key points, and the student marks themselves: got it (1), partly (½) or missed it (0). No AI is used to mark.
- **Afterwards:** the score and the questions to go over; "Retry" asks only the questions whose latest
  answer wasn't right. Each quiz's screen (`app/quiz/[id].tsx`) shows past scores and the questions most
  often missed.
- **Saved** in `quizzes` and `quiz_attempts` (schema v22), synced; deleting a quiz deletes its attempts.

When releasing, deploy the server before the app: an older server rejects a sync that contains quizzes.

## Flashcard coach

`app/card-coach.tsx[?deckId=…]`, from a deck's **Flashcard coach** button or Insights → Get help with hard cards.

- **Facts by fixed rules, not AI** (`lib/card-coach.ts`): the hard cards are `difficultCards` from the review
  history (Hard last time, or Hard twice or more, and not mastered since), each with "Hard N of M reviews";
  "due today" comes from the spaced-repetition schedule (`lib/srs.ts`).
- **AI help:** Explain differently (simpler, example, analogy, why it's true, memory aid), which can be added
  under the card's answer; Make related cards for the hard ones; Make cards on a topic (`app/ai-cards.tsx`).
  New cards are checked, edited or unticked before they are added, and cards the deck already has aren't made
  again.
- **Never touched:** a card's reviews and schedule. Adding an explanation only changes its back; reviews are
  stored separately (`study_events`) and spaced repetition replays them, so nothing is reset.

## Learning paths

A goal ("learn Python for data analysis") becomes a roadmap, a calendar and practice that adjusts to how the
student does. From More → Learning Paths or AI tools; screens in `app/paths*`.

- **Roadmap** (`path_plan`, `lib/path-plan.ts`): stages → modules → topics and projects with objectives,
  prerequisites and time, checked on the server and previewed (and trimmed) before it starts. Stored one row
  per node in `path_nodes` (schema v23, with `learning_paths`, `path_sessions`, `path_exercises`,
  `exercise_attempts`, `path_decisions`; all synced, rules in `data/paths.ts`).
- **Calendar** (`lib/path-schedule.ts`, `data/path-calendar.ts`, no AI): each topic's time split into
  learning, practice and a quiz, revision 1, 3 and 7 days later, placed on the student's days in their study
  times (one or more a day, e.g. 11:00–12:00 and 19:00–20:00; `availability.windows`, older paths' single
  `from`/`to` read as one), with breaks, in roadmap order, never overlapping and never across two times. Missed sessions are kept as `missed` and made up;
  studied, skipped and hand-moved ones are never touched; pausing doesn't count as missing. When the app opens
  (`PathCalendarKeeper`), paths that missed something are planned again and session reminders are set
  (`services/path-alerts.ts`; the study reminder only replaces its own notifications).
- **Lessons** are notes in "Learning paths / <path>", with their key points as a tab. **Exercises** come from
  `path_exercises`; coding ones run in a sandbox (`lib/code-runner*.ts`, `components/paths/code-sandbox*.tsx`):
  JavaScript directly, Python on Pyodide, which `npm install` copies to `public/pyodide/` and the website
  serves at `/pyodide/<version>/`. On the web the sandbox is a module Worker in a sandboxed iframe (an opaque
  origin: no cookies, storage or local database); on phones a hidden web view at `https://sandbox.invalid/`.
  Run checks the visible tests and isn't recorded; Submit runs all of them. Hints and the solution are only
  shown when asked for, and remembered (`spec.revealed`).
- **Mastery is measured, never assumed** (`lib/path-mastery.ts`): passed = the topic quiz at its target and
  the exercises solved without the solution; mastered = passed and still known at a revision check (a quiz,
  or the lesson's flashcards). Opening a lesson only starts a topic. Completion and mastery are shown apart.
- **Adapting** (`lib/path-adapt.ts`, `data/path-adapt.ts`): suggestions from those results, each with its
  numbers (more practice on the mistakes, a simpler lesson, revision, moving on, harder exercises…). Nothing
  changes until the student accepts; a dismissed one returns only with new results.
- **With the rest of the app:** topic quizzes are ordinary quizzes (`source.kind = 'path_topic'`); the path
  has a deck for flashcards from its lessons; finished sessions count in study time and the streak; the study
  assistant can be asked about a path (it gets `journeyContext`); `path_insights` explains progress from the
  measured numbers only.

**Checks:** `npm test`; `npm run check:runner` (the sandbox script with real JavaScript and Python, in Node);
`npm run check:sandbox` (the web sandbox in headless Chrome or Edge: runs code, stops an endless loop, and
can't reach the session, storage or API).

**Releasing:** deploy the server first (new synced tables and AI actions; an older server rejects a sync with
them), then the website (it serves `/pyodide/`, open without the access code), then the app. Session
reminders need a build with expo-notifications, like the study reminder.

## AI tools hub

`app/ai.tsx` lists every in-app AI tool by what it helps with (understand, test yourself, flashcards, write and
plan), with the requests left today and the latest chats. It opens from Home's "Ask AI" bar and More → AI Tools.
Each tool also has its shortcut where it's used: a note's ⋮ → AI tools (one sheet: ask, summarize, quiz,
improve), Notes → select → More, a deck's Flashcard coach, and Stats → Learning Insights. Help → "AI tools in
the app" explains them (`lib/guide.ts`).

## Sharing and exporting notes

A note's **Share** button (in the header where it fits, else first in its ⋮ menu) and Notes → select → More →
**Export** open `components/notes/share-sheet.tsx`:

- **Share a link** (signed in, once the note has synced): a read-only web page of the note and its tabs that
  stays up to date until **Stop sharing** (see "Shared notes" in backend/README.md). A link opens in the app at
  `app/shared/[token].tsx` (from the page's Save a copy, `studyme://shared/<token>`, or Notes → Create → Open a
  shared link), which shows what's in the note and saves a copy.
- **PDF** (the web: **Print or save as PDF**): the note, then each tab on a new page with the answers written out
  (`lib/note-html.ts`; maths as MathML from `lib/math-html.ts`). Phones make it with expo-print and share it; the
  web prints a hidden frame, and the browser's print dialog saves it as a PDF.
- **StudyMe file** (`.studyme`, JSON: `lib/studyme-file.ts`, `data/note-export.ts`): notes with their tabs,
  handwriting, pictures and files, tags and folders. Notes → Create → **Import a file** brings it back into the
  open folder (`.md` and `.txt` files too); a name already used there gets a number, "Physics (2)".
- **Text**: the note and its tabs as plain text, quiz answers at the end, for a message or an email. A browser
  that can't share copies it.

Several picked notes or folders export as one PDF or one StudyMe file.

**Releasing:** deploy the server first (the share routes and the `note_shares` table), then the app. PDFs and
files from a phone need a build with expo-print and expo-sharing; an older build says to update the app, while
links and text still work after an update over the air.

## Notifications

The bell on Home (and More → More tools → Notifications) opens `app/notifications.tsx`; its gear opens
`app/notifications/settings.tsx`, also reached from Study settings.

- **The list** (`lib/inbox.ts`, loaded by `data/notifications.ts`) is worked out from the study history each
  time, like the stats. "Needs you today": AI work that is ready (or failed), the streak (or the daily goal when
  there's no streak), today's path sessions, due cards and Memories, a path that paused itself. "Recent": the
  last 14 days' levels, badges, challenges and XP lost. Each item opens its screen. Only the ids already seen
  are stored (`settings.inbox_seen`, per device); the bell's dot shows while something is new.
- **Phone notifications** are local, planned on the device, nothing sent from a server. Each kind has its own id
  prefix and Android channel (`KINDS` in `lib/notifications.ts`), so planning one replaces only its own: the
  study reminder (weekly, `services/reminders.ts`), path sessions (`services/path-alerts.ts`), and the streak
  saver, due reviews and weekly summary (`services/notifications.ts`). Those three are worked out as if nothing
  more is studied, and planned again when the app opens, comes back and goes to the background
  (`components/notifications/notification-keeper.tsx`). "AI result ready" goes off at once, only while the app
  isn't in front. iOS keeps at most 64; together the kinds use up to 57.
- **Choices** (`settings.notifications`, per device, not synced): each kind on or off, and its time. All are on
  by default, but nothing is scheduled until the phone allows notifications, and the app only asks when the
  student turns one on or taps Allow. A path's session reminders are its own `preferences.notify`.
- **Tapping** a notification opens its `data.url` (in the keeper; a tap that starts the app waits for the
  navigator). With the app in front only session reminders show, as the rest are in the list.
- **Timing** is approximate on Android, which needs a permission the app doesn't ask for to be exact. An alert
  due in the next 5 seconds isn't scheduled, as iOS refuses a time that has passed.

**Releasing:** the app only. A build that has expo-notifications (the study reminder's) gets all of this in an
update over the air; an older build shows the list, and says to update for phone notifications.
