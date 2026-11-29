# StudyMe app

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

## Folders

```
src/
  app/          screens; each file is a route (Expo Router). (tabs)/ is the bottom tab bar
  components/
    ui/         the shared kit: buttons, icons, colours (index.tsx), sheets, forms, rich text, tips
    cards/      flashcard pieces: flip card, attachments, audio recorder
    study/      study session, auto-next picker, activity grid
    notes/      folder browser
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
- **Reminders** are local notifications (`expo-notifications`, a native module): they need a new build, and older
  builds show a message instead. Not available on the web.
- **Not built:** quiz statistics (there is no quiz feature yet).

When releasing, deploy the server before the app: an older server rejects a sync that contains `study_events`.
