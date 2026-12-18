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
  For Google Play (`.aab`): `--profile production`. Both get the server address from `eas.json`: builds made by
  EAS don't get your `mobile/.env`, and expo.dev's environments set no address.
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
6. **Phones**: `eas.json` (preview and production) points at `https://api.studymeai.com`; once that answers, run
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
    calendar/   the Calendar's month, day and time pickers, agenda rows, "what it opens" picker
    notifications/  notification keeper, and the banners that remind while the app is open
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

## Maths in cards and quizzes

Formulas on flashcards (deck lists, study, Memories, favourites, recall, the coach, AI cards), in quizzes
(questions, options, explanations, answers) and in learning-path exercises are typeset like a textbook's.

- **Showing:** `components/ui/math-text.tsx` (`MathText`, a drop-in for `<Text>`) and `RichText` with
  `plainMath`. A formula that is a whole line (or a whole quiz option) is shown full size. In a preview of a
  line or two, formulas are readable text so the line can end in "…".
- **Written as plain text** (`lib/plain-math.ts`): cards saved before LaTeX, like "μᵣ = Σf(x − x̄)ʳ / N",
  "2H₂ + O₂ → 2H₂O" or "x = (−b ± √(b² − 4ac)) / 2a", are turned into LaTeX when shown (chemistry with
  mhchem's `\ce`); nothing saved is changed. Notes aren't: they typeset only the LaTeX in them. The server asks
  the AI to write formulas in LaTeX on cards and in quizzes (`CARD_MATHS` in backend/src/mcp/formatting.ts).
- **The web** shows KaTeX's HTML (`components/ui/formula.web.tsx`), with KaTeX's stylesheet and fonts, which
  `npm install` copies to `public/katex/<version>/` (`scripts/copy-katex.mjs`).
- **Phones** draw each formula as an SVG picture from KaTeX's own layout and KaTeX's font outlines
  (`lib/math-svg.ts`, `components/ui/formula.tsx`), shown with expo-image like a diagram. `npm install` makes
  the outlines (`scripts/build-math-glyphs.mjs` → `lib/math-glyphs.generated.ts`, not in git).
- Screen readers hear a formula as text (`spokenMath`, `latexToText`).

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
- **Skipping a step** (`lib/path-skip.ts`, `data/path-skip.ts`): Learn it, Practise and Pass the quiz can be
  skipped when the path allows it (`preferences.allowSkip`, chosen when the path is made and in its settings;
  on when missing). The skip is kept as `details.skipped` on the node, so it needs no table of its own. It costs
  XP (`XP.skippedStep`: 5, 10, 10), worked out like all XP and so given back when the skip is undone or the step
  is done; its sessions leave the calendar, here and when the server plans it (`backend/src/paths/skip.ts`); and
  suggestions stop asking for it. Revising later goes with the practice or the quiz. A skipped step never counts
  as known: mastery is unchanged.
- **Any step with another AI** (`app/paths/[id]/external/[nodeId].tsx`, `lib/external-step.ts`): a prompt to copy
  for the lesson, exercises, quiz or flashcards, and the answer pasted back, checked by the same rules as
  StudyMe AI's (`lib/loose-json.ts` reads JSON copied from a chat), previewed and saved. It works with any AI,
  signed out and without credits. Coding exercises are saved unchecked; Practice runs them before showing them.
- **Adapting** (`lib/path-adapt.ts`, `data/path-adapt.ts`): suggestions from those results, each with its
  numbers (more practice on the mistakes, a simpler lesson, revision, moving on, harder exercises…). Nothing
  changes until the student accepts; a dismissed one returns only with new results.
- **With the rest of the app:** topic quizzes are ordinary quizzes (`source.kind = 'path_topic'`); the path
  has a deck for flashcards from its lessons; finished sessions count in study time and the streak; the study
  assistant can be asked about a path (it gets `journeyContext`); `path_insights` explains progress from the
  measured numbers only.
- **With ChatGPT or Claude** (`components/ai/external-ai-path.tsx`, `lib/path-prompt.ts`): the new path
  screen's second tab (`/paths/new?via=external`, also **Use ChatGPT or Claude** on the empty Learning paths
  screen) turns the same choices as the StudyMe AI tab (goal, levels, study days and times, length; optionally
  learning style, practice, lesson language, syllabus notes, anything else; shared in `lib/path-plan.ts`) and
  the phone's time zone into a prompt to copy or open in the AI app. It answers what the connector's
  `get_user_learning_preferences` would ask first, and asks to see the roadmap before it is saved. The AI app
  plans the path through the StudyMeAI connector (backend/docs/chatgpt-learning-paths.md) and it arrives with
  the next sync; one still in `draft` shows **Start this path**. The tab sits outside `AiGate`, so it works
  while StudyMe AI is off, and lists what to ask next (lessons, exercises, progress, moving a session). Help
  topic: `ai-learning-paths` in `lib/guide.ts`.

**Checks:** `npm test`; `npm run check:runner` (the sandbox script with real JavaScript and Python, in Node);
`npm run check:sandbox` (the web sandbox in headless Chrome or Edge: runs code, stops an endless loop, and
can't reach the session, storage or API).

**Releasing:** deploy the server first (new synced tables and AI actions; an older server rejects a sync with
them), then the website (it serves `/pyodide/`, open without the access code), then the app. Session
reminders need a build with expo-notifications, like the study reminder.

## Pop-ups

Questions, messages and short notices are the app's own, the same on phones and the web, in light and dark; never
use `Alert`, `ToastAndroid` or `window.confirm` / `alert` (a test checks that). Anything can open one, also code
outside a screen:

- `confirm(title, message, 'Delete')` (`lib/confirm.ts`): a yes/no question, answered as a promise. The yes button is
  red; pass `'default'` as the fourth argument when nothing is lost. Cancel, Back, Escape or a tap outside is a no.
- `tell(title, message)` (`lib/dialogs.ts`): a message with OK, for what went wrong; `'done'` as the third argument
  for how something turned out.
- `toast('Card added to Biology')` (`lib/dialogs.ts`): a few words that go away by themselves.

`components/ui/dialog-host.tsx`, once in the root layout, draws them over every screen and every other pop-up, one
at a time. An iPhone shows only one `Modal` at a time from the root, so there it uses react-native-screens'
`FullWindowOverlay` (tests and the web can't show that: check it on a phone after changing it).

## AI tools hub

`app/ai.tsx` lists every in-app AI tool by what it helps with (understand, test yourself, flashcards, write and
plan), with the AI credits left today and the latest chats. It opens from Home's "Ask AI" bar and More → AI Tools.
Each tool also has its shortcut where it's used: a note's ⋮ → AI tools (one sheet: ask, summarize, quiz,
improve; a handwritten note's ⋮ → Type it with AI instead), Notes → select → More, a deck's Flashcard coach,
and Stats → Learning Insights. Help → "AI tools in
the app" explains them (`lib/guide.ts`).

**While AI works on a note** (`services/note-ai-jobs.ts`): the reader's Ask AI pop-up and the note's AI screen
(`app/note-ai.tsx`) ask through a store outside the screens, so closing them doesn't stop it. The bar over the
note (`components/notes/note-ai-bar.tsx`) shows it working, ready or failed, and opens it again. It is in memory
only: closing the app drops it.

**Undo and Redo** (`services/ai-edits.ts`): a change AI makes to a note's or a tab's text is saved through
`changeWithUndo`, which keeps the text before and after it (in memory, up to 20 steps for each text). The
student's own changes in the reader after it are steps too. If the text was changed anywhere else since (the
editor, a sync), the history is dropped, so undo never takes back something newer. Save new AI changes to a
note through it as well.

## Plans and AI credits

The server decides everything (backend/README.md, "Plans" and "AI credits"); the app only shows it.

- **Your plan** (`components/account/plan-card.tsx`, on the Account tab between progress and settings): the
  plan, its free trial and when it ends, and today's use as bars: AI credits used of the day's, file storage,
  and changes ChatGPT or Claude made (no bar without a daily limit). Credits carried over show on a plan with
  rollover (Pro Max). A plan paid for through Google Play says when it renews or ends, and once a paid plan has
  ended, file storage says until when the files over Free's are kept. It comes from `GET /api/plans/mine`
  (`services/plans-api.ts`) and is left out when the
  server has no plans yet (an older server), so the app can ship before or after it. Pull to refresh reloads it;
  an AI request marks it out of date.
- **Plans** (`app/plans.tsx`, URL `/plans`, also for guests): every plan from `GET /api/plans`, its price in
  rupees and what it gives a day, with yours (or your free trial) marked, and New learning paths and Memories on
  the plans that have them, and "A few ads, never while you study" on Free ("No ads" on paid plans). The features
  nothing checks yet aren't listed. Nothing can be bought: a
  PLACEHOLDER for Google Play billing (Gate 4): the server's side is built and off, the Buy buttons aren't built
  (backend/docs/billing-design.md). Links to
  the terms and privacy policy are PLACEHOLDERs too (sign-up, Account settings, Plans; backend/docs/legal).
- **Feature locks** (`lib/features.ts`; the server's are in backend/README.md, "Feature locks"). Below a plan with
  them (Plus and up at launch for learning paths and Memories, Starter and up for study sounds):
  - **New learning path** (`app/paths/new.tsx`): says which plan it needs, with See plans, instead of both ways of
    planning one (StudyMe AI, ChatGPT or Claude). Paths already there keep working.
  - **Memories**: a quiz's Memories switch (`app/note-tab.tsx`) is off and can't be turned on, with what it needs
    and See plans; a quiz already in Memories stays in and can be taken out. Saving keeps a new quiz out of
    Memories however it was made (AI, Summarize, an import, a file: `data/note-tabs.ts`). The Memories screen says
    the questions in it keep coming back.
  - **Study music and background sounds** (Starter and up, the free trial included): in the sounds sheet
    (`components/study/focus-sound.tsx`, the music button on the study and note screens) the music needs study
    music and the rest background sounds (`soundFeature`, `lib/focus-sounds.ts`). Below it they show with a lock,
    "Study music and background sounds need Starter or higher" and See plans; they don't play or download
    (`providers/focus-sound.tsx` refuses them too), and the Pomodoro timer still works. A sound already playing when
    the plan changes plays on until it's stopped. Plans lists "Study music and background sounds" on the plans
    that have them.
  - **Themes** for notes and flashcards are in the plans (Starter and up) but not built: nothing shows them yet.
  - Which features the student has comes from `components/account/feature-keeper.tsx` (on every screen, in
    `app/_layout.tsx`): their plan, or Free's for a guest, kept in `services/feature-locks.ts`. **While it isn't
    known** (checking the session, offline, an older server) **nothing is locked**; the server still refuses a new
    path's roadmap and AI apps' changes.
- **Credits left** (`components/ai/ai-usage.tsx`) under each AI screen: "Used 2 AI credits · 8 of 10 left today",
  with what's carried over; none left links to Plans.
- **Asking again without paying twice** (`services/ai-api.ts`): every AI request goes with an `Idempotency-Key`.
  When its answer never comes (no connection, a dropped connection, 502–504, still being answered, too many
  requests at once), the key is kept for an hour, so sending the same request again (Try again) gets the server's
  answer without paying twice. A refused request, an answered one, or any other request gets a new key.
- **Still being answered:** sent again while the server is still answering it (409 `still_running`), a request is
  waited for: `runAi` asks again after 5 s, 10 s, then every 15 s, for up to 4 minutes, and then shows the
  server's message as an error. Meanwhile the screen keeps its spinner and label ("Writing your lesson…") with
  that message under it (`AiWorking`'s `action`, `services/ai-waiting.ts`). An AI screen that saves its answer by
  itself must not save the same one twice: the request before may still be running in the app too.
- **The lighter version:** when there aren't enough credits for a request but the lighter (Haiku) version
  would fit, `runAi` asks the student whether to use it (`lib/confirm.ts`) and sends it with `?model=fast`; no,
  and the server's message shows as before. `offerLighter: false` turns the question off.
- Help → "Your plan and AI credits" explains it to students (`lib/guide.ts`).

## Users on one plan

Pro is for up to 3 people and Pro Max for 5, the main account included; the server decides who may do what
(backend/README.md, "Users on one plan"). Each user has their own notes, decks and study history, and they share
the plan's AI credits and storage. Added users have no email or password: they use the app by switching to them on
a device where the main account signed in.

- **On the Account tab** (`components/account/plan-users.tsx`), under Your plan, on a plan for more than one person
  (or with users from before it got smaller): everyone's photo and name; a tap switches to them. Manage users
  opens **Users** (`app/account/users.tsx`, URL `/account/users`), where the main account adds, renames and removes
  them, and anyone switches. Who is on the plan comes from `GET /api/members` (`services/members-api.ts`); with an
  older server the section isn't shown.
- **Switching** (`switchUser` in `providers/account.tsx`, with its questions in `hooks/use-switch-user.ts`) works
  like signing out and in, so only one user's data is ever on the device: it syncs, asks before losing changes that
  couldn't be sent, removes the user's data and files from the device, then asks the server to switch the device's
  session (`POST /api/auth/members/switch`, whose cookie the sign-in client keeps). Nothing syncs from the moment
  the data goes until the session is the new user's; then their data downloads, and the app goes Home. If the
  switch is refused, the same user's data downloads again.
- **An added user** sees "On Asha's plan" where an email would be, only Profile under Account settings (email,
  password, devices, privacy and deleting the account are the main account's), and Your plan says whose plan it is.
  Signing out signs the whole device out: the main account signs in again.
- **Another account's data left on the device** (its session ended elsewhere: signed out from another device, or
  removed from a plan while it was the one using the app) is removed at the next sign-in by someone else, instead
  of being moved into their account as a guest's is (`accountOnDevice` in `data/sync.ts`).

## Ads

On a plan with ads (Free), the phone app shows Google AdMob ads (`react-native-google-mobile-ads`), never while
the student studies. The server decides who sees them, when and what they earn (backend/README.md, "Ads").

- **Break ads** (`lib/ad-breaks.ts`): one full-screen ad at most every 2 hours, only when the student leaves a
  study session, revision, a Memories review or a quiz (`useAdBreakOnLeave`, `hooks/use-ad-break.ts`). None in
  the first 5 minutes after the app opens, none while the app is in the background, and only with an ad already
  loaded: a break that finds none due soon loads one for the next break, so nobody waits for an ad. The server has
  the last word (`POST /api/ads/break`).
- **Rewarded ads** (`components/ads/reward-ad.tsx`): "Watch a short ad for 1 more AI credit", under the AI screens'
  credits line once they are used up, and under **Your plan** on the Account tab. Up to 3 a day. The credit comes
  from Google's signed callback to the server, so the app waits a few seconds for the server to count it, then
  updates the credits; an ad closed early gives nothing. Credits from ads show as "3 of 4 left today (1 from an ad)".
- **Where there are none**: the web app (`lib/ad-sdk.web.ts`), guests, any plan without ads, and phone builds made
  before the ads library: `adSdk()` (`lib/ad-sdk.ts`) loads the library only when its native part is there, so an
  EAS update reaching an older build shows no ads instead of crashing. **Ads need a new build** (`eas build`).
- **Privacy**: every ad is asked for non-personalised only, rated PG. Google's consent form (UMP) shows first where
  the law needs one (EEA, UK); without consent there, no ads are asked for. Set up the consent message in AdMob →
  Privacy & messaging.
- **Setting it up** (until then Google's test ads show: safe to tap, they earn nothing):
  1. Make the app in AdMob (Android, and iOS later), and two ad units: one **Rewarded**, one **Interstitial**.
  2. In `app.json`, replace the sample `androidAppId` / `iosAppId` of the `react-native-google-mobile-ads` plugin
     with the app's own (`ca-app-pub-…~…`).
  3. Set the ad unit ids in `eas.json`'s build `env` (`EXPO_PUBLIC_ADMOB_REWARDED_ANDROID`,
     `EXPO_PUBLIC_ADMOB_BREAK_ANDROID`, and the `_IOS` ones). Without them the test units are used.
  4. On the rewarded unit, turn on server-side verification with the callback URL
     `https://api.studymeai.com/api/ads/reward`, and press Verify URL.
  5. Build again. In the Play Console, answer "Contains ads: yes", and list the advertising ID in Data safety.

## Offers

StudyMeAI makes offers on the server's admin pages, and the server decides who sees which (backend/README.md,
"Offers"): every account, accounts that have never bought a plan, a share of accounts, or whoever has the code or
link, with places and an end day when it likes. The app shows them and takes them.

- **On Plans** (`components/account/offers.tsx`), for a signed-in main account: "Offers for you", each with what it
  gives ("30 days of Pro, free."), its words, the day to take it by and the places left, and "Get 30 days of Pro".
  Taking it (`POST /api/offers/<id>/take`, `services/offers-api.ts`) gives the plan at once: the server's answer goes
  into Plans and Your plan ("From an offer. It ends …"), and the AI credits, ads and offers are asked for again.
- **A code**: "I have an offer code" on Plans opens an offer by its code (`POST /api/offers/unlock`), which then
  shows with the others.
- **A link** (`app/offer/[code].tsx`, URL `/offer/<code>`, or `studyme://offer/<code>`): the server's page at
  `https://api.studymeai.com/offer/<code>` opens it in the app, or the web app. It opens the offer as the code does,
  to take it there; a guest is asked to sign in first, and can come back to it.
- **Who sees none**: guests, and users added to a plan (the main account takes offers for the plan; the server
  refuses them too). An offer that sells a plan for less through Google Play isn't listed: PLACEHOLDER (Gate 4,
  billing), as nothing can be bought in the app yet; the server keeps those back while billing is off.
- An older server (no `/api/offers`) means no offers, and nothing says so.

## Type with AI (handwriting to typed notes)

`app/handwriting-ai.tsx?noteId=…[&from=ai]` types out a handwritten note with StudyMe AI (signed in). It opens
from a handwritten note's ✨ button (beside Edit) and its ⋮ → Type it with AI, from AI tools → Type your
handwriting (a picker of handwritten notes; `from=ai`), and from the AI screens that read typed text (improve,
summarize), which offer it instead of turning the note away.

- **Reading:** the student picks Tidy study note or Word for word, and can add wishes (the language, what the
  arrows mean). `lib/handwriting-ai.ts` sends the pages' lines, lighter (no pen pressure, points that make no
  visible difference dropped), a few pages at a time (at most 4 pages, 3 pages' worth of writing or 900,000
  characters a part) to the server's `read_handwriting` action, which draws them as pictures for a model that
  reads them (see backend/README.md). Each part shows its progress and uses AI credits; if one fails, what is
  typed so far is kept and **Carry on** reads the rest.
- **Checking:** the typed text, with a count of the `[?]` words the AI couldn't read, and **My handwriting** to
  look at the pages again.
- **Saving:** **Make this a typed note** (`typeOutNote` in `data/note-pages.ts`) makes the note plain with that
  text and keeps the handwriting as one of its handwriting pages (`hw:original`; `hw:original-2` and so on if it
  is typed out again), so it shows after the text under My handwriting, syncs and exports like the others. It
  does nothing if the note isn't handwritten any more (typed out on another device meanwhile). The bin on that
  page (`app/note-page.tsx`) deletes the writing and leaves the typed text. **Save as a new
  note** keeps the handwritten note and adds "<title> (typed)" beside it. Help: the `handwriting` topic in
  `lib/guide.ts`.

**Releasing:** deploy the server first (the `read_handwriting` action; set `AI_VISION_MODEL` if `AI_MODEL` can't
read pictures), then the app. Nothing native is new, so an update over the air is enough.

## Import handwritten notes (photos and PDFs to a note)

`app/handwriting-import.tsx[?folderId=…][&importId=…]` makes a typed note from notes written on paper (signed
in). It opens from Notes → Create → **Import handwritten notes** (into the open folder), the **+** menu, and AI
tools. The server does the reading in the background (`/api/handwriting`, see "Importing handwritten notes" in
backend/README.md); the app only sends the files and shows what the server made, then saves the note itself.

- **Pages** (`components/handwriting-import/import-setup.tsx`): **Take a photo** (asks for the camera first;
  not on the web), **Choose photos** (several, in the order tapped) and **Choose PDFs** (several), from
  `lib/attachment-files.ts`. Each file is uploaded as soon as it is picked: the import is made with the first
  one (`importApi.create`, with an id from the app, so asking twice makes one), then each file is added, PUT to
  its upload link and checked by its contents on the server; a PDF then shows each of its pages. Pages move
  with the arrows and come off with ✕ (a file with no pages left is taken off the server). Up to 20 pages and
  20 files (the server's limits, from `GET /api/handwriting`). A refused file says why and blocks the import
  until it is removed or tried again.
- **Choices:** Exact transcription, Structured notes, Clean notes or Exam-ready notes, and the options (summary,
  Key points, Q&A and Quiz tabs, formulas, drawings, keep the original pages), a title and the folder. The
  estimate of AI credits comes from the server; with too few left today the import can't start.
- **Reading** (`import-progress.tsx`): tapping Import waits for uploads still under way ("Uploading files"),
  then starts it. The steps (Preparing pages, Recognizing handwriting with the page, Organizing content,
  Checking recognition quality, Preparing your digital note, Completed) and a progress bar come from polling
  the import. **Cancel import** stops it; a stopped one can **Try again** / **Carry on** (pages already read
  aren't paid for again) or start again with other pages. The student can leave: the import carries on, and the
  screen lists recent unsaved imports to pick up (`importApi.list`). Leaving before it starts throws the draft
  and its files away.
- **In the notes list** (`imports-banner.tsx`, in `components/notes/folder-browser.tsx` above the row with
  **New**): imports not saved yet (being read with the step, page and a bar; **Ready to check**; **Stopped**),
  each opening the import. At the top level every one; inside a folder the ones whose note goes in it (the
  list's `folderId`). Up to three, then **See all**. Asked again when the list comes back on screen, and every
  5 seconds while one is being read and the list is on screen. Not for a guest. Hidden while selecting.
- **Checking** (`import-review.tsx`): page by page, the typed text (`RichText`) beside the original (side by side
  from 900 points wide, else a Typed / Original page switch). Words the AI wasn't sure of (`[[?word]]`) and
  couldn't read (`[?]`) are highlighted and listed with the text around them: **Looks right**, **Change it** or
  **Type it**; **Edit the text of this page** edits it all. The server's checks (formulas, missing parts, numbers
  that changed, poor photos) are listed per page. Drawings show with their source: the student's own drawing cut
  from the photo, a picture from Wikimedia Commons with its author and licence (and a link to its page), or one
  redrawn by AI; each can be left out. Tabs, the summary and keeping the original pages can be switched off.
- **Saving** (`data/handwriting-import.ts`): one transaction makes the note (plain, by `AI_AUTHOR`), its tabs and
  its attachments. Their `remote_key` is the stored file, so sync never uploads them again; the note's
  `:::image <file id>` lines find them by it. Photos picked on this device are kept from where the picker left
  them; the rest are downloaded now, or by the next sync if that fails. Guesses left unchecked are saved as
  "word [?]", a page that couldn't be read says so, and drawings become their pictures (`lib/handwriting-import.ts`
  `noteBody`). Then `POST …/saved` tells the server which files the note uses, so it keeps them and removes the
  rest. Help: the `import-handwriting` topic in `lib/guide.ts`.
- **Deleting a photo afterwards:** the bin in the note's full-screen viewer (`components/ui/image-viewer.tsx`, shown
  when it gets `onDelete`) asks first, then takes off the image and its `:::image` lines (`deleteNoteImage` in
  `data/notes.ts`). It works for any image in a note; PDFs come off in the editor.

**Releasing:** deploy the server first (migration `0010_handwriting_imports` and the `/api/handwriting` routes),
then the app. Nothing native is new (expo-image-picker already asks for the camera), so an update over the air
is enough.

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

## Voice typing

A microphone beside a text box opens a sheet (`components/ui/voice-input.tsx`) that listens, shows the words as
they come, and adds them where the cursor was (or at the end). It's in every `RichTextInput` toolbar (note text,
Cornell notes and summary, note tabs, card answers; `voice="note"` where it's a study note), and beside a note's
title, Cornell cues, a card's question, a note tab's questions, the study assistant's box and the AI screens'
longer boxes (`AiField` with `multiline`).

- **Hearing** is the phone's or browser's own recognizer, through expo-speech-recognition (`services/speech.ts`,
  `hooks/use-dictation.ts`): Android's SpeechRecognizer (usually Google's), Apple's on iPhones, and the Web
  Speech API in Chrome, Edge and Safari. It's free and works signed out; the sound goes to Google or Apple, not
  to StudyMeAI. `lib/dictation.ts` puts the recognizer's results together, turns "comma", "full stop", "new
  paragraph"… into marks in English, and fits the words into the box (spaces, capitals, one line for a title).
- **Languages:** 44 to speak (`SPEECH_LANGUAGES`), starting with the phone's. The choice, and the ones below, are
  kept on the device (`settings.voice_typing`, not synced).
- **StudyMe AI** (signed in): "Write as" My words, Tidied up or Study notes (in a note), and "Write in" another
  language, through the server's `voice_text` action (`AI_FAST_MODEL`; study notes `AI_MODEL`). The student
  checks the result before adding it, or adds their own words instead.
- **Where it can't:** a browser without speech recognition (Firefox) shows no microphone. A phone build from
  before voice typing shows it and says to update the app: the native module is looked for first
  (`requireOptionalNativeModule`), like sharing's.

**Releasing:** deploy the server first (the `voice_text` action), then the app. Phones need a new build for voice
typing (expo-speech-recognition, with its microphone and speech recognition permissions in `app.json`); an older
build that gets this in an update over the air says to update. The web app works once it's deployed.

## Calendar and reminders

More → Calendar Reminder (or the calendar at the top of Home) opens `app/calendar.tsx`: a month to plan
revision days on, with what's on each day below it. Adding or editing is `app/calendar/reminder.tsx`.

- **Reminders and exams** are the student's own, one row each in `reminders` (schema v27, synced; rules in
  `lib/calendar-reminders.ts`, storage in `data/calendar-reminders.ts`). Each has a local day and minute (or
  all day, like path sessions, so 17:00 stays 17:00 when the clocks change), can repeat (every day, chosen
  weekdays, or monthly on the same date, the last day of a shorter month) until a day, and can open something:
  a deck (straight into studying), note, folder, quiz, learning path, the flashcards due, or Memories. Ticked-off
  days are kept per reminder (`done_days`, the last 120 days), and a snooze from the banner as `snooze`.
- **Exams** can plan revision days: ordinary reminders before it (2 weeks, 1 week, 3, 2 or 1 days), with
  `parent_id` = the exam, opening what the exam is about. Deleting the exam deletes them too.
- **Study sessions** are reminders of kind `study` with an end (`end_minute`, schema v28): a time to study a
  subject, e.g. Maths from 9:30 am to 11:00 am. `app/calendar/study.tsx` adds several at once (each the next
  starting when the one before ends; they share the day, the repeat and the reminder, and can't overlap) or
  edits one; `app/study-sessions.tsx` (More → Study Sessions, or the book on the Calendar) lists today's, with
  Now and a tick, and every one still to come. They notify "It's time to study" with "Maths 9:30 am – 11:00 am"
  (or "Study session in 10 min" when set to remind before), times written the 12-hour way (`clock12`). In the
  app the banner (Snooze, Start or Got it) goes once the session is over. A row marked `study` without a
  sensible end reads as a reminder.
- **The rest of the Calendar** is worked out each time, like the stats (`lib/calendar.ts`, loaded by
  `data/calendar.ts`): active paths' sessions, "Recall me" cards at the minute they come back (those waiting
  from earlier days on today), flashcards and Memories questions coming due by spaced repetition (today has
  everything due by today), and what was studied. Each kind has a colour and a filter (`settings.calendar_filters`,
  saved as the hidden ones so a filter added later shows).
- **Reminding:** a phone notification at each reminder's time, or before it (10 min to a week; all-day ones
  count from 09:00), planned for the next 14 days, at most 20 (`reminderAlerts`, kind `calendarReminder`).
  With the app open, `components/notifications/reminder-keeper.tsx` shows a banner when one comes (Done,
  Snooze 10 min, Study/Open; Got it for an exam), waiting while the student is studying or in a quiz; a banner
  closed stays closed on that device (`settings.reminder_rings_seen`). On the web it's the banner, and the
  browser's own notification while the tab is hidden. It and the "Recall me" banner share
  `components/notifications/reminder-banner.tsx`, stacked at the top. Today's reminders, exams in the next
  week and Recall me cards that are ready are in the Notifications list too.
- **Where reminders start:** the Calendar's Add button, a deck's alarm button, a note's ⋮ menu, a quiz. "Recall
  me…" at a picked day and time: in a study session's Recall me sheet, on a card's ⋮ in a deck (or on selected
  cards), and to move a card on the Recall me screen (`components/calendar/when-sheet.tsx`).
- **Plan with AI** (Add → Plan with StudyMe AI, or with ChatGPT or Claude; `app/calendar/plan.tsx`,
  `lib/calendar-plan.ts`): the student says what to be reminded of in their own words ("my chemistry exam is on
  the 15th at 9, help me revise"; examples to tap). StudyMe AI (`plan_reminders`, backend/README.md) turns it into
  reminders and exams, linked to the decks, notes, folders, quizzes and paths it is told about by name
  (`listReminderTargets`; the ids stay on the phone), and shows them to check and untick before they are added,
  with an exam's revision days (`created_by` = `AI_AUTHOR`). The other tab builds the same request as a prompt
  for ChatGPT or Claude, with the phone's time zone, to copy or open there: they add reminders through the
  StudyMeAI connector (`list_reminders`, `add_reminders`, `update_reminders`, `delete_reminders`), and the rows
  arrive with the next sync like any other change, showing the AI app's name.

**Releasing:** deploy the server first (a new synced table; an older server rejects a sync with it), then
the app. Phone notifications need a build with expo-notifications, like the study reminder.

## Notifications

The bell on Home (and More → More tools → Notifications) opens `app/notifications.tsx`; its gear opens
`app/notifications/settings.tsx`, also reached from Study settings.

- **The list** (`lib/inbox.ts`, loaded by `data/notifications.ts`) is worked out from the study history each
  time, like the stats. "Needs you today": AI work that is ready (or failed), the streak (or the daily goal when
  there's no streak), exams in the next week and today's Calendar reminders not ticked off, today's path
  sessions, Recall me cards that are ready, due cards and Memories, a path that paused itself. "Recent": the
  last 14 days' levels, badges, challenges and XP lost. Each item opens its screen. Only the ids already seen
  are stored (`settings.inbox_seen`, per device); the bell's dot shows while something is new.
- **Phone notifications** are local, planned on the device, nothing sent from a server. Each kind has its own id
  prefix and Android channel (`KINDS` in `lib/notifications.ts`), so planning one replaces only its own: the
  study reminder (weekly, `services/reminders.ts`), path sessions (`services/path-alerts.ts`), and the streak
  saver, due reviews, weekly summary, Recall me cards and Calendar reminders (`services/notifications.ts`). Those three are worked out as if nothing
  more is studied, and planned again when the app opens, comes back and goes to the background
  (`components/notifications/notification-keeper.tsx`). "AI result ready" goes off at once, only while the app
  isn't in front. iOS keeps an app's 64 soonest; the kinds can ask for more together (path sessions up to 40,
  Recall me 30, Calendar reminders 20), but each is planned again as the app is used, so the nearest are kept.
- **Choices** (`settings.notifications`, per device, not synced): each kind on or off, and its time. The
  Calendar reminders and Recall me switches also turn off their banners inside the app. All are on
  by default, but nothing is scheduled until the phone allows notifications, and the app only asks when the
  student turns one on or taps Allow. A path's session reminders are its own `preferences.notify`.
- **Tapping** a notification opens its `data.url` (in the keeper; a tap that starts the app waits for the
  navigator). With the app in front only session reminders show, as the rest are in the list (Calendar
  reminders and Recall me cards have their own banner).
- **Timing** is approximate on Android, which needs a permission the app doesn't ask for to be exact. An alert
  due in the next 5 seconds isn't scheduled, as iOS refuses a time that has passed.

**Releasing:** the app only. A build that has expo-notifications (the study reminder's) gets all of this in an
update over the air; an older build shows the list, and says to update for phone notifications.
