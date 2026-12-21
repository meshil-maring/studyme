# Testing

## Automated tests

```powershell
npm test            # run all tests once
npx jest --watch    # re-run tests when files change
```

| Area | File | What it checks |
|---|---|---|
| Decks data | `src/data/__tests__/decks.test.ts` | create, list with card counts, update, soft delete, last studied / continue deck, migrations |
| Cards data | `src/data/__tests__/cards.test.ts` | create, list per deck, list for several decks, update, delete, rejects unknown deck |
| Shuffle | `src/lib/__tests__/shuffle.test.ts` | keeps all items, doesn't change the input |
| Streaks and dates | `src/lib/__tests__/dates.test.ts` | local day keys, current streak (incl. not-yet-studied today), best streak |
| Study activity | `src/data/__tests__/activity.test.ts` | cards reviewed per local day |
| Sync | `src/data/__tests__/sync.test.ts` | outbox triggers, guest data moves into the account, only changes are sent, newest edit wins, soft deletes, clear on sign-out, failed request keeps the outbox |
| Activity grid | `src/components/study/__tests__/activity-heatmap.test.ts` | shade level per number of cards |
| Account screen | `src/__tests__/screens/account.test.tsx` | sign in, server errors, sign-up checks, Google only when available, sync on sign-in, sync errors, sign out clears the device (Calendar reminders and their notifications too, and a reminder banner on the screen closes), warns about unsent changes |
| Clearing an account off the device | `src/data/__tests__/clear-account-data.test.ts` | every synced table emptied (a row made in each from its own columns), reminders and exams too, this device's settings kept, every table that sends changes to the account is one that gets cleared |
| Home screen | `src/__tests__/screens/home.test.tsx` | continue studying, subjects, empty state, coming-soon links |
| Flashcards screen | `src/__tests__/screens/flashcards.test.tsx` | empty state, deck list, create deck, name required, open form from + menu |
| Study screen | `src/__tests__/screens/study.test.tsx` | flip, next/previous, finish, study again, shuffle |
| Create Revision screen | `src/__tests__/screens/new-revision.test.tsx` | select decks, unselect, select all skips empty decks, start |
| Maths in text | `src/lib/__tests__/math-text.test.ts` | finding `$…$` / `\(…\)` (prices stay text), LaTeX as readable plain text |
| Note format: maths and textbook blocks | `src/lib/__tests__/rich-text-math.test.ts` | inline and displayed equations, align, code fences, `:::definition`/`:::exercise [hard]`…, `$|x|$` in tables, old syntax unchanged |
| Textbook model | `src/lib/__tests__/textbook.test.ts` | chapter titles, section / definition / example / equation / figure numbering, worked-example steps, when a note opens as a textbook |
| Textbook reader | `src/components/textbook/__tests__/textbook-view.test.tsx` | KaTeX output (fractions, matrices, integrals, cases, align, \ce…), broken LaTeX fallback, nothing from a note runs, light / dark tokens, layouts, tables, code, diagrams, images, a whole sample chapter |
| Note screen views | `src/__tests__/screens/notes.test.tsx` | maths notes open as a textbook, ordinary notes stay standard, the choice is remembered, Cornell notes as chapters, next chapter |
| Marks in notes | `src/lib/__tests__/marks.test.ts`, `src/components/textbook/__tests__/textbook-marks.test.tsx`, `src/__tests__/screens/notes.test.tsx` | `{#Name}` marks found in reading order (not in formulas, code or links), named after their words; the rail's ticks, arrows and list in the reader and the standard view; going to a mark; marking selected words or a section, renaming and removing |
| Copy path for AI | `src/lib/__tests__/note-path.test.ts`, `src/components/textbook/__tests__/textbook-marks.test.tsx`, `src/__tests__/screens/notes.test.tsx`, `backend/test/mcp-parts.test.ts` | the path line and link for a note, tab, section or mark, and the requests for an AI app; reading a pasted path back; copying from ⋮, a tab's menu, a mark's menu and selected words; opening at the section or mark a path names; the server reading and changing only that part (sections, marks, Cornell rows, tabs) and keeping the student's marks |
| Links to notes | `src/lib/__tests__/note-links.test.ts`, `src/data/__tests__/notes.test.ts`, `src/lib/__tests__/selection.test.ts`, `src/components/textbook/__tests__/textbook-marks.test.tsx`, `src/__tests__/screens/notes.test.tsx` | `[[Title]]`, `[[Title#Section]]`, `[[Title\|words]]` and `[[#Section]]` read and written; in tables, highlights and selections; the note a link names found (any case, same folder first, never a deleted one); tapping a link in the standard view, a tab, the reader; a note that isn't there offered to write; Link to a note in the editor, to a note or one of its sections |
| AI in a note | `src/__tests__/screens/note-with-ai.test.tsx`, `src/services/__tests__/note-ai-jobs.test.ts`, `src/services/__tests__/ai-edits.test.ts`, `src/__tests__/screens/ai.test.tsx` | AI keeps working with the pop-up or the AI screen closed, the bar shows working, ready and failed and opens it again, undo and redo of what AI changed (note and tabs), never over something newer, deleting an image in the full-screen viewer |
| Pop-ups | `src/components/ui/__tests__/dialog-host.test.tsx` | questions, messages and short notices on iPhone and Android, Cancel / Back / a tap outside is a no, one at a time, nothing uses the browser's or the phone's own |
| Error screens | `src/components/ui/__tests__/error-screen.test.tsx` | a screen that fails while it is drawn shows "Something went wrong" in its place and the tab bar still works, Try again draws it again, Go back when there is a screen behind it; anything else that fails shows it instead of the app (reload the page in a browser); details only when the error says something; each sends one error report; the root layout uses both |
| Error reports | `src/services/__tests__/crash-reports.test.ts`, `src/components/__tests__/error-route-keeper.test.tsx` | what a report holds (the error, the screen by its file and never the note, the version and update; no cookie) and leaves out rather than send null; the same error once and 20 at most in a run; cut to the server's limits; anything thrown; on a phone a crash's report goes before the app closes, waiting 1.5 s at most, and other errors let it carry on at once; on the web the page's error event, not other sites' scripts; the root layout turns it on |
| Calendar reminder rules | `src/lib/__tests__/calendar-reminders.test.ts` | days a reminder falls on (weekly, monthly on the 31st, until a day), alert times across days, phone notifications (done, snoozed, the cap), banners ringing, revision days, words, saved values read back |
| Calendar agenda | `src/lib/__tests__/calendar.test.ts` | reminders, path sessions, Recall me cards, reviews and Memories coming due, and study put on their days in order; month marks and cells, exams ahead, filters |
| Calendar reminders data | `src/data/__tests__/calendar-reminders.test.ts` | add, edit, delete with revision days, tick off a day, snooze, plan revision days once, synced through the outbox |
| Calendar screen | `src/__tests__/screens/calendar.test.tsx` | today's agenda opens what each item is about, tick off and delete from a reminder's menu, filters remembered, exam countdown, opening on a linked day, adding a reminder or exam |
| Reminder form | `src/__tests__/screens/calendar-reminder.test.tsx` | starts from a deck's Remind me, needs a title, picks what it opens, weekly repeat, an exam's revision days, editing, a deleted reminder |
| Plan the Calendar with AI | `src/__tests__/screens/calendar-plan.test.tsx`, `src/lib/__tests__/calendar-plan.test.ts` | StudyMe AI's reminders shown to check (when, repeat, reminder, what it opens, an exam's revision days), unticked ones left out, the rest added with revision days; the AI's question when it planned nothing; the ChatGPT / Claude prompt with the time zone, copied or opened |
| Reminder banners | `src/components/notifications/__tests__/reminder-keeper.test.tsx` | rings at its time, Done / Snooze / Study, exam countdown, a closed banner stays closed, one at a time, waits while studying, the settings switch, "It's time to study" until a study session ends |
| Study session form | `src/__tests__/screens/calendar-study.test.tsx` | several sessions at once, each starting when the one before ends; needs what to study; no two at the same time; each subject on its own days, sharing a time on different days; asks for days; editing one; a deleted one |
| Study sessions list | `src/__tests__/screens/study-sessions.test.tsx` | today's sessions with Now / In 2 h / Done and a tick, every one still to come with its days and reminder, the first one to plan |
| Skipping a step, and making one with another AI | `src/__tests__/screens/path-steps.test.tsx`, `src/data/__tests__/path-skip.test.ts`, `src/lib/__tests__/external-step.test.ts`, `backend/test/path-parity.test.ts` | each step skipped with its cost, undone, forgotten once done; off when the path doesn't allow it; its sessions off the calendar (also one moved by hand or under way) and never missed; the XP taken, shown and given back; the prompt for each step; a lesson, exercises, a quiz and cards pasted back, checked, trimmed and saved; the prompt pasted by mistake, answers cut short, formulas with single backslashes; asking before writing over a lesson |
| Plan a learning path with ChatGPT or Claude | `src/__tests__/screens/paths.test.tsx`, `src/lib/__tests__/path-prompt.test.ts` | the tab next to StudyMe AI, and from the empty Learning paths screen; works with StudyMe AI off; an example fills in the goal, levels and length; the prompt with days, times, time zone, lesson language, learning style, practice, a syllabus note and anything else, copied or opened in ChatGPT or Claude; follow-ups to copy; days and times in words |
| Import handwritten notes | `src/__tests__/screens/handwriting-import.test.tsx`, `src/lib/__tests__/handwriting-import.test.ts`, `src/data/__tests__/handwriting-import.test.ts`, `src/components/handwriting-import/__tests__/imports-banner.test.tsx`, `src/components/notes/__tests__/folder-browser-imports.test.tsx`, `src/services/__tests__/handwriting-import-api.test.ts` | photos uploaded as they're picked, pages reordered, mode and options sent, the import read and checked (a guess kept, an unreadable word typed), the note saved in its folder with its tabs, a Commons picture and the original pages, the files kept on the server; each step while reading, cancel and carry on; too few AI credits; a refused PDF and removing it; a PDF split into pages; the draft thrown away when the screen is left; picking up an earlier import; the marks, page order, steps, the saved text and files; sync never uploads the files again, and downloads one that is missing; imports not saved yet shown above New in Notes (all of them) and in the folder they go into (only those), being read with the page, ready to check or stopped, opening on tap, three then See all, nothing for a guest; an answer cut off on its way said plainly, like no connection, and the server's own words for a refusal |
| Feature locks | `src/__tests__/screens/feature-locks.test.tsx`, `src/data/__tests__/note-tabs.test.ts`, `src/components/account/__tests__/feature-keeper.test.tsx`, `src/lib/__tests__/features.test.ts` | below Plus: a new path refused with See plans; a new quiz out of Memories and its switch locked, one already in staying in and coming out; saving keeping any new quiz out of Memories; the Memories screen's note; on Plus or with the plan unknown nothing locked; a guest gets Free's features, a signed-in student theirs, nothing known while checking or when the plan can't load; the cheapest plan named |
| Study sounds by plan | `src/components/study/__tests__/focus-sound.test.tsx`, `src/lib/__tests__/plans.test.ts`, `src/lib/__tests__/features.test.ts` | on Free every sound locked with what it needs and See plans, nothing plays or downloads, the timer still there; on Starter they play as before; a plan with only one of the two; a sound playing when the plan changes plays on until stopped; the provider refuses a locked sound whoever asks; Plans' line for them, and none for themes |
| Plans and AI credits | `src/__tests__/screens/plans.test.tsx`, `src/__tests__/screens/account.test.tsx` (your plan), `src/components/ai/__tests__/ai-usage.test.tsx`, `src/services/__tests__/ai-api.test.ts`, `src/lib/__tests__/plans.test.ts` | every plan with its price and what it gives, yours or your trial marked, guests, the plans not loading and Try again; the Account tab's plan with its trial end, credits, storage and ChatGPT / Claude changes, credits carried over, left out on a server without plans; credits left, carried over, See plans when none are left, the AI ceiling's note (the faster model, or paused as a warning) and an answer without it taking it away; an Idempotency-Key on every AI request, kept only when the answer never came (or came cut off), a new one after a refusal or another request; a request still being answered waited for, with the server's message and the spinner, until its answer comes or it takes too long; the lighter version offered and sent, or not; rupees, storage and end dates in words |
| Offers | `src/__tests__/screens/offers.test.tsx`, `src/components/account/__tests__/plan-card.test.ts` | on Plans for a main account: what each offer gives, its last day and places left, taking one (the plan shows at once and the offer goes), why one can't be taken, a code opening one, a wrong code; none for a user added to a plan or a guest, none from an older server, none to buy through Google Play; the link: a guest signs in first, opening and taking it, why it can't open, Try again only when the server can't be reached; "From an offer" on Your plan |
| Voice typing | `src/components/ui/__tests__/voice-input.test.tsx`, `src/lib/__tests__/dictation.test.ts` | listens in the phone's language, words as they come, Add (also while still listening), spoken punctuation, Start again, nothing heard, the microphone refused for good (Open settings), an old build says to update, no microphone in a browser that can't hear; StudyMe AI's study notes in another language, its error with the words added as said, choices kept on the device; where words go in a box (cursor, selection, one line, paragraphs, capitals), words a browser repeats, languages |

Data tests run the app's real SQL on Node's built-in SQLite (`src/test-utils/test-db.ts`).
Screen tests replace the data layer and router with mocks.

Before every commit: `npx tsc --noEmit && npx expo lint && npm test`

## Manual checklist (on a phone, before a release)

**Ads (Free plan, on a new build; test ads until the AdMob ids are set)**
- [ ] On a paid plan or the free trial: no ad anywhere, no "Watch a short ad" button
- [ ] On Free, with no AI credits left: under an AI screen, "Watch a short ad for 1 more AI credit" and "3 of 3 ads left today"
- [ ] Watch it to the end: "Thanks! 1 AI credit was added for today." within a few seconds, and the credits line says "(1 from an ad)" (needs the AdMob callback URL set on the rewarded unit)
- [ ] Close one early: "The ad was closed before the end, so no credit this time."; no credit
- [ ] After 3 in a day the button is gone
- [ ] Study a deck, take a quiz or review: no ad ever shows on those screens
- [ ] In the first 5 minutes after opening the app, leaving a study session shows no ad
- [ ] Two hours after the last ad (or a new account's first two hours), leaving a study session twice: the second time a full-screen ad may show; leaving again at once shows none
- [ ] Web app (studymeai.com): no ads, no button
- [ ] An older build that got this update (no ads library) still opens and works, with no ads

**Users on one plan (Pro or Pro Max; give one on the admin pages)**
- [ ] Free, Starter or Plus: no "Users on this plan" on the Account tab
- [ ] Pro: "Users on this plan" with only you, then Manage users → add "Alex": Alex shows on both screens; a second name, then a third is refused with "Pro is for up to 3 people…"
- [ ] Make a deck, tap Alex, Switch: Home is empty, then Alex's (empty) notes; Account says "On <you>'s plan" and shows only Profile under Account settings
- [ ] As Alex, make a deck; switch back to you: your deck is there and Alex's isn't; switch to Alex again: only Alex's deck
- [ ] Add an exam to the Calendar with a notification a few minutes ahead, then switch to Alex (or sign out): Alex's Calendar is empty and the exam's notification never goes off
- [ ] While a Calendar reminder's banner is on the screen, sign out: the banner closes at once
- [ ] Offline, make a change, then switch: "Some changes are not saved"; Cancel keeps you as you with the change
- [ ] As Alex, AI credits and storage on Your plan are the same as yours, and go down for both when Alex uses AI
- [ ] As Alex, sign out: the device is signed out; signing in again as you works and shows your notes only
- [ ] Rename and remove Alex from Users (as you); removing asks first, and Alex is gone from both screens
- [ ] End your Pro on the admin pages with Alex still added: Alex stays and you can still switch; Users says Free is for 1 person and nobody new can be added
- [ ] While Alex uses the app on one phone, remove Alex (or sign that phone out) from another: the first phone is signed out, and signing in as you there doesn't put Alex's notes into your account
- [ ] Web app: the same switch works (the page shows the other user without a reload)

**Offers (make them on the admin pages → Offers)**
- [ ] An offer for everyone (30 days of Pro, 3 places): Plans shows it under "Offers for you" with "3 places left"; Get 30 days of Pro: "Done! 30 days of Pro are yours.", You're on Pro, "From an offer. It ends …"; the offer is gone, and the admin page counts 1 taken
- [ ] The same offer from a second account says "2 places left"; once all 3 are taken it is gone for everyone
- [ ] An offer with a code (e.g. TESTCODE) isn't on Plans until I have an offer code → TESTCODE → Use code; a wrong code says "No offer has this code"
- [ ] Its link (https://api.studymeai.com/offer/TESTCODE) on the phone: the page shows the offer, and Open in StudyMeAI opens the app at it; Get … takes it; signed out, the app asks to sign in first, and back on the link after signing in it opens
- [ ] "For accounts that have never bought a plan": shown to a new account
- [ ] A share of 50%: some test accounts see it and others don't, and each always gets the same answer
- [ ] An offer that starts tomorrow isn't shown today; one that has ended (or was ended early on the admin pages) is gone, and its link page says so
- [ ] As a user added to a Pro plan: no offers and no code button; the link says "Only the main account can take offers…"
- [ ] Web app: the same, and on a computer the link page's Open in StudyMeAI opens the web app at the offer

**Decks**
- [ ] With no decks, Home shows "No decks yet"
- [ ] Create a deck: it appears at the top of the list
- [ ] Save is disabled while the name is empty
- [ ] Edit a deck's name and description: the changes show
- [ ] Delete a deck: a confirmation appears; Cancel keeps it, Delete removes it

**Cards**
- [ ] Tap a deck: the Deck screen opens with its name in the header
- [ ] Add a card: Save is disabled until both question and answer are filled
- [ ] Edit and delete a card
- [ ] Answers in the card list are hidden until you tap "Tap to show answer"
- [ ] Star a card in the list: the star turns amber
- [ ] Card editor toolbar: heading, subheading, bold, italic, underline, highlight, bullet and numbered list work; Preview shows the formatting
- [ ] Attach an image, a PDF, a recorded voice note and an audio file to the question and to the answer; remove one before saving
- [ ] After saving, the card shows small icons for its attachments
- [ ] Go back to Home: the deck's card count is correct

**Study**
- [ ] The Study button only shows when the deck has cards
- [ ] Only the question shows (no answer showing through) until Show answer or a tap on the card
- [ ] After showing the answer, Hard / OK / Easy appear; rating moves to the next question
- [ ] Previous works, and every new card starts on the question
- [ ] Images open full screen, PDFs open in a viewer, audio plays and pauses
- [ ] The star marks the card as a favourite
- [ ] Shuffle on: the order changes and starts again at 1
- [ ] After the last card, the summary shows Hard/OK/Easy counts and the cards grouped by rating
- [ ] Hard cards are pre-selected; Revise selected starts a round with just the picked cards; Study all again restarts
- [ ] The deck list shows each card's latest rating

**Home and navigation**
- [ ] Bottom tabs: Home, Notes, Flashcards, More switch screens; the active tab is a blue pill
- [ ] The + button opens the Create menu; New deck opens the form on Flashcards
- [ ] Continue Studying shows the last deck you studied; ▶ starts it
- [ ] The greeting fits the time of day (morning, afternoon, evening) and uses your first name when signed in
- [ ] Consistency: after studying a few cards, today's square fills in and the streak shows 1-day
- [ ] Next day without studying: streak still shows, with "Study today to keep your streak going"
- [ ] The grid fits the screen width with month labels on top and Mon/Wed/Fri on the left
- [ ] Ask AI, profile avatar, Notes, and Profile/AI Study/Settings in More show "Coming soon"; Create revision in More opens it
- [ ] Nothing is hidden under the status bar or the phone's bottom bar
- [ ] Fresh install: the welcome tour opens by itself; Next/Back/dots move between the 4 steps
- [ ] Skip or Get started closes it, and it doesn't come back after restarting the app
- [ ] More → App tour opens the tour again
- [ ] More → Help & guide lists topics under Basics, Studying and Good to know
- [ ] Search (e.g. "pdf", "streak") narrows the list; a nonsense word shows "Nothing found"
- [ ] A topic shows headings, lists, bold and highlights; Previous/Next move through topics; back returns to the list
- [ ] Tips show on Home, Flashcards, a deck, the card editor, Study, the end-of-session summary, Create Revision and Favourites
- [ ] Got it (or ×) hides a tip and it stays hidden after restarting; Learn more opens the matching guide topic
- [ ] Help & guide → Show tips again brings every tip back, including on the Home and Flashcards tabs

**Create Revision**
- [ ] Flashcards → Create revision: decks with no cards can't be selected; Select all / Clear work
- [ ] Start revision: cards from all picked decks appear, shuffled, with the deck name above each card
- [ ] Back from the revision keeps the deck selection
- [ ] Which cards? Turning ratings off (e.g. only Hard) and Favourites only change the card count and the cards in the revision
- [ ] Flashcards → Favourites (and More → Favourite cards) lists starred cards grouped by deck; unstar removes one; Revise favourites starts them

**Voice typing** (on an Android phone, an iPhone, and in Chrome)
- [ ] A note's title, text, Cornell cues and notes, a card's question and answer, a note tab's questions, the study assistant and the AI tools' longer boxes have a microphone
- [ ] The first time, the phone asks for the microphone (an iPhone also for speech recognition); after Don't allow, voice typing says how to allow it, and Open settings opens the app's settings
- [ ] Words show while you speak; the red button stops; Add puts them where the cursor was, with a space and a capital letter where needed
- [ ] In English, "comma", "full stop" and "new paragraph" become marks
- [ ] Pick Hindi (or another language): it listens in it, and starts in it next time
- [ ] Signed in: Tidied up, Study notes (in a note) and Write in → English show StudyMe AI's version to check before adding, and the AI credits line goes down
- [ ] Signed out: voice typing works, and says to sign in for StudyMe AI's choices
- [ ] Add while still listening: what's on screen goes in
- [ ] Firefox shows no microphone; a build from before voice typing, after an update over the air, says to update the app

**Where you are in Notes** (the names at the top of a folder or a note; on a phone)
- [ ] Deep inside long folder names it is one row, "Home › Notes › … › … › 1. Stage 1"; tapping the dots shows every name, each opening its folder, and the arrow at the end makes it one row again
- [ ] Short names that fit show in full, with no dots; turning the phone sideways shows more when it fits

**Textbook notes** (on a phone and in a browser; `src/test-utils/sample-chapter.ts` is a good note to paste)
- [ ] A note with `$…$` or `$$…$$` opens as a textbook; an ordinary note looks as before
- [ ] ⋮ → Read as a standard note / Read as a textbook switches, and stays after reopening the note
- [ ] Equations are typeset and centred; a very long one scrolls sideways inside its box, the page doesn't
- [ ] Contents (☰) jumps to a section; the bookmark button marks it; bookmarks list in Contents
- [ ] Aa: text size, theme (App / Light / Dark); on a wide screen also page width, with contents and tools at the sides
- [ ] Hints and solutions in exercises open and close; diagrams enlarge; attached images open full screen
- [ ] Previous / Next at the end of a chapter opens the next note in the folder
- [ ] Android: the first textbook note opens within a second or two (it runs in a web view)

**Marks, paths and links in notes** (on a phone, in both the standard and the textbook view)
- [ ] Select words → Mark: a bookmark shows in the text and a tick on the rail at the right edge; the rail's list shows the marks, the one being read in bold, and tapping one jumps there
- [ ] ⋮ → Copy path for AI, a tab's menu, a mark's menu and selected words → Copy path for AI: the sheet names the part; Copy path, then paste it into ChatGPT or Claude (connected to StudyMe AI): it reads and changes only that part, and the marks stay
- [ ] Edit a note → Link to a note (after the bookmark in the toolbar) with some words selected: the words become a link; tapping it while reading opens that note, and its list button links to a section
- [ ] A link to a note that was deleted says so and offers to write it; `[[#Section]]` goes to a section of the same note
- [ ] Ask ChatGPT or Claude to "link my related notes": links show with a page icon, underlined, and open the notes

**AI in a note** (signed in, StudyMe AI on; on a phone and in a browser)
- [ ] In the textbook view, select text → Ask AI → pick one, and close it while it works: the bar over the text says Working on …, then … is ready; tapping it shows the answer without asking (or paying) again
- [ ] The same from ⋮ → AI tools → Improve: go back while it works, then open it from the bar
- [ ] Close it while it works and turn the internet off: the bar says it didn't work; tapping it says why and can try again
- [ ] Replace the text with the AI version: Undo and Redo show over the note; Undo puts the old text back, Redo the new one; also in a tab, where they are only for that tab
- [ ] After that, change the note in Edit: Undo and Redo are gone and the change stays
- [ ] A note imported from photos: tap a photo, then the bin: it asks, then the photo is gone from the note and from another device after a sync; the typed text stays. With several photos the next one shows
- [ ] A handwritten note made typed: open My handwriting at the end, then the bin: it asks, then the handwriting is gone and the typed text stays

**Recycle bin for decks and cards**
- [ ] Delete a deck: the bin at the top of Flashcards lists it once with its number of cards; restore brings back its cards, groups, pictures and recordings
- [ ] Delete one card, and a few with Select: each is listed with its deck's name; restore puts it back in its deck and group
- [ ] Delete a card, then its deck, then restore the card: the deck comes back with it, and a message says so
- [ ] Delete forever, and Empty: gone here and, after a sync, on another device
- [ ] Delete a deck in the browser while the phone has an older app version, then update the phone: the deck is still in the bin on both

**Deleting a note's tab, and restoring notes**
- [ ] Hold a tab, or tap the one that is open (it has a small arrow): its menu has Edit tab and Delete tab; the same in the textbook view
- [ ] ⋮ with a tab open: Delete this tab is above Delete the whole note
- [ ] Delete a tab: the note shows again; the bin lists it as "Tab · From" the note; restore puts it back in its place
- [ ] Delete a tab, then its note, then restore the tab: the note comes back with it, and a message says so
- [ ] Delete a note with tabs and handwriting under its headings, then restore it: they are all back, here and, after a sync, on another device
- [ ] The same for a folder with such a note in it

**Pop-ups** (on an iPhone, an Android phone and in a browser, light and dark)
- [ ] Delete a note, a deck and a card: the app's own pop-up asks, with a bin, Cancel and a red Delete; Cancel, a tap outside, Back (Android) and Escape (browser) change nothing
- [ ] It shows over other pop-ups: the bin in the full-screen image viewer, and a folder name that is already used (the form stays open under it)
- [ ] With the keyboard open on a phone, the keyboard closes and the whole pop-up shows
- [ ] Textbook view: select text → Flashcard → add it: "Card added to …" shows at the bottom and goes away

**Notifications** (on a phone; set the alert times a few minutes ahead to see them)
- [ ] The bell on Home and More → More tools → Notifications open Notifications; the bell's dot shows only when something is new, and goes once it's been opened
- [ ] "Needs you today" lists the streak, today's Calendar reminders and exams, Recall me cards that are ready, due cards and Memories, and today's path sessions; each opens its screen
- [ ] "Recent" lists badges, levels and XP lost, under day headings
- [ ] Fresh install: nothing asks for permission until "Turn on notifications" or a switch in the settings (the gear) is turned on
- [ ] With the app closed: the streak saver comes at its time while today's goal isn't met, and not once it is
- [ ] Due reviews come in the morning when cards are due; the weekly summary on Sunday
- [ ] A path session reminder comes 10 minutes before; turning the path off in the settings stops them
- [ ] Start a roadmap or "More questions" with AI, leave the app: a notification says when it's ready
- [ ] Tapping a notification, with the app open or closed, opens its screen (once)
- [ ] With the app open, only path session reminders drop down (Calendar reminders and Recall me cards show their own banner)
- [ ] Android: Settings → Apps → StudyMeAI → Notifications lists each kind, and muting one stops it
- [ ] Notifications turned off in the phone's settings: the gear shows "Open phone settings"

**Calendar and reminders** (on a phone, and once in a browser)
- [ ] More → Calendar Reminder and the calendar at the top of Home open the Calendar on today
- [ ] The month shows coloured dots on days with something; tapping a day lists it; Today and the arrows move between months
- [ ] Path sessions, Recall me cards, flashcards / Memories coming due and past study show on their days; each opens its screen
- [ ] The chips under the month hide and show each kind, and are remembered after reopening
- [ ] Add → Reminder: pick a deck under Opens (the title becomes "Study …"), a time 2 minutes ahead, Add reminder: it shows on the day
- [ ] With the app closed, its notification comes at the time; tapping it opens the deck
- [ ] With the app open, a banner drops down instead: Snooze brings it back after 10 minutes, Done ticks it off, Study opens the deck
- [ ] While studying, the banner waits until you leave the study screen; a closed banner doesn't come back after restarting
- [ ] Weekly on two weekdays and monthly on the 31st show on the right days; Ends on a day stops them
- [ ] Add → Exam 10 days ahead with the default revision days: three "Revise for …" reminders appear before it, and the exam counts down at the top
- [ ] Deleting the exam asks first and removes its revision days too
- [ ] A deck's alarm button, a note's ⋮ → Remind me to revise it and a quiz's alarm button start a reminder for it
- [ ] Recall me while studying → Pick a day and time…: the card shows on that day, and on the Recall me screen, where the calendar button moves it
- [ ] Notifications lists today's reminders, exams this week and Recall me cards that are ready
- [ ] Notification settings → Remind me of my calendar off: no notifications or banners for reminders; Recall me off: none for cards
- [ ] In a browser: the banner shows while the tab is open, and the browser's notification (if allowed) while it's hidden
- [ ] Add → Plan with StudyMe AI → tap an example (or type "study Biology every weekday at 5pm, and my chemistry exam is on the 18th at 9, help me revise"): the plan lists each reminder with its day, time, repeat and what it opens, and the exam's revision days; untick one, Add: the Calendar opens on the first day, and the AI's reminders show there
- [ ] More → Study Sessions (or the book on the Calendar) → Add: "Maths" from a few minutes ahead for an hour, Add another session: "Physics" starts when Maths ends; Add 2 sessions: both show on the Calendar and the list
- [ ] With the app closed, the notification says "It's time to study" with "Maths 9:30 am – 11:00 am" (its own times); Remind me 10 min before says "Study session in 10 min"
- [ ] With the app open, the banner offers Snooze and Got it (Start when it opens a deck), and goes once the session is over; Study Sessions shows "Now" on it
- [ ] Two sessions at the same time aren't added; a weekly session on weekdays shows on each weekday; changing or deleting one from the list or the Calendar works
- [ ] Add → Plan with ChatGPT or Claude: tap an example, Open Claude (or ChatGPT) with StudyMeAI turned on in the chat: the reminders arrive on the Calendar after the next sync, show "Claude" as their maker, and ring like the others. Then ask it "What's on my calendar this week?", "Move my chemistry exam to the 20th and plan the revision again" and "Delete the Biology reminder": each shows in the app after a sync

**Learning paths with ChatGPT or Claude** (an AI app connected in More → Help → Connect AI, signed in with the same account)
- [ ] Learning paths with no paths yet: **Use ChatGPT or Claude** opens New learning path on the ChatGPT or Claude tab; **Plan a learning path** opens it on StudyMe AI, and the tab switches
- [ ] Copy prompt stays grey until the goal has a few words; tap an example: the goal, levels and length fill in, and the prompt shows them with your study days, times and time zone
- [ ] Add more details: a learning style, Hands-on, another lesson language, a syllabus note and Anything else each show in the prompt
- [ ] Open ChatGPT (or Open Claude) with StudyMeAI turned on in the chat: it shows the roadmap and waits; ask for a change, then say "Save it": it saves the path, plans the sessions and gives a link
- [ ] Within about 20 seconds the path is in Learning paths with its sessions on the Calendar; one saved without its sessions says Draft and has Start this path
- [ ] Copy a follow-up and send it in the same chat: "Write the lessons for the first module…" gives the topics Open the lesson; "Add 3 practice exercises…" fills Practice
- [ ] With StudyMe AI switched off on the server, the StudyMe AI tab says it's coming soon and the ChatGPT or Claude tab still works
- [ ] More about learning paths with ChatGPT or Claude opens the help topic

**Skipping a step, and making one with another AI** (on a phone)
- [ ] New learning path → How you learn: **Allow skipping steps** is on; with it off, the path's topics show no Skip. Path settings turns it on and off later
- [ ] In a topic, **Skip (−5 XP)** under Learn it: the step says Skipped, the next one comes up, and Progress → Achievements shows the XP under XP lost. Its ⋯ menu → **Undo the skip** gives it back
- [ ] Skip Practise and Pass the quiz: Revise it later goes too, and the topic's sessions are gone from the path's Schedule and the Calendar
- [ ] Skip the step a study session is for, during the session: the session bar goes, and it isn't counted as missed
- [ ] **Copy prompt for another AI** → Copy prompt, then ChatGPT, Claude and Gemini each open (the app, if it is installed); send the prompt, copy the answer, come back, **Paste the answer**: a lesson saves as the topic's note with its Key points tab
- [ ] The same for Practise (from its ⋯ menu), Pass the quiz and Revise it later: the exercises run, the quiz counts for the topic, the cards are in the path's deck
- [ ] Copy only part of the AI's answer, or the prompt itself: it says what to do, and nothing is saved
- [ ] Skip Learn it, then make the quiz with StudyMe AI: the questions are on the topic, though it has no lesson

**Plans and AI credits** (signed in, on a server with plans)
- [ ] Account tab: **Your plan** shows the plan; a new account says its free trial and when it ends
- [ ] Use an AI tool, then open Account: AI credits used goes up; the AI screen's line says what it used and what's left
- [ ] Add a picture to a note: File storage goes up once it has uploaded
- [ ] Ask ChatGPT or Claude to make a deck: the changes count goes up (no bar on a plan without a daily limit)
- [ ] Tap **Your plan**: Plans lists every plan with its price, yours marked, and says paid plans can't be bought yet
- [ ] Out of credits: the line says so and **See plans** opens Plans; a request that has a lighter version asks to use it, saying how many credits it needs
- [ ] Turn on airplane mode while an AI request is answering, then Try again online: no second charge
- [ ] In a learning path's topic, tap **Go deeper**, go back straight away, open the topic and tap **Go deeper** again: the spinner stays with "This request is still being answered…" under it, then the lesson is ready without another tap, charged once
- [ ] At the AI ceiling (a staging server only: set `AI_MONTHLY_BUDGET_USD` below the month's spend, such as `0.01`, and restart): on Free, the AI screens show the paused note in red under the credits line, and a request says AI is paused; on the free trial, the note says the AI uses its faster model, and requests still answer; reading handwriting says it is paused on both. Remove the setting afterwards
- [ ] An older server (before plans): Account shows no plan section, and the AI screens still work

**Feature locks** (on Free or Starter, then on Plus: give the account Plus on the admin pages)
- [ ] Plans lists New learning paths and Memories on Plus and up only
- [ ] Learning paths → New: says it needs Plus or higher, with See plans; a path you already have still opens, plans and practises
- [ ] Ask ChatGPT or Claude for a learning path: it says the plan doesn't include new paths
- [ ] Add a Quiz tab: the Memories switch is off and can't be turned on; save it, and it isn't in Memories
- [ ] A quiz that was in Memories before stays in after editing; turn it off, and it can't be turned back on
- [ ] Memories: the questions already there still come back, with a line saying new ones need Plus
- [ ] On Plus: all of the above work as before, with no plan messages

**Study music and background sounds** (on Free, then on the free trial or Starter: give the account Starter on the admin pages)
- [ ] Free (or signed out): the music button opens the sheet; the timer works; every sound has a lock, "Study music and background sounds need Starter or higher" shows with See plans, and no sound plays or downloads
- [ ] See plans opens Plans, which lists "Study music and background sounds" on Starter and up only
- [ ] On the free trial or Starter: no lock; sounds play, download and play offline as before
- [ ] A sound playing when the account goes back to Free (end its plan on the admin pages, then pull to refresh on Account) plays on until Stop, and can't be played again

**Import handwritten notes** (signed in, StudyMe AI on)
- [ ] Notes → open a folder → Create → Import handwritten notes: Save in shows that folder
- [ ] Take a photo: the phone asks for the camera once; refusing says how to allow it. Take another photo, then Choose photos (pick two in order) and Choose PDFs (a 3-page PDF): each shows Uploading…, then the PDF becomes three pages
- [ ] Move a page up and down, open a photo full screen, open the PDF; remove a page; a HEIC photo from an iPhone imports like a JPG
- [ ] A text file renamed .pdf, or a password-protected PDF, says why it can't be imported; Remove takes it off
- [ ] Choose Exam-ready notes, turn Quiz off: the AI credit estimate changes; with too few credits left today, Import is grey and says so
- [ ] Import: Uploading files (if a file is still uploading), then Preparing pages, Recognizing handwriting with Page n of N, Organizing content, Checking recognition quality, Preparing your digital note; leave the screen and come back: Pick up where you left off shows it
- [ ] While it is being read, Notes shows it above New (step, page n of N and a bar moving on), and so does the folder it goes into, but not other folders; once read it says Ready to check, and tapping it opens the check; after Save note it is gone from the list
- [ ] Cancel import, then Carry on: it finishes without paying again for pages already read
- [ ] Check it: switch Typed / Original page (a tablet or the web shows them side by side); highlighted words: Looks right, Change it, Type it; Edit beside Save note opens this page's text (and scrolls to it), Done closes it; things to check per page; a drawing with the Commons picture's author, licence and link, or a redrawn one; Leave the picture out
- [ ] Edit, Refine and Save note sit in one row at the bottom, also on a small phone
- [ ] Refine: a sheet opens; pick Simplify, Refine the note (closing the sheet meanwhile: Refine says Refining…, Save note waits): the AI version shows with the drawings in place and unchecked words still [?]; Before shows it as it was; Done: Refine shows Refined; Edit now edits the AI version; Save the AI version off saves the pages instead; fix a word after refining: it says the pages will be saved, and Save the earlier AI version anyway brings it back; Your own needs what to change; the AI credits used show at the bottom
- [ ] Structured notes from a page of numbered questions ("Q15. … Ans: …"): each question shows once, as written, with its answer under it (not as a heading and again as "Q:")
- [ ] Save note: the note opens in the folder with Key points and Questions & answers tabs, the summary at the end, the pictures where the drawings were, and the original photos and PDF attached; words left unchecked show [?]
- [ ] It syncs to another device with its pictures and attachments; it can be edited, searched, moved and deleted like any note
- [ ] Discard this import: it goes from Pick up where you left off

**Sign in with Google, Microsoft or Facebook** (on a phone and in a browser, on a server with them set up)
- [ ] Sign up with each: you're back in the app, signed in
- [ ] With the email of an account made with email and password, sign in with Microsoft: the sign-in window says "This email already has an account" and to sign in the way you first did; closing it goes back to the app, still signed out. In a browser, "Go back to StudyMeAI" opens the web app's Account tab
- [ ] Decline on the provider's page that asks to share your details: "Sign-in cancelled", and nothing changed

**Data and device**
- [ ] Close the app completely and reopen it: decks and cards are still there
- [ ] Long text in a card wraps and stays readable
- [ ] The keyboard doesn't cover the form fields
- [ ] Android back button closes forms and goes back between screens
