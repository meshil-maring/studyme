# Native handwriting engine (Android): assessment and proof-of-concept plan

*2026-12-24 · The proof of concept is approved and built (section 12); everything else is still a
proposal · Android first, iOS later*

No code, dependency or build setting was changed to write this assessment. The findings come from
this repository (branch `ink-toolbar-look`) and from the published packages, checked on 2026-12-24
(sources in section 14). The proof of concept came after it. Section 12 says what it changed.

## 1. Summary

- **Recommendation: our own Kotlin module on AndroidX Ink 1.0.0.** A local Expo module
  (`mobile/modules/ink-canvas`) does the drawing, erasing, selecting, zooming and undo in Kotlin.
  React Native keeps the notebook screens, the toolbar, saving and sync. Pen movements never go
  through JavaScript.
- **No build settings need to change.** The app already meets everything AndroidX Ink needs
  (minSdk 24, compileSdk 37, AGP 9.2.1, Kotlin 2.2). Its native library supports 16 KB pages and
  adds about 1.2 MB per phone.
- **Not `react-native-inkpad`.** It is well made but young (one maintainer, 10 weeks old, about
  50 downloads a week), and it covers about a third of the list: no zoom or pan, lasso, partial
  eraser, fountain pen, pencil, PDF or typed text. Its MIT-licensed code is a good reference.
- **The hard parts are around the drawing, not the drawing itself:**
  - a new format that older app versions can't wipe;
  - bigger pages, while a page has a size cap and syncs as one row;
  - matching everything the Skia page already does;
  - custom brushes on an API that Google still marks experimental.
- **Next step: a proof of concept** on a hidden developer screen, measured on a real phone with a
  pen. It needs your yes for a new native module with AndroidX Ink, and a development build.

## 2. What the app has today

| Area | Finding |
|---|---|
| Framework | Expo SDK 58.0.26, React Native 0.88.1, React 19.3 |
| New Architecture | On, and the only option: React Native removed the old architecture in 0.82. There is no setting for it in `app.json`. |
| Android project | Not in the repo: EAS generates it at build time (Continuous Native Generation). `expo-build-properties` isn't installed, so the defaults apply. |
| Android settings (React Native's version catalog, through Expo's root project plugin) | minSdk 24 · compileSdk 37 · targetSdk 36 · build tools 37.0.0 · NDK 27.1.12297006 · AGP 9.2.1 · Kotlin 2.2.0 |
| Builds (`eas.json`) | development (dev client) · preview (APK, armeabi-v7a + arm64-v8a) · production (app bundle) |
| App updates | `runtimeVersion` follows the app version (now 1.0.1): every JavaScript update for 1.0.1 reaches every 1.0.1 build, old or new. |
| Related libraries | Gesture Handler 3.3.0 · Reanimated 4.7.1 + Worklets 0.13.0 · Skia 2.14.0 · expo-sqlite · `@expo/ui` (brings Jetpack Compose) · expo-print · expo-sharing · perfect-freehand |
| Pen page | `mobile/src/components/notes/skia-ink-canvas.android.tsx` (1,551 lines): Gesture Handler and worklets on the UI thread, Skia pictures. Tools: pen (fountain, ballpoint, pencil), highlighter, eraser (whole line or part of it), lasso select and move, text, hand. Pen-only mode, hold to straighten, two-finger tap to undo and three-finger tap to redo, zoom 1–3×, paper, up to 20 pages. iOS and web use the SVG picture page in `handwriting.tsx`. |
| Stroke format | `Ink` v1 in `mobile/src/lib/ink.ts`: a page 1000 units wide. A stroke is a colour, a width, points `[x, y, …]`, a pressure of 1–100 per point, a pen kind and an opacity. There is no time, tilt, orientation or stroke id. `v: 2` is already used by the multi-page wrapper. |
| Storage and sync | JSON in `notes.body` (and `note_pages.ink` for headings and questions), in expo-sqlite. A page may be at most 400,000 characters (`MAX_INK_LENGTH`). Sync sends whole rows (at most 10 MB and 1,000 rows per request), and for each row the newest change wins (`backend/src/sync/sync.ts`). So when two devices edit one page, the last save replaces the other. |
| Server | Reads the same format: `backend/src/share/app/ink.ts` (copied from the app), `backend/src/ai/ink-image.ts` (draws pages as PNG so the AI can read handwriting), and the share pages. |
| Stack named in the task | SQLite: yes (expo-sqlite). Cloudflare R2: yes (attached files). Supabase: only as a possible Postgres host (a certificate note in `backend/src/db/connection.ts`). The app talks to its own API, not to Supabase, so this plan uses the app's own sync and no Supabase APIs. |

## 3. Why native: what React Native alone can't fix

1. **It loses most pen samples.** Android delivers pen input once per screen frame and attaches
   the samples in between as "history". Gesture Handler 3.3.0 reads only the newest one (its
   Android code never reads the history). A pen that reports several times per frame loses most
   of its points before our code sees them, so a line is a smoothed guess of the real path.
   Native code gets every sample.
2. **Lag.** Skia draws whole frames, so the line trails the pen by a frame or more. AndroidX Ink's
   live-stroke view draws the newest part of the line straight to the screen (front-buffered
   rendering, through `androidx.graphics`). It also takes a predicted next point, which hides
   more of the lag.
3. **Pen data.** Today we keep only pressure (1–100). Native code gets pressure, tilt,
   orientation and a time for every sample.
4. **A real brush engine.** Ink models the nib's shape, pressure, speed, tilt and textures.
   perfect-freehand only makes outlines.

To be fair: the current page already keeps pen movements out of React state (worklets on the UI
thread). That part of the design is right. Its limits are the input it gets and the renderer, and
both need native code.

## 4. Option A: `react-native-inkpad` 1.1.0

| | |
|---|---|
| What it is | "Native ink canvas for React Native, built on androidx.ink and PencilKit". MIT licence. |
| Activity | First release 2026-10-11, latest (1.1.0) 2026-11-04. One maintainer, 9 GitHub stars, 2 forks, no open issues, 51 downloads last week. Its zoom-and-pan pull requests were closed on 2026-12-06 without reaching main. |
| New Architecture | Yes: a Fabric component and a TurboModule made with codegen. Needs React Native 0.84 or newer (we have 0.88.1) and a development build. |
| Android | AndroidX Ink 1.0.0. Live strokes use Ink's low-latency view (good). It doesn't ask Android for unbatched input, uses no motion prediction, follows one pointer at a time, and redraws every finished stroke each time it draws (no culling, no cache). |
| iOS, web | PencilKit (`PKCanvasView`); Canvas 2D on the web. |
| Has | Pen, marker and highlighter; an eraser for whole strokes; undo and redo; stylus-only mode; a background image; PNG, JPEG and SVG export; save and load as JSON; an SVG renderer that runs on a server. |
| Lacks (from our list) | Fountain pen, textured pencil and ballpoint (only its "pen" reacts to pressure); partial eraser, lasso, zoom and pan, infinite canvas (its roadmap, 1.2–1.4); PDF; typed text; paper; stroke ids. |
| Saving | `getStrokes()` returns the whole drawing as one JSON string, and change events carry only counts. So every autosave copies the whole page. |
| Its format | `{ version: 1, size, strokes: [{ brush: { type, color, size }, input, points }] }`, with 6 numbers per point: x, y, time, pressure, tilt, orientation (−1 when unknown). A good model for ours. |

**Conclusion:** don't depend on it. Most of a OneNote-style feature set is missing, and a fork
would mean owning it anyway. We can borrow ideas from it (MIT licence): the handoff from live to
finished strokes, its stroke conversion, its PencilKit codec and its server-side pen model.

## 5. Option B: AndroidX Ink used directly

**Versions.** 1.0.0 has been stable since 2025-12-17. 1.1.0 has been in alpha since 2026-03-11
(alpha14 came out on 2026-12-16), with breaking changes between alphas and no beta or date yet.

**What it gives us**

- `InProgressStrokesView` for the live stroke, with low latency: `startStroke`, `addToStroke`
  (with an optional predicted event), `finishStroke`, `cancelStroke`. It reads every sample in
  each `MotionEvent`, history included.
- `StrokeInput`: x, y, `elapsedTimeMillis`, tool type, `strokeUnitLengthCm`, pressure, tilt and
  orientation.
- Brushes: the stock `pressurePen`, `marker`, `highlighter`, `dashedLine` and `emojiHighlighter`,
  each versioned. Plus custom brush families (nib shapes, behaviours, textures).
- Geometry (meshes, intersection and coverage tests, transforms) for the eraser and the lasso.
  `CanvasStrokeRenderer.draw(canvas, stroke, transform)` for finished strokes. Storage that
  encodes strokes and brushes compactly.

**Fit with this app** (checked in the published packages)

| Needs | 1.0.0 | 1.1.0-alpha14 | App | OK? |
|---|---|---|---|---|
| minSdk | 23 | 24 | 24 | yes |
| compileSdk at least | 35 | 35 | 37 | yes |
| AGP at least | 8.6.0 | 8.6.0 | 9.2.1 | yes |
| Kotlin standard library | 2.0.21 | 2.2.20 | Kotlin 2.2.0 | yes |
| 16 KB page alignment of `libink.so` (Google Play requires it) | yes | yes | | yes |
| Native library size, arm64 / armeabi-v7a | 1.21 / 0.73 MB | 1.41 / 0.88 MB | | about 1.2 MB per phone; 1.9 MB more in the two-ABI preview APK |

It also brings `androidx.graphics:graphics-core` (the low-latency layer) and Ink's Compose parts.
Compose is already in the app through `@expo/ui`.

**Gaps, and how we'd fill them**

- *No stock fountain pen, pencil or ballpoint.* We define custom brushes. In 1.0 that API is
  experimental, and it changed in 1.1. So we save each brush once as data
  (`BrushFamily.encode`) and load it with `decode`, as inkpad does. Saved brush data is meant to
  load across Ink versions (1.1 added version-aware decoding); the brush-building code is what
  changed.
- *Partial eraser.* The 1.1 alphas have an experimental eraser, but it cuts the drawn shape, not
  the pen points, so its result couldn't be stored in a cross-platform format. We split the pen
  points ourselves, as `eraseFromStroke` in `ink.ts` already does.
- *Lasso.* Built from the geometry tests, or from a point-in-shape test on the pen points (as
  `strokesInLasso` does today).
- *PDF.* Not in Ink. We use Android's `PdfDocument` with Ink's renderer.
- *iOS.* The 1.1 alphas ship iOS builds (Kotlin Multiplatform) of the brush, geometry, stroke,
  storage and rendering parts, with a Metal renderer, but no drawing view. So a future iOS app
  could use PencilKit, or Ink itself for identical lines. The format below keeps both open.

**Conclusion:** use 1.0.0 for the proof of concept and the first release. Look again when 1.1
reaches beta.

## 6. The three options side by side

| | Skia page today (React Native only) | `react-native-inkpad` 1.1.0 | Own Kotlin module on Ink 1.0.0 |
|---|---|---|---|
| Pen samples | one per frame | all | all |
| Live-stroke lag | whole frames | Ink low-latency view | Ink low-latency view + prediction |
| Kept per point | x, y, pressure 1–100 | x, y, time, pressure, tilt, orientation | same as inkpad |
| Pens | fountain, ballpoint, pencil, highlighter | pen, marker, highlighter | all five, each versioned |
| Eraser | whole and partial | whole | whole and partial |
| Lasso | select and move | no (roadmap) | select, move, resize, delete, copy |
| Zoom and pan | 1–3× inside a scroll view | no (roadmap) | native, infinite canvas possible |
| Typed text | yes | no | yes |
| Saving | whole page | whole page | only what changed |
| PDF | no | no (PNG, SVG) | yes |
| iOS | SVG picture page | PencilKit | later: PencilKit, or Ink for iOS |
| Who maintains it | us | one outside maintainer | us |

## 7. Proposed design

```
React Native (JavaScript)                        Kotlin (mobile/modules/ink-canvas)
───────────────────────────────                  ────────────────────────────────────────────
Notebook screens, pages, ink toolbar  ──props──▶ InkCanvasView
  tool, brush, colour, size, paper                ├─ pen input: every sample, prediction,
                                                  │    palm and cancel handling
  undo(), redo(), load(page), exportPdf() ─calls─▶├─ live stroke: Ink InProgressStrokesView
                                                  ├─ finished strokes: Ink renderer, only what
                                                  │    is on screen, cached while zooming
SQLite save + sync (as today)  ◀──events──────────├─ zoom and pan, eraser, lasso, undo/redo
  one event per finished action                   ├─ page model + format codec (plain Kotlin)
  (stroke added, erased, selection moved)         └─ PDF export
```

Rules:

1. **No pen movement reaches JavaScript.** When the pen goes down, the view:
   - asks Android for unbatched input (`requestUnbufferedDispatch`);
   - stops parent views from taking the touch (`requestDisallowInterceptTouchEvent`);
   - tells React Native that a native gesture started (`NativeGestureUtil.notifyNativeGestureStarted`,
     still in RN 0.88), so React Native cancels its own JavaScript touch.
2. **JavaScript hears about results, not movements.** It gets one event per finished action,
   carrying only what changed (stroke ids and their encoded points), never the whole page.
3. **SQLite stays the store of record.** While a page is open, its working copy lives in Kotlin.
   JavaScript saves each change at once, so autosave works offline as notes do today. When a
   page opens, its saved data goes to Kotlin once, and Kotlin decodes it off the main thread.
4. **The Android code stays in one place:** `mobile/modules/ink-canvas/android`, with `input/`,
   `brushes/`, `render/`, `tools/` (eraser, lasso), `history/`, `export/` and `model/` (the page
   and the codec, with no Android types, so they can be tested on the JVM). On the JavaScript
   side there is one component with the same props as `SkiaInkCanvas`, which `handwriting.tsx`
   picks when the module is in the build.
5. **Old builds keep working.** A guard like `SKIA_INK` (`skia-ink.ts`) keeps today's page on
   builds that don't have the module.

Expo's module API, from the current docs:

- `npx create-expo-module@latest --local` creates `modules/<name>`, which is linked into the app
  automatically at build time.
- A native view is declared as `View(InkCanvasView::class) { Prop(…); Events(…); AsyncFunction(…) }`.
  Its functions run on the UI thread.
- A JavaScript `Uint8Array` arrives in Kotlin as a `ByteArray`.

This app already runs Expo-module views (expo-image, `@expo/ui`) on React Native 0.88, which has
only the New Architecture. So the New Architecture is not a risk on this path.

## 8. Stroke format v3 (draft)

`v: 2` is taken by the multi-page wrapper, so the new page format is `v: 3`.

Principles:

- The pen's raw points are the truth. Handwriting is never stored only as a picture.
- A brush is stored by name and version, not by how it looks.
- Every stroke has an id.
- A lasso move or resize is stored as a transform, not as rewritten points.
- The format is compact and has one written spec. It is read in TypeScript (app, server, share
  pages), in Kotlin (Android) and later in Swift (iOS), and all readers are tested against the
  same sample files.

```jsonc
{
  "v": 3,
  "paper": "lined",
  "width": 1000, "height": 1414,  // as today; an infinite canvas leaves height out (decision 3)
  "unitCm": 0.021,                // one page unit on paper (1000 units = A4 width), so brushes act the same on any screen
  "strokes": [{
    "id": "s1k3f9",               // for undo, sync merging and the lasso
    "brush": { "kind": "fountain", "ver": 1, "color": "#1f2933", "size": 5, "opacity": 1 },
    "tool": "stylus",             // stylus | touch | mouse
    "xf": [1, 0, 0, 1, 0, 0],     // only after a lasso move or resize
    "pts": "base64…"              // point count, which channels exist, then x, y, time, pressure, tilt, orientation, each delta-coded
  }],
  "texts": []                     // typed text, as today
}
```

- Brush kinds: `ballpoint`, `fountain`, `pencil`, `highlighter`, `marker`. When we tune a brush,
  it gets a new `ver`, so old lines keep their look.
- Precision: x and y in tenths of a unit; time in milliseconds from the start of the stroke;
  pressure from 0 to 1023; tilt and orientation in thousandths of a radian. A finger stroke has no
  pressure or tilt channel.
- From v1: colour, width, points, pressure (1–100 becomes 0–1), pen kind and opacity carry over.
  v1 has no times, so readers that need them (Ink does) use even steps.
- PencilKit later:
  - Points: time → `timeOffset`, pressure → `force`, tilt → `altitude`, orientation → `azimuth`
    (the formulas will be fixed in the spec).
  - Brushes: fountain → `.fountainPen`, pencil → `.pencil`, highlighter → `.marker`,
    ballpoint → `.monoline` or `.pen`, marker → `.pen` (`.fountainPen` and `.monoline` need
    iOS 17).
  - PencilKit sets the width from its own size for each point, so lines will look close to
    Android's, not identical.
- Size (an estimate, to be measured in the proof of concept): about the same per point as today.
  But native input keeps 2–4 times as many points, so pages grow 2–4 times unless we drop
  near-duplicate points.

## 9. Your 15 requirements: how and when

| # | Requirement | How | Phase |
|---|---|---|---|
| 1 | Pressure-sensitive stylus | Every sample, with its pressure, through Ink | PoC |
| 2 | Ballpoint pen | Custom brush: nearly even width, a little pressure | 3 |
| 3 | Fountain pen | Custom brush: width from pressure, speed and direction | 3 |
| 4 | Textured pencil | Custom brush with a texture layer, opacity from pressure | PoC test, then 3 |
| 5 | Highlighter | Stock `highlighter`, drawn under the ink | PoC |
| 6 | Marker | Stock `marker` | PoC |
| 7 | Eraser | Whole stroke (geometry test) in the PoC; partial (split points) in phase 3 | PoC, 3 |
| 8 | Undo and redo | History of commands in Kotlin; JavaScript is told whether undo and redo are possible | PoC |
| 9 | Infinite canvas | World coordinates; only visible strokes drawn; cached tiles | 3 |
| 10 | Zoom and pan | Two fingers, handled in Kotlin; a cached picture while moving, a sharp redraw after | PoC (basic), 3 |
| 11 | Lasso selection | Select, move, resize, delete, copy; moves stored as transforms | 3 |
| 12 | Offline autosave | Each finished action saved to SQLite at once | 2 |
| 13 | PDF export | Android `PdfDocument` with Ink's renderer, then the share sheet | 4 |
| 14 | Versioned, cross-platform format | v3 spec, TypeScript and Kotlin codecs, shared sample files | 2 |
| 15 | Future iOS PencilKit | The mapping in section 8; a Swift codec and a PencilKit view in the same module | 5 |

## 10. Risks

| Risk | What could happen | How we handle it | Checked when |
|---|---|---|---|
| Old versions overwrite new pages | An app without v3 support reads a v3 page as empty. Writing on it saves over the real page, and sync spreads the loss. | First, an app update that makes unknown formats read-only. Then server support for v3, and the server refuses a v1 save over a v3 page. Only after that does any build write v3. | Phase 2, before any v3 save |
| Bigger pages | 2–4× the points, while a page is capped at 400,000 characters and syncs as one row where the last save wins | Drop near-duplicate points; compact coding; move ink into its own synced rows (per page or per batch of strokes), so devices can merge by stroke id | Measured in the PoC, decided in phase 2 |
| App updates reaching old builds | Updates follow the app version (1.0.1), so JavaScript that needs the module would reach builds without it | The module guard, and a new app version (for example 1.1.0) for the first build with the module | Phase 4 |
| Custom brushes on an experimental API | The fountain pen, pencil and ballpoint break when Ink changes | Stay on 1.0.0; keep brushes as saved data; upgrade at 1.1 beta | PoC test |
| Long pages get slow | Every stroke redrawn on every frame of a pan | Draw only what is on screen (spatial index); cache finished strokes as tiles; redraw sharp when the gesture ends | PoC, with 2,000 and 5,000 strokes |
| Memory and opening time | Each Ink stroke holds a native shape | Build the shapes off the main thread, the ones on screen first | PoC |
| Touch conflicts | Scroll views, the screen's back gesture, a palm on the screen | The canvas isn't inside a ScrollView; it claims the touch on pen down; it cancels strokes that Android flags as a palm (`FLAG_CANCELED`, Android 13+) or cancels; pen-only mode | PoC |
| Overlays on the low-latency layer | Menus, the keyboard or screen transitions over the canvas flicker or hide ink | Test with the real toolbar and colour panel, with the keyboard open, and while changing screens | PoC |
| Typed text | Kotlin owns zoom and pan, so React Native text boxes can't follow every frame | Kotlin draws the text; tapping it opens a React Native text box in its place | 3 |
| The same look everywhere | The server, the web and a future iOS app can't run Ink's brush engine | The server and share pages keep an approximate renderer (perfect-freehand, as now), which is enough for reading and for the AI | 2 |
| Testing | Emulators don't give real pressure or tilt | A real Android phone or tablet with a pen (S Pen or USI) | Before the PoC |
| Upkeep | We own a native module | Small, layered code; JVM unit tests for the model and the codec | Ongoing |

## 11. Phases

Each phase ends with a stop for your approval.

| Phase | What | Size |
|---|---|---|
| 0 | This assessment | done |
| 1 | Proof of concept (section 12) | medium |
| 2 | Format v3: spec, codecs, sample files, v1 → v3, where ink is stored and how it syncs, the safety update for old builds, server support | medium to large |
| 3 | The native page does everything today's page does: all five pens; colour, size and opacity from the toolbar; partial eraser; lasso; hold to straighten; pen-only and palm rules; finger taps for undo and redo; paper; pages; more space; typed text; zoom and pan; infinite canvas if chosen. It sits behind a switch, with the Skia page as the fallback. | large |
| 4 | PDF export and sharing; thumbnails; speed and memory work; release-build checks; a new app version; preview APK and phone tests; then production | medium |
| 5 | iOS: PencilKit (or Ink for iOS, if stable by then) in the same module, with the same props and events | large |

## 12. Proof of concept

**Status (2026-12-24): built. It still has to be tested on a phone with a pen.** EAS development
build `cad61105` (arm64, without Skia) contains it. Build `e17e776d` adds version 2 of the pens
(see "Pens" below). The plan below is the approved one. The notes after it say where the build
differs from it.

**Goal:** prove on your phone, with a pen, that the native page writes better than today's Skia
page and stays fast on long pages, before we touch the format or anything users can see.

**Branch:** a new branch, started after the `ink-toolbar-look` work is committed (the proof of
concept reuses that toolbar).

**In scope**

1. `mobile/modules/ink-canvas`, Android only, made with `npx create-expo-module@latest --local`.
2. In that module's `android/build.gradle` only: `androidx.ink` 1.0.0 (authoring, brush, geometry,
   rendering, strokes, storage) and `androidx.input:input-motionprediction`.
3. `InkCanvasView` with:
   - live strokes: every sample, unbatched input, prediction, palm and cancel handling;
   - finished strokes, drawn only when on screen;
   - lined paper;
   - pressure pen, marker, highlighter, and one textured pencil (a custom brush loaded from saved data);
   - an eraser for whole strokes, undo and redo, two-finger zoom and pan.
4. Events: `onStrokesChanged` (one per finished action), `onHistory` (whether undo and redo are
   possible) and `onStats` (numbers for the test).
5. A screen for development builds only, with:
   - the existing toolbar;
   - a button that fills the page with 2,000 or 5,000 test strokes;
   - a draft v3 encoder that shows the saved size.

**Out of scope:** real notes, saving to SQLite, sync, the format change, iOS, and anything users
can reach.

**What we measure, and the targets to pass**

| Check | How | Target |
|---|---|---|
| Feel | Same phone and pen, side by side with the Skia page; optionally a slow-motion video of the pen tip and the line | At least as good, by your eye |
| Samples kept | Points per stroke, native and Skia | More than today (2–4× expected) |
| JavaScript traffic | Events per stroke | 1 |
| Smoothness | Dropped frames while writing, and while panning 2,000 or 5,000 strokes (`adb shell dumpsys gfxinfo`) | No visible stutter on your phone |
| Opening time | Decoding and building 2,000 strokes | Under 1 second |
| Memory | `adb shell dumpsys meminfo` with 5,000 strokes | Measured; no warnings, no app kills |
| Saved size | Draft v3 against v1 for the same writing | Measured; it feeds the phase 2 decision |
| App size | Preview APK before and after | About +2–3 MB |
| Robustness | Rotate; leave the screen mid-stroke; send the app to the background and back; keyboard open; menus over the canvas; palm on the screen in pen-only mode | No crash, no stray lines |

**If it fails:** we keep the Skia page. A cheaper fallback is a tiny Kotlin module that only hands
Android's in-between pen samples (with pressure, tilt and time) to the existing Skia page.

**Your approval is needed for:**

- creating the module;
- adding the AndroidX Ink dependencies inside it;
- a development build, and later one preview APK to check a release build.

This phase changes nothing in `package.json`, `app.json`, the app version, the production build or
the note format.

**What was built (2026-12-24)**

- **The module:** `mobile/modules/ink-canvas`, Android only. Its files were written by hand, in
  the layout `create-expo-module --local` makes, without the iOS half.
  - `android/build.gradle` holds the only new dependencies.
  - `android/src/ink` is the real page.
  - `android/src/off` is an empty stand-in.
- **The test screen:** `mobile/src/app/dev/ink-poc.tsx`, titled "Native ink test". It uses the
  real toolbar and pen tray from `ink-toolbar-look`, and it has a test panel:
  - fill the page with 2,000 or 5,000 lines;
  - save the page as draft v3 and reopen it, with the sizes and times;
  - measure, and copy the results to send back;
  - switches for our pens or Google's stock pens, recorded pictures, and prediction.
- **How to open it:** in a development or preview build, Settings → Testing → "Native ink test",
  or the link `studyme://dev/ink-poc`. The row only appears when the build has the module.
- **Pens:** fountain pen, ballpoint and textured pencil (our own brushes, which make a round trip
  through saved data when the page opens), plus marker and highlighter. On the first build the
  three looked alike: they differed only through a pen's pressure, and at the usual width (about
  4 pixels) the nib and the grain didn't show. Version 2 of the brushes (2026-12-24) makes them
  differ with a finger too:
  - **Fountain pen:** a flat nib at 40°, rising to the right, so lines going one way are hairlines
    and lines going across are over three times as wide. Fast lines are thinner, the ends taper a
    little, and the line is 1.3 times the toolbar size.
  - **Ballpoint:** a plain, even, round line at 0.8 times the toolbar size, the same at any speed
    and in any direction.
  - **Pencil:** grey and grainy, with about one pixel in seven clear so the paper shows through,
    and lighter when drawn fast.

  With a pen, pressure still widens the fountain pen's line a lot, and lightens and thins the
  pencil's. Speed is measured in brush widths per second, not centimetres, so a saved line looks
  the same on any screen.
- **Eraser:** whole lines, from the eraser tool, the pen's eraser end, or the pen's side button.
- **Measured by the page itself:**
  - samples per line;
  - events sent to JavaScript;
  - slow frames while writing and while moving;
  - drawing times and memory.

**Where it differs from the plan**

- **Branch.** It sits uncommitted on `ink-toolbar-look`, next to that branch's own unfinished
  work, not on a new branch. The proof of concept adds new files plus one edit to `settings.tsx`
  (the Settings row). They should go into their own commit.
- **Production builds.** They don't get it. The module's build file checks the EAS profile, and a
  `production` build compiles the empty stand-in without AndroidX Ink, so neither the row nor the
  screen can appear. Development, preview and local builds get the real page.
- **Draft v3.** It exists only on the test screen, in memory. Nothing saves it.
- **Development builds leave out Skia.** The development profile in `eas.json` has two new `env`
  lines. Preview and production builds are unchanged.
  - `ORG_GRADLE_PROJECT_reactNativeArchitectures` compiles for arm64 phones only. The first
    development build compiled the C++ for four processor types and was stopped by EAS at its
    45-minute limit.
  - `SKIP_SKIA_ANDROID` makes the new `mobile/react-native.config.js` leave
    `@shopify/react-native-skia` out of Android autolinking. These builds have no Skia pen page:
    handwritten pages are drawn as pictures, as before 2026-12-21, so the side-by-side comparison
    is with that page.
- **Why Skia is out.** Every EAS build with Skia, including the preview build of 2026-12-21, has
  died at the step where Skia's C++ compiles. Gradle was killed, with no error message. Three
  fixes didn't help, and were taken out again:
  - one library at a time;
  - at most 2 C++ files at once;
  - fewer processor types.

  With 2 files at once, Gradle was still killed 5 seconds after Skia's C++ started, so the cause
  is still unknown. Builds without Skia finished, in about 16 minutes on 2026-12-19. Skia's
  failure has to be found before any preview or production build can include the Skia page. That
  needs a build that can be watched: on a PC, or on EAS's bigger paid machine.

**Checked so far**

- The Kotlin compiles against AndroidX Ink 1.0.0, in both the real and the stand-in versions. That
  check used a small project outside the app, with AGP 8.7.
- TypeScript and lint pass.
- All 1,971 app tests pass, including the new tests for the test screen.
- Expo autolinking finds the module. With `SKIP_SKIA_ANDROID=1` it links 9 React Native
  libraries instead of 10, without Skia.
- The module also compiled inside the app itself, on EAS with AGP 9.2, with no errors.

## 13. Decisions needed from you

1. Do you approve the proof of concept described in section 12? *Answered: yes, on 2026-12-24.*
2. Which Android device with a pen do we test on (the model, and S Pen or another pen)?
3. Pages: keep pages that are 1000 units wide and grow downward (as today), add a true infinite
   canvas, or offer both?
4. Old notes: convert a v1 page to v3 the next time it is edited (recommended), or never touch
   old pages?
5. Do we keep the Skia page as the fallback until the native page passes the phone tests
   (recommended)?

## 14. Sources checked (2026-12-24)

- This repository: `mobile/package.json`, `mobile/app.json`, `mobile/eas.json`,
  `mobile/node_modules/react-native/gradle/libs.versions.toml`, Expo's `ExpoRootProjectPlugin.kt`,
  the Android sources of Gesture Handler 3.3.0, `NativeGestureUtil.kt` in React Native 0.88.1,
  `mobile/src/lib/ink.ts`, `skia-ink-canvas.android.tsx`, `handwriting.tsx`,
  `mobile/src/data/db.ts`, `backend/src/sync/`, `backend/src/ai/ink-image.ts`.
- `react-native-inkpad`: the npm registry, its GitHub repository (through the API) and its
  published source code (read, not run).
- `androidx.ink` on Google Maven: versions and POM files, plus the package manifests, the AAR
  metadata and the ELF headers of `libink.so` for 1.0.0 and 1.1.0-alpha14.
- https://developer.android.com/jetpack/androidx/releases/ink and the AndroidX API listings for
  Ink (androidx-main).
- Expo docs: modules get started, module API, native view tutorial, third-party library, shared
  objects, autolinking.
