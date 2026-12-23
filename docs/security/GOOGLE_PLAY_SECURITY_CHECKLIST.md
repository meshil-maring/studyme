# StudyMe AI: Google Play security checklist

| | |
|---|---|
| Date | 2026-12-21 |
| Based on | `SECURITY_AUDIT_REPORT.md` (code at 8914e32) |
| Release verdict | **Not ready yet.** One potential High (SEC-10) is unresolved, the release has sample AdMob IDs, and no release AAB has been inspected. |

**How to read the boxes**:

- `[x]`: verified in this audit, with the evidence named.
- `[ ]`: not done, or not verified.
- `[~]`: partly verified.

## Checklist

- [x] **The production build is not debuggable.** The Expo template's release build type is not debuggable, and
      WebView debugging is on only in `__DEV__`. To check again in the AAB.
- [x] **HTTPS is enforced.** No cleartext in the release manifest. The production and preview profiles use
      `https://api.studymeai.com`, and `src/services/__tests__/api.test.ts` pins this.
- [x] **No hardcoded privileged secrets.** T-01 and T-02. The bundle holds only `EXPO_PUBLIC_API_URL`.
- [x] **No insecure certificate validation.** No custom trust managers, no pinning, no
      `rejectUnauthorized: false` in app code.
- [~] **Exported Android components reviewed.** Only `.MainActivity` is declared (T-04). Library components
      must be checked in the merged manifest of the AAB.
- [x] **Deep links validated.** `studyme://shared/<token>` reads only from our API. `studyme://offer/<code>` is
      checked by the server. Note links open only `http(s)`.
- [x] **Secure token storage.** The Better Auth session is in `expo-secure-store` (Android Keystore) and left
      out of backups.
- [x] **Sensitive logs removed.** T-08.
- [x] **Backup configuration reviewed.** Only shared preferences are backed up, without SecureStore. The
      database and files are not backed up.
- [~] **WebViews secured.** The sandbox is isolated. The DOM reader uses Expo's file-access defaults (SEC-12,
      hardening).
- [~] **Authentication and authorization tested.** 236 existing tests pass (T-09). Rate limiting behind
      Cloudflare is unverified (**SEC-10**).
- [x] **User data isolation verified.** There are no institutions. Account and plan isolation were checked
      route by route (report section 6).
- [~] **File upload and download security tested.** Ownership, keys and types are fine. Unfinished uploads are
      unbounded (**SEC-01**).
- [x] **Dependencies scanned.** `npm audit` (T-03). No runtime advisories. `cross-spawn` patch pending (SEC-18).
- [ ] **Unnecessary Android permissions removed.** `SYSTEM_ALERT_WINDOW` and the external storage permissions
      are still requested (**SEC-15**).
- [x] **Production API endpoint configured.** `eas.json` production `env`.
- [~] **Release signing secured.** EAS manages the upload key. Turn on Play App Signing in the Play Console.
      Owner to confirm two-factor sign-in on Expo and Google accounts.
- [ ] **Account deletion and privacy requirements reviewed.**
  - In-app deletion exists.
  - Play's web deletion link is missing.
  - The privacy policy and terms are placeholders (B6).
  - The data inventory needs the ads section (**SEC-21**).
- [~] **Security regression tests pass for the fixes.** SEC-02's tests and the full app suite pass, locally
      (T-10, T-11) and in GitHub Actions on `main` at dba7346 (run 50750791093). No other fixes yet.
- [ ] **Release AAB inspected.** No AAB built (T-04).
- [ ] **No unresolved Critical or High.** SEC-10 must be checked in Railway's logs and fixed, or ruled out.

## Release blockers that are not vulnerabilities

- [ ] Real AdMob app and ad unit IDs (**SEC-16**).
- [ ] Data safety form:
  - **Collected**: email, name, profile photo, study content (notes, flashcards, AI chats), crash reports, the
    advertising ID (AdMob), app interactions (ads), approximate location if AdMob infers it.
  - **Encrypted in transit**: yes.
  - **Users can ask for deletion**: yes, once the web link exists.
- [ ] Target audience and content: if under-13s are in scope, Families Policy rules apply to AdMob (child-directed
      tagging, no advertising ID).
- [ ] Package id `com.revisionflashcards.app`: decide before the first upload, because it can't change later.

## Before pressing "Release"

1. Build the AAB with the production profile.
2. Run MobSF static analysis on it.
3. Read the merged manifest: `bundletool dump manifest --bundle app.aab`.
4. Check that the permission list matches the Data safety form.
