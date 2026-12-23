# StudyMe AI: security test results

| | |
|---|---|
| Date | 2026-12-21 |
| Code | `main` at 8914e32. T-10 and T-11: the SEC-02 fix on branch `clear-reminders-on-sign-out`, before it was committed as 51684a2. The only later change was one test comment, and the two test files, typecheck and lint were run again after it. |
| Machine | Windows 11, Node 22, npm 10 |
| Systems tested | The local working copy only. Nothing was sent to the production server, database, R2, Expo or AdMob. |

Every result below was actually run, unless it says "not run".

## Tests that were run

### T-01: Secrets in tracked files

- **Commands**:
  - `git ls-files | grep -iE '\.env|secret|\.pem|\.key$|\.jks|\.keystore|\.p12|credentials|google-services|service-account'`
  - A `git grep` for key-shaped strings: OpenRouter, Anthropic, OpenAI, AWS, Google API, Resend and GitHub
    keys, private-key headers, Postgres URLs with passwords, and JWTs.
- **Result**: pass.
  - The only tracked env files are `backend/.env.example` and `mobile/.env.example`.
  - The only matches are made-up values in tests (`backend/test/connection.test.ts`, `moderation-probe.test.ts`).
  - `backend/.env` and `mobile/.env` exist on this machine and are ignored by git (`git check-ignore`). Their
    contents were not read.

### T-02: Secrets in git history

- **Command**: `git log --all -p -G "(sk-or-v1-…|sk-ant-api|AKIA…|re_…|-----BEGIN … PRIVATE KEY)"` over all 314
  commits, plus a search for any `.env`, keystore, `google-services` or `.pem` file ever added.
- **Result**: pass. No matches. The only env files ever added are the two `.env.example` files.

### T-03: Dependency advisories (`npm audit`)

- **Command**: `npm audit --json` in `backend/` and `mobile/`.

| Folder | Critical | High | Moderate | Low |
|---|---|---|---|---|
| backend | 1 | 0 | 4 | 0 |
| mobile | 1 | 0 | 22 | 0 |

- **Critical, both folders**: `cross-spawn@7.0.6` (GHSA-ghv9-86vm-4v8m and GHSA-m6qr-m48x-3xhh: command and
  argument injection, Windows only).
  - `npm ls`: in the server it comes through `@modelcontextprotocol/sdk` (stdio client, unused). In the app,
    through eslint, expo CLI tooling, expo-updates' build-time spawn helper and jest.
  - None of it runs on phones or in the Linux server container. A non-breaking fix exists (`fixAvailable: true`).
- **Moderate, backend**: esbuild ≤0.24.2 through drizzle-kit (development tool).
- **Moderate, mobile**: glob, minimatch and test-exclude through jest, jest-expo and `@expo/fingerprint`
  (build and test tools).
- **Not followed**: the suggested "fixes" for these are major-version downgrades (expo 52, jest-expo 56,
  drizzle-kit 0.18).
- **Verdict**: no advisory affects production runtime code. See SEC-18.

### T-04: Resolved Android manifest

- **Commands**:
  - `npx expo config --type introspect --json` in `mobile/`, with `EXPO_NO_DOTENV=1` and
    `EXPO_PUBLIC_API_URL=https://api.studymeai.com`.
  - Expo's Android template unpacked from `node_modules/expo/template.tgz` into the scratch folder.
- **Results**:
  - **Permissions**:
    - Requested: `INTERNET`, `SYSTEM_ALERT_WINDOW`, `VIBRATE`, `READ_EXTERNAL_STORAGE` (max 32),
      `WRITE_EXTERNAL_STORAGE` (max 32), `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`.
    - The third, fourth and fifth are unused (SEC-15).
  - **Application**:
    - `allowBackup="true"`.
    - `fullBackupContent` / `dataExtractionRules` point to SecureStore's rules. Those include only shared
      preferences and exclude `SecureStore`, so the SQLite database and files are not backed up.
    - No `usesCleartextTraffic` in the main manifest: cleartext is off for API ≥28. The template sets it on only
      in its `debug` and `debugOptimized` manifests.
  - **Components**:
    - One exported activity, `.MainActivity` (singleTask). Its intent filters: launcher; `VIEW`/`BROWSABLE` for
      the `studyme` and `exp+flashcards` schemes.
    - The app declares no services, receivers or providers.
  - **Meta-data**:
    - Updates check on every launch from `u.expo.dev/69830183-…`. No code-signing metadata (SEC-13).
    - AdMob `APPLICATION_ID` is Google's sample ID (SEC-16).
  - **Gradle (template defaults)**:
    - `android.enableMinifyInReleaseBuilds=true` (R8).
    - `hermesEnabled=true`.
    - The release build type is not debuggable.
    - EAS signs release builds with the account's upload key; the template's debug keystore is for local builds
      only.
- **Not covered**: the merge of library manifests (AdMob, notifications, image picker…) happens only in a Gradle
  build, so the final permission and component list must be read from a built AAB.
- **Also tried**: `npx expo prebuild --platform android --no-install` in a scratch copy. It was stopped after
  about 10 minutes with no output and changed nothing in the project.

### T-05: Sign-out leaves reminders (PoC for SEC-02)

- **What**: a temporary Jest test, `mobile/src/data/__tests__/zz-security-poc-reminders.test.ts`, deleted
  straight after the run:
  1. Make a deck and an exam reminder in an in-memory database.
  2. Call `clearAccountData`.
  3. List both.
- **Command**: `npx jest src/data/__tests__/zz-security-poc-reminders.test.ts`.
- **Result**: 1 test passed, with the output `after sign-out: decks=0, reminders=1 (Student A: Chemistry final)`.
  The finding is confirmed. `git status` was clean afterwards.

### T-06: Web gate redirect check (PoC for SEC-05)

- **Command**: `node -e` with a copy of `safeNext` from `mobile/worker/index.js`, resolving the result against
  `https://app.studymeai.com`.
- **Result**:
  - `/\evil.example` → `https://evil.example/`
  - `/\/evil.example` → `https://evil.example/`
  - `/notes` → same site
- The finding is confirmed.

### T-07: SQL built from strings

- **Commands**:
  - `git grep -n "sql\.raw\|\.unsafe(\|execAsync(\`…\${"` over `backend/src` and `mobile/src`.
  - A second search for interpolated `getAllAsync`/`runAsync`/`execAsync` in `mobile/src`.
- **Result**:
  - No `sql.raw` or unsafe calls on the server.
  - The app's 12 interpolations are fixed table or column names, plus `PRAGMA user_version` with an internal
    number.
  - Synced columns are filtered through `PRAGMA table_info` (`mobile/src/data/sync.ts:140-200`).
- Pass.

### T-08: Sensitive values in app logs

- **Command**: search for `console.log|info|debug` in `mobile/src` (tests excluded), and for `console.warn|error`
  lines that mention token, cookie, session, password, key or email.
- **Result**: no `console.log`/`info`/`debug` calls. Three `console.warn` lines, none with personal data. Pass.

### T-09: Baseline of the existing security-related server tests

- **Command** (in `backend/`): `npx vitest run test/auth.test.ts test/admin.test.ts test/account.test.ts
  test/members.test.ts test/share.test.ts test/files.test.ts test/storage.test.ts test/sync.test.ts
  test/mcp.test.ts test/password-reset.test.ts test/ads.test.ts test/offers.test.ts test/app-errors.test.ts
  test/images.test.ts`
- **Result**: 14 files, 236 tests, all passed (175 s). Exit 0.

### T-10: SEC-02 regression tests, after the fix

- **Code**: branch `clear-reminders-on-sign-out`. Changed: `mobile/src/data/sync.ts` (`clearAccountData`, line
  407) and `mobile/src/providers/account.tsx` (`forgetAccount`, line 32, used at lines 69, 134 and 153).
- **Commands** (in `mobile/`):
  - `npx jest --runInBand src/data/__tests__/clear-account-data.test.ts src/__tests__/screens/account.test.tsx`
  - `npx tsc --noEmit` and `npx expo lint`
  - `npx jest --maxWorkers=2`, the whole app suite
- **Result**:
  - The two test files: 35 tests, all passed.
  - Typecheck and lint: exit 0, with no errors or warnings.
  - Whole app suite: 183 files, 1,886 tests, all passed (216 s). Exit 0.
- **What the new tests check**:
  - `clear-account-data.test.ts` puts a row in every synced table, made from each table's own columns, then
    checks each table is empty, with nothing left to send and no sync state. It also checks that a Calendar
    exam goes and that this device's settings stay. A fourth test checks that the tables with sync triggers
    are exactly `SYNCED_TABLES`, so a new synced table can't be left uncleared.
  - `account.test.tsx` checks sign-out, switch user, and another account's data found on the device. In each,
    the exam is gone and the phone's notifications are planned again once it is gone. For switch user, that
    happens before the session changes. On sign-out, the reminder and recall banners are told to look again,
    and when they do, the exam and the "Recall me" card are already gone.
- **Limits**: these are Jest tests on Node's SQLite with the notification service mocked. They show that the
  notifications are planned again from an empty Calendar, not that a phone cancels them. That needs the check
  on a phone (see the table below). The deletes run as one call, so no other query can run between them. The
  tests can't show this, because the test database runs each call at once. It rests on expo-sqlite's documented
  behaviour: `withTransactionAsync` doesn't keep other queries out.

### T-11: Mutation check of the SEC-02 fix

- **What**: a script kept outside the repository breaks the fix in one way at a time and runs the two test
  files from T-10. It then writes the original file back. Afterwards, `cmp` against a backup showed both files
  unchanged.
- **Result**: 9 of 9 breakages caught.

| Breakage | Tests that failed |
|---|---|
| The old table list, without `reminders` | 5: sign-out, switch user, other account's data, and 2 `clearAccountData` tests |
| Parents deleted before their children | 2: the foreign keys stop the clear (sign-out, and emptying every table) |
| Notifications not planned again | 3: sign-out, switch user, other account's data |
| Notifications planned before the clear | 3: the same three |
| Switch user clears the rows only, as before the fix | 1: switch user |
| Banners not told to look again | 1: sign-out |
| Banners told before the clear | 1: sign-out |
| Only the Calendar banner told | 1: sign-out |
| Only the recall banner told | 1: sign-out |

## Not run, and why

| Tool or test | Why not | What would be needed |
|---|---|---|
| MobSF, JADX, APKTool, Android Lint on the AAB | No APK or AAB exists here, and building one needs the owner's EAS account | `eas build -p android --profile production` by the owner, then the AAB in a scratch folder |
| Frida, runtime hooking | Needs a built app on a test device | A rooted test phone or emulator with a preview build |
| OWASP ZAP, Burp Suite against the API | Only development or staging may be tested, and there is no staging server | A local server (`npm run dev` on a local database) and proxy tools installed |
| TLS and HSTS check of `api.studymeai.com` | Probing production is out of scope | The owner runs `curl -sI https://api.studymeai.com/health` |
| OSV Scanner, OWASP Dependency-Check, Snyk | Not installed | Installing them; `npm audit` covered the npm side |
| SEC-01 live upload size test | Would store data in the production R2 bucket | Local server with test R2 credentials |
| SEC-10 header behaviour | Needs production logs | The owner searches Railway's logs (see the report) |
| Full server suite | The audit was read-only, and the SEC-02 fix changes only the app (the app suite ran in T-10) | `npm test` in `backend/` (about 7 min), with the first server fix |
| SEC-02 on a phone: the notification cancelled, the banner closed | The fix isn't on any phone yet (it needs a merge and an EAS update) | The manual checks added to `mobile/TESTING.md`, on a test phone after the update |
