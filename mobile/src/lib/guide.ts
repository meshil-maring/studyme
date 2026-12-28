// The in-app user guide (More → Help → Help & guide). Each topic's body uses the same light
// formatting as card answers (see src/lib/rich-text.ts): ## subheading, - bullets,
// 1. steps, **bold**, ==highlight==. Keep it short and in plain words for students.
// When a feature changes, update its topic here too.
import type { IconName } from '@/components/ui';
import { toPlainText } from '@/lib/rich-text';

export type GuideTopic = {
  id: string;
  section: 'Basics' | 'Studying' | 'Good to know';
  icon: IconName;
  title: string;
  summary: string;
  body: string;
};

export const GUIDE_TOPICS: GuideTopic[] = [
  {
    id: 'getting-started',
    section: 'Basics',
    icon: 'rocket-outline',
    title: 'Getting started',
    summary: 'What StudyMeAI does and the fastest way to begin.',
    body: `StudyMeAI helps you remember what you learn with **flashcards**: a question on the front, the answer on the back.

## Your first five minutes
1. Open the **Flashcards** tab and tap **New deck**. Give it a subject name, like "Biology – Cells".
2. Open the deck and tap **Add card**. Write a question and its answer.
3. Add a few more cards, then tap **Study**.
4. Try to answer in your head, tap **Show answer**, and rate the card **Hard**, **OK** or **Easy**.

## Finding your way
- **Home**: continue your last deck or note, and your study streak
- **Notes**: study notes in folders, like Class 10 › Physics › Chapter 1
- **Flashcards**: all your decks, Create revision and Favourites
- **+ button**: quick shortcuts to make a new deck, a revision or a note
- **More**: your account, Help (this guide, the app tour and Connect AI), study tools under Actions, and Settings

==Tip:== short, focused cards work best. One fact per card is easier to remember than a long paragraph.`,
  },
  {
    id: 'decks',
    section: 'Basics',
    icon: 'layers-outline',
    title: 'Decks',
    summary: 'Group your cards by subject or topic.',
    body: `A **deck** is a set of cards about one subject or topic.

## Make a deck
1. Go to the **Flashcards** tab (or tap the **+** button and choose **New deck**).
2. Tap **New deck**, type a name and, if you like, a short description.
3. Tap **Save**.

StudyMeAI picks an icon from the name, so a deck called "Chemistry" gets a flask and "Maths" gets a sigma.

## Bring decks from AnkiDroid
1. In AnkiDroid, press and hold a deck and tap **Export**. Keep **Include media** on, and save the file.
2. Here, tap the **+** button and choose **Import from AnkiDroid**, then **Choose file**.
3. Tick the decks or single cards you want, pick where they go, and tap **Import**.

Pictures and sounds come with the cards. Decks inside a deck become its **groups**. Your AnkiDroid review history stays in AnkiDroid, so the cards start as new.

## Change or delete a deck
- Tap the **pencil** on a deck to rename it or change its description.
- Tap the **bin** to delete it. You will be asked first, because ==deleting a deck also deletes all its cards==. Deleted decks and cards go to the **Recycle bin**: tap the **bin** at the top of the Flashcards tab to get them back within 30 days.
- **Press and hold** a deck for **Details** (when it was made and changed) or **Make a copy**.
- In Notes, or inside a deck, press and hold to select, then **Copy**, or **More** then **Cut**. Open another folder or deck and tap **Paste here**.

## Inside a deck
The blue panel at the top is the deck itself. Your cards are listed under **Cards**.
- **Cards**: how many cards the deck has
- **Studied**: your total study time on this deck, like "1 h 05 min studied"
- **Rating bar**: how your cards are rated, from Easy (teal) to Hard (red). Faint white means New, not rated yet
- **Study**: start going through the cards
- **Timer**: the clock button next to Study, for a time limit on each card

==Goal:== turn the whole bar teal. Study the Hard and New cards until they feel Easy.

## Groups inside a deck
Sort a deck's cards into **groups**, like chapters or topics ("Chapter 1", "Formulas").
1. Open the deck and tap **New group** above the cards. Type a name and tap **Save**.
2. Put cards in it: choose the group when you add or edit a card, or tap the **folder** on a card and pick a group.
- Tap a group's name to fold it away, and again to open it.
- Tap **▶** on a group to study only its cards.
- Tap **⋮** on a group to add a card to it, rename it, move it up or down, or delete it.

Deleting a group keeps its cards. They move to **Other cards**, where cards that are not in a group are listed.

## Study a deck
Tap the orange **▶** next to a deck (in grid view, **⋮** then **Study**), or open the deck and tap **Study**. A clock at the top of the study screen shows how long you have been studying. The time is added to the deck's total when you finish or leave.

## Time per card
Give each card a time limit, so you practise answering quickly, like in an exam.
1. Open the deck and tap the **clock** next to **Study**.
2. Choose a time, like **30 sec** or **1 min**. Choose **Off** to turn it off.
3. For any other time, tap **Custom**, type the minutes and seconds, and tap **Set**. Anything from 5 seconds to 30 minutes works.
4. Tap **Study**. A countdown shows next to the card number, and the next card shows by itself when it reaches zero.

Tap the countdown to **pause** it if you need longer on a card, and tap again to carry on. Turn on **Pause on answer** in the same popup to stop the countdown while you read each answer. Each deck keeps its own time, and your last custom time is offered first next time.`,
  },
  {
    id: 'cards',
    section: 'Basics',
    icon: 'copy-outline',
    title: 'Cards and formatting',
    summary: 'Write questions and well-formatted answers.',
    body: `Open a deck and tap **Add card**. A card has a **question** and an **answer**; both are needed before you can save.

## Format your answer
The toolbar above the answer box can make your answers easier to read. Select some text, then tap a button:
- **H1 / H2**: a heading (shown in blue) or subheading
- **H3 / H4**: smaller headings
- **B**: bold, *I*: italic, __U__: underline
- **Marker**: ==highlight== the key words
- **Lists**: bullet points or numbered steps
- **Table**: adds a small table. Type in the cells between the | marks; add a row by copying a line

Tap **Preview** to see how the answer will look on the card. Tap it again to keep writing.

## Edit or delete a card
In the deck, each card has buttons along the bottom:
- **Star**: add it to your favourites
- **Pencil**: change the card
- **Bin**: delete it (you will be asked first)

## Answers stay hidden
In the card list the answers are covered, so you can test yourself just by reading the questions. Tap **Tap to show answer** to see one, and tap again to hide it.

## Coloured edges
The coloured strip down the left of each card shows how it felt last time: teal for **Easy**, amber for **OK**, red for **Hard** and grey for **New**. Scan the list for red to see what needs more practice.

## Change the view
Use the three small buttons to pick **List**, **Grid** (2 to 4 columns, more on a bigger screen) or **Compact** (one line each). They are on the Flashcards tab for your decks, and inside a deck for its cards. In grid and compact view, tap a card to see its answer and tap **⋮** for its actions. The choice is remembered.

## Full screen
The Flashcards tab fills the screen, without the bottom bar. Tap the **back arrow** at the top to go Home.

## Sort by
Tap the **sort** button (it shows the current order) to change the order. Decks can be sorted by **Last edited**, name, **Newest**, **Oldest**, **Last studied** or **Most cards**. Cards in a deck can be sorted by **Oldest**, **Newest**, **Last edited**, question or **Hardest first**; groups stay where they are and are sorted inside. The choice is remembered.

## Search and filter
- In a deck, type in **Search cards** to find a card by its question or answer.
- Tap the **filter** button next to it to show only **Favourites**, or only **Hard**, **OK**, **Easy** or **New** cards. You can pick more than one rating; the button shows how many filters are on. Tap **Clear filters** to see every card again.
## Select several cards
Press and hold a card to start selecting. Tap more cards to tick them, or tap **Select all**. Then use the bar at the bottom:
- **Study**: study just these cards
- **Group**: put them in a group, or tap **New group…** to make one for them
- **Copy**: keep a copy to paste into this or another deck
- **Delete**: delete them (you will be asked first)
- **More**: **Cut** or **Move** them to another deck, **Star** them, or **Edit** one card and see its **Details**

Tap **✕** at the top (or the back button) to stop selecting.

## Search everywhere
- On the Flashcards tab, the search box finds decks and cards from every deck. Tap a card to open its deck with the search already filled in.`,
  },
  {
    id: 'attachments',
    section: 'Basics',
    icon: 'attach-outline',
    title: 'Pictures, PDFs and audio',
    summary: 'Add images, documents and voice notes to cards.',
    body: `Cards can hold more than text. You can add files to the **question**, the **answer**, or both.

## Add a file
In the card editor, under the question or the answer, tap:
- **Image**: a photo or diagram from your gallery
- **PDF**: a document, such as class notes
- **Record**: record a voice note with your microphone, then tap stop
- **Audio file**: a sound file already on your phone

Remove one before saving with the red **×** next to it. Tap **Save** to keep your changes.

## While studying
- Tap a **picture** to see it full screen.
- Tap a **PDF** to open it in your phone's viewer.
- Tap **▶** on an **audio** clip to play it, and again to pause.

==Ideas:== label a diagram as the question, record how to pronounce a word in a new language, or attach the page of notes the card comes from.

Files are copied into StudyMeAI, so they stay even if you delete the original from your phone.`,
  },
  {
    id: 'notes',
    section: 'Basics',
    icon: 'document-text-outline',
    title: 'Notes and folders',
    summary: 'Write study notes and keep them in folders inside folders.',
    body: `The **Notes** tab keeps your study notes in **folders**. A folder can hold other folders, as many levels deep as you need.

## Set up your folders
For school, one way that works well:
1. **Class**: make a folder like "Class 10".
2. **Subject**: open it and add a folder for each subject, like "Physics".
3. **Chapter**: inside a subject, add a folder for each chapter.
4. **Topic**: inside a chapter, add a folder for each topic, then write notes in it.

You can use any names and any number of levels, like Semester › Course › Unit.

## Write a note
1. Open a folder, tap **New** at the top and choose **New note**.
2. Give it a title and write. Use the toolbar for headings, **bold**, highlights and lists. Or tap the **microphone** and say it (see **Voice typing**).
3. Add pictures, PDFs or a voice note under **Attachments**, then tap **Save**.

## Read a note
- Tap the **speaker** at the top to hear the note read aloud. A player opens at the bottom and shows the sentence being read. **Pause** and play on, skip back or forward a sentence, tap the bar to jump, or tap **1×** to read slower or faster. Tap the speaker again to stop.
- Use **Previous** and **Next** at the bottom to move between the notes in the same folder.
- Tap **⋮** at the top for **Make flashcards**, favourites, **Edit note** and **Delete note**.

## Full screen
Notes and Flashcards fill the screen, without the bottom bar. Tap the **back arrow** at the top to go Home.

## Search and filter in a folder
A folder has the same **search** and **filter** buttons as the Notes tab. Inside a folder they only find what's in that folder and the folders inside it.

## Find your way back
Inside a folder or a note, the path at the top shows where you are, like **Notes › History › Chapter 1**. Tap any name in it to go straight there.

## Show or collapse
Tap the **Folders** or **Notes** heading to hide what's under it, and tap again to show it.

## Change the view
In the Notes tab or a folder, tap **Options** at the top and pick **List**, **Grid** or **Compact** view. The choice is remembered.

Under **Sort by** in the same menu, order folders and notes by name, **Newest**, **Oldest** or **Last edited**. **Default** lists folders A to Z and notes oldest first. **Previous** and **Next** in a note follow the same order.

## Rename, delete and search
- Press and hold a folder to **Delete** it, or tap **More** to **Rename** it. ==Deleting a folder also deletes everything in it.==
- To delete one of a note's tabs (like **Key points**), **press and hold** it, or tap the tab you are on, and choose **Delete tab**. The note stays.
- Deleted notes, tabs and folders go to the **Recycle bin**: tap **Bin** (the bin icon) next to **Favourite** at the top of the Notes tab. Tap the **restore** arrow to put one back where it was, or **Delete forever**. ==Anything left in the bin for 30 days is deleted for good.==
- In **Options**, turn off **Separate folders and notes** to show them in one list without headings.
- To work on many at once, tap **Options** then **Select** (or press and hold a note or folder). Tick the ones you want, then **Group** them together in a new folder, **Copy** or **Delete** them, or tap **More** to **Cut**, **Move** or **Favourite** them (with one ticked, also **Rename** it or see its **Details**: dates, tags and size). After Copy or Cut, open a folder and tap **Paste here**.
- Tap the **search** button at the top of the Notes tab to find any note, folder or tag. Tap **Cancel** to close the search.
- Tap the **filter** button next to it to see notes from every folder that are **Favourites**, **Written by AI**, a certain type (**Plain**, **Cornell** or **Handwritten**) or have certain **tags**. In the filter you can also pick **Folders only** or **Notes only** to list every folder or every note. Tap **Clear filters** to see your folders again.`,
  },
  {
    id: 'note-tags',
    section: 'Basics',
    icon: 'pricetags-outline',
    title: 'Favourites and tags',
    summary: 'Keep important notes close, and group notes from different folders.',
    body: `## Favourites
Star the notes and folders you use most, like the chapter you are studying this week. Tap **Favourite** in the row at the top of the Notes tab to see them all; tap **All** to go back. **Folder** and **Files** show only folders or only notes the same way.
- **Note**: open it, tap **⋮** at the top and choose **Add to favourites**.
- **Folder or note in a list**: tap its **star**.

## Mark a note as Read, Important…
Mark each note by how it stands with you. Its colour shows down the left edge of the note:
- **Important**: red
- **Need to recall**: orange
- **Have a doubt**: purple
- **Still reading**: blue
- **Read**: green

Open a note, tap **⋮** at the top and choose **Mark as…**, then turn on the marks you want. A note can have more than one. To mark many at once, select them in the list, tap **More** and choose **Mark as…**. To see only the notes with a mark, tap the **filter** button on the Notes tab and pick it under **Marked as**.

## Tags
A **tag** is a coloured label, like "Exam 1", "Important" or "Revise again". A note can have several tags, and notes from any folder can share a tag.
1. Open a note, tap **⋮** at the top and choose **Edit note**.
2. Under **Tags**, tap a tag to add it, or type a new one and tap **Add**.
3. Tap **Save**.

To see the notes with a tag, tap the **filter** button on the Notes tab and pick it. You can also tap **search**, type its name and tap the tag to see every note with it. From there you can rename the tag, change its colour or delete it. ==Deleting a tag keeps the notes.==

==Tip:== before a test, tag every note you need with the test's name. Then one tap shows everything to revise.`,
  },
  {
    id: 'cornell',
    section: 'Basics',
    icon: 'grid-outline',
    title: 'Cornell notes',
    summary: 'A note-taking layout that is made for revising.',
    body: `**Cornell notes** split a page into three parts:
- **Cues** on the left: keywords or questions
- **Notes** on the right: the details for each cue
- **Summary** at the bottom: the main ideas in a few lines, in your own words

## Use them
1. In a new note, choose **Cornell** at the top.
2. Write a cue and its notes in each row. Tap **Add row** for more.
3. Write the summary after class, while it is fresh.

==Tip:== to revise, cover the notes side and answer each cue from memory.

## Boxes and diagrams
- The **✓ box** and **✗ box** buttons in the toolbar add an **Advantages** or **Limitations** box. A ✓ box and a ✗ box written one after the other sit side by side on a wide screen.
- Ask your AI app for "Cornell notes with a diagram" and it can draw a labelled diagram into the note. **Tap a diagram** to see it full screen.
- Cornell notes are shown in a **handwritten font**. To change it, tap **⋮** › **Use normal font**.

You can switch a note between Plain and Cornell at any time. Nothing you wrote is lost.`,
  },
  {
    id: 'handwriting',
    section: 'Basics',
    icon: 'brush-outline',
    title: 'Handwritten notes',
    summary: 'Write notes by hand with your finger or a digital pen.',
    body: `A **handwritten note** is a sheet of paper you write on with your **finger**, a **digital pen** (stylus) or a mouse.

To **zoom**, pinch the page with two fingers, or use the magnifying glass buttons above it (with a mouse, **Ctrl** + scroll). Move around with two fingers or the hand tool. Tap the percentage to fit the page again.

## Write one
1. In a new note, give it a title and choose **Handwritten** at the top.
2. Write on the page. Choose the **pen** or **highlighter**, a colour, and how thick the line is.
3. Tap **Save**.

## Tools
- **Eraser**: rub over a line to remove it.
- **Select** (the lasso): draw a loop round some writing, or tap a line, to select it. Drag inside the dashed box to **move** it, tap a colour to **recolour** it, or **Duplicate** or **Delete** it.
- **Undo** and **Redo** fix a mistake. **Clear** (the bin) empties the page.
- **Lined**, **squared**, **dotted** or **plain** paper.
- Tap the **palette** next to the colours to pick **any colour**. Colours you pick are kept under **Recent**.
- **More space** makes the page longer. **Trim empty space** cuts off the empty part at the bottom.
- **Add page** starts a new page (up to 20). Turn pages with **‹ ›** under the page, or **Delete page**.

==While you write, the page does not scroll.== Tap the **hand** to scroll, then tap the pen to write again.

To read the note, open it and **tap the page** to see it full screen. Pinch to zoom in.

## Type it out with AI
The AI can read your handwriting and type it out. Then you can search it, read it aloud, make flashcards from it and use the other AI tools on it. You need to be signed in.
1. Open the note and tap the **sparkles** next to **Edit** (or **⋮** › **Type it with AI**).
2. Choose **Tidy study note** (headings and bullet points, spelling fixed) or **Word for word**. Under **Anything else?** you can add, for example, which language it's in.
3. Check the text. Tap **My handwriting** to look at your pages again. **[?]** marks a word the AI couldn't read.
4. Tap **Make this a typed note**. Your handwriting stays with the note, at the end under **My handwriting**. Or tap **Save as a new note** to keep the handwritten note as it is.
5. To remove your handwriting later, tap it at the end of the note, then tap the **bin** at the top. The typed text stays.

A long note is read a few pages at a time. Each part uses AI credits.

## A page for each heading or question
In any typed note, **tap a heading** (like "1 Learning objectives"), a **question** (a line starting "Q1.") or an **exercise**, or the **pen** next to it. It opens a page just for that heading or question, so you can work it out by hand. Every heading and question has its own page.

What you write then shows **with the note**, in both the standard and textbook views. Tap the writing to add to it. To read without it, tap **⋮** › **Hide my handwriting**. In the standard view, writing for headings sits under them and the rest is listed at the end.
- It saves by itself as you write.
- Need more room? Tap **Add page** to give that heading or question more pages.
- A **filled pen** means that page has your writing on it.
- **Previous** and **Next** at the bottom go to the pages of the headings around it.

==Tip:== your handwriting is a drawing, so it can't be searched, read aloud or turned into flashcards until it's typed out (see **Type it out with AI**). Search finds the note by its title.`,
  },
  {
    id: 'import-handwriting',
    section: 'Basics',
    icon: 'camera-outline',
    title: 'Import handwritten notes',
    summary: 'Photos or PDFs of notes written on paper, typed into a note by AI.',
    body: `Notes you wrote **on paper** can become a typed note: take photos of the pages, or choose photos (JPG, PNG, WEBP) and PDFs. You need to be signed in.

## Import them
1. In **Notes**, tap **Create** › **Import handwritten notes** (or the **+** button).
2. Tap **Take a photo**, **Choose photos** or **Choose PDFs**. Add as many pages as you need, up to 20 at a time.
3. Put the pages in order with the **arrows**, and remove any you don't want.
4. Choose how it is typed:
- **Exact transcription**: word for word, as you wrote it
- **Structured notes**: your words, with headings, lists, definitions and tables
- **Clean notes**: spelling fixed and shorthand written out
- **Exam-ready notes**: definitions, key points and formulas laid out to revise from
5. Choose what else to make: a **summary**, **Key points**, **Questions & answers** and **Quiz** tabs, formulas, and pictures of your drawings. Choose the folder under **Save in**.
6. Tap **Import**. It says how many AI credits it uses before it starts.

You can leave the screen while it is being read. It shows at the top of **Notes**, above **New** (and in the folder it goes into), with how far it has got: tap it to open it. It's also under **Pick up where you left off** when you open **Import handwritten notes** again.

## Check it
- Compare each page with **Original page** (on a big screen they are side by side).
- **Highlighted** words are ones the AI wasn't sure of, and **[?]** a word it couldn't read. Tap **Looks right**, or **Change it** to type the right word. **Edit**, beside **Save note**, changes anything else on the page.
- **Drawings**: your own drawing is cut from the page. Next to it there may be a matching picture from **Wikimedia Commons** (who made it is shown under it), or one **redrawn by AI**: check its labels.
- **Refine** (optional, beside **Save note**): have AI **Improve**, **Simplify**, **Expand**, **Shorten**, **Fix mistakes**, **Add examples**, or change it **Your own** way. You see the new version next to **Before**, and **Save the AI version** chooses which one is saved. While it is, **Edit** changes the AI version. Your drawings stay where they are, and words still marked keep their **[?]**.
- Tap **Save note**. Words you didn't check are saved with **[?]** after them, so you can fix them later.

The note is then like any other: open it, edit it, search it and move it. The tabs are at the top of the note. With **Keep the original pages** on, your photos and PDFs are attached to it.

Don't need a photo any more? In the note, tap it to open it full screen, then tap the **bin** at the top. The typed text stays. To remove a PDF, tap **Edit** on the note.

==Tip:== bright, flat photos with the whole page in them read best. AI can make mistakes, so check names, numbers and formulas against your pages.`,
  },
  {
    id: 'voice-typing',
    section: 'Basics',
    icon: 'mic-outline',
    title: 'Voice typing',
    summary: 'Say your notes, cards and questions instead of typing them, even in another language.',
    body: `Tap the **microphone** next to a text box to say what goes in it. It's there for a note's title and text, Cornell cues and notes, a card's question and answer, note tabs, the study assistant and the boxes in the AI tools.

## Say it
1. Tap the **microphone**. StudyMeAI starts listening.
2. Speak. Your words appear as you say them.
3. Tap the **red button** when you're done. Tap the microphone again to say more, or **Start again** to clear it.
4. Tap **Add**. The words go where your cursor was, or at the end.

In English you can say **comma**, **full stop**, **question mark**, **new line** or **new paragraph**.

## Your language
Tap the language at the top to choose the one you speak, like **Hindi** or **English (India)**. StudyMeAI remembers it on this phone.

## Let StudyMe AI write it
With an account, choose under **Write as**:
- **My words**: what you said, as you said it.
- **Tidied up**: punctuation and paragraphs added, misheard words fixed and "um"s left out.
- **Study notes** (in a note): headings, bullet points and key words in bold.

Tap **Write in** to get it in another language: speak Hindi and get English notes, for example. Then tap the button (like **Make notes** or **Translate into English**), check what StudyMe AI wrote and tap **Add**, or **Add my words instead**. Each use counts towards your daily AI limit.

## Good to know
- The first time, allow StudyMeAI to use the **microphone** (on an iPhone, also **speech recognition**). If you said no, tap **Open settings** in voice typing and turn it on.
- Your phone or browser turns speech into text, often with Google's or Apple's speech service, so it usually needs the internet.
- On a computer, use **Chrome**, **Edge** or **Safari**.
- If voice typing says to update the app, install the latest version from the app store.

==Tip:== speak in short sentences, and wait a moment after your last word before tapping the red button.`,
  },
  {
    id: 'notes-to-cards',
    section: 'Basics',
    icon: 'copy-outline',
    title: 'Turn notes into flashcards',
    summary: 'Make cards from a note in a few taps.',
    body: `Open a note, tap **⋮** at the top and choose **Make flashcards**. StudyMeAI finds cards in your note:
- **Cornell notes**: each cue becomes a question, and its notes become the answer.
- **Plain notes**: a line like "Speed: distance ÷ time" becomes a card, and so does each heading with the text under it.

Check the cards, change any you like, and untick the ones you do not want. You can also add cards of your own. Then choose a deck (or make a new one) and tap **Add**.`,
  },
  {
    id: 'studying',
    section: 'Studying',
    icon: 'play-circle-outline',
    title: 'Studying a deck',
    summary: 'Go through cards one by one and test yourself.',
    body: `Studying shows your cards one at a time, ==question first==.

## How it works
1. Read the question and try to answer it in your head (or out loud).
2. Tap **Show answer**, or tap the card, to turn it over.
3. Rate how well you knew it: **Hard**, **OK** or **Easy**. The next card appears.

## Other controls
- **Prev**: go to the previous card
- **Next**: skip a card without rating it (on the last card it says **Finish**)
- **Shuffle**: cards come in a random order by default. Tap it to go through them in order instead, and again to mix them
- **Timer**: in a deck, tap the clock next to **Study** to give each card a time limit, or choose **Custom** to type your own. When it runs out, the next card shows by itself. Tap the countdown to pause it.
- **Star**: add the card to your favourites
- The bar at the top shows how far you are.

Every card starts on its question, so you never see the answer by accident.`,
  },
  {
    id: 'rating',
    section: 'Studying',
    icon: 'speedometer-outline',
    title: 'Hard, OK and Easy',
    summary: 'Rate each card so you can focus on what you find hard.',
    body: `After you see an answer, tell StudyMeAI how it went:
- **Hard**: you did not know it, or it took a long time
- **OK**: you got it, but had to think
- **Easy**: you knew it straight away

StudyMeAI remembers the **latest** rating of every card. Cards you have not rated yet are called **New**.

## Why rate?
Ratings let you revise smarter. In **Create revision** you can choose only the Hard cards, so you spend your time where it matters. In a deck, each card shows its latest rating as a small coloured tag.

Be honest. Rating a card Easy when it was Hard only hides it from the practice you need.`,
  },
  {
    id: 'revision',
    section: 'Studying',
    icon: 'git-merge-outline',
    title: 'Create revision',
    summary: 'Mix decks and choose exactly which cards to revise.',
    body: `A **revision** mixes cards from several decks into one shuffled session. It is great before an exam.

## Make a revision
1. Tap **Create revision** in the Flashcards tab (or from the **+** button).
2. Under **Which cards?**, choose the ratings to include: **Hard**, **OK**, **Easy** and **New**. Tap a chip to turn it on or off.
3. Turn on **Favourites only** if you just want your starred cards.
4. Tick the decks to include, or tap **Select all**.
5. Check the count at the bottom, then tap **Start revision**.

The name of the deck appears above each card, so you know which subject it is from.

==Try this:== turn on only **Hard** and **New** for a quick session on what you do not know yet.`,
  },
  {
    id: 'calendar',
    section: 'Studying',
    icon: 'calendar-outline',
    title: 'Calendar and reminders',
    summary: 'Plan study sessions and revision days, add exams, and get reminded on time.',
    body: `The **Calendar** puts everything that has a day in one place. Open it with the **calendar** at the top of **Home**, or **More → Calendar Reminder**.

## What's on it
- **Study sessions**, **reminders** and **exams** you add
- **Learning path sessions** from your active paths
- **Recall me** cards, at the time each comes back
- **Reviews due**: the flashcards and Memories questions spaced repetition brings back on each day. Today has everything due by today.
- **Studied**: how long you studied on the days before

Each kind has its own colour, and each day on the month gets a dot for each kind on it. Tap a day to see its list. Tap the chips under the month to hide a kind, and again to show it.

## Study sessions
A study session is a time to study a subject, like **Maths from 9:30 am to 11:00 am**. When it's time, your phone says **It's time to study** with the subject and its times, even with the app closed.
1. Tap **Add**, then **Study sessions** (or open **More → Study Sessions** and tap **Add**).
2. Type what you'll study, e.g. "Maths".
3. Tap its days, e.g. Mon, Tue, Fri. It repeats **every week**; for a single time, tap **One day** and pick the day.
4. Tap **Starts** and set the time on the clock (the hour, then the minutes, or the keypad button to type it), then tap how long you'll study (or **Ends** for an exact end).
5. To plan more than one, tap **Add another subject**: the next one starts when the one before ends. Each can have its own days, e.g. Maths on Mon, Tue, Fri and Science on Wed, Thu, Sat at the same time. Two sessions on the same day can't share a time.
6. Tap **Add session** (or **Add 2 sessions**…).

The rest is ready as it is, and you can change it: **Remind me** (at the start, or 5 to 30 minutes before), **Study from** (a deck, note or learning path to open), and **More options** (the day it starts or ends, every month, notes).

**More → Study Sessions** lists today's sessions (with **Now** on the one going on) and all those still to come. Tap one to change or delete it, or the circle to tick it off. When the reminder comes with the app open, **Start** opens what the session is about, **Snooze** brings it back in 10 minutes, and the banner goes once the session is over.

## Add a reminder
1. Tap **Add**, then **Reminder**.
2. Say what to do, e.g. "Revise chapter 3".
3. Under **Opens**, pick a deck, note, folder, quiz or learning path, or the **flashcards due** or **Memories**. The reminder opens it, and takes its name.
4. Pick the day and tap the **Time** to set it on the clock (or turn on **All day**), whether it **repeats** (every day, on the weekdays you pick, or every month), and when it **reminds** you.
5. Tap **Add reminder**.

You can start one from a deck too (the **alarm** at the top), from a note (**⋮ → Remind me to revise it**) or from a quiz.

Times follow your phone's clock (5:30 pm or 17:30). To pick one yourself, go to **More → Settings → Time format**.

## Exams and revision days
Tap **Add**, then **Exam**. Give it a name and a day, and pick what to revise. Under **Plan revision days**, choose the days before it (2 weeks, 1 week, 3 days, 2 days or the day before) and a time: each becomes a reminder to revise. Exams coming up show at the top of the Calendar, with how many days are left.

## Plan with AI
Tap **Add**, then **Plan with StudyMe AI**, and say what to be reminded of in your own words, for example "My chemistry exam is on the 15th at 9:00. Plan revision 7, 3 and 1 days before it" or "Remind me to study my Biology deck every weekday at 17:00". Tap an example to start from one. StudyMe AI plans the reminders and exams, links them to your decks, notes and paths, and shows them to you first: untick any you don't want, then tap **Add**.

Or tap **Plan with ChatGPT or Claude**: it writes the request for you to copy or open there, with your time zone. Turn on StudyMeAI in the chat, and the reminders arrive on your Calendar on the next sync. You can also ask it what's on your calendar, to move an exam, to tick a reminder off or to delete one. A reminder an AI added says so in its menu.

## When a reminder comes
Your phone notifies you at the time you chose, even with the app closed. With the app open, a banner shows at the top:
- **Done** ticks it off
- **Snooze** brings it back in 10 minutes
- **Study** (or **Open**) takes you to what it's about, and ticks it off

While you're studying or taking a quiz, the banner waits until you finish. On the Calendar, tap the circle next to a reminder to tick it off, or tap the reminder to open, edit or delete it.

## Recall me
While studying, tap **Recall me** on a card to see it again: after a few minutes (it comes back in the same session too), after a few days, or at a **day and time** you pick. A reminder goes off when it's ready. On a deck, tap **⋮** on a card (or select cards and tap **More**) for **Recall me…** too.

The **Recall me** tile on **Flashcards** lists the cards waiting. Tap the calendar next to one to move it to another time.

==Tip:== to stop these reminders, tap the **gear** on the Calendar and turn off **Remind me of my calendar** or **Remind me when a card is ready**.`,
  },
  {
    id: 'quiz-tabs',
    section: 'Studying',
    icon: 'checkbox-outline',
    title: 'Quiz tabs and Memories',
    summary: 'Write your own questions in a note, answer them, and let them come back in time.',
    body: `A **Quiz** tab keeps your own questions next to a note: **fill in the blank** (you type the missing words), **multiple choice**, **true or false** and **written answers**.

## Make one
1. Open a note, tap **⋮** and choose **Add a tab**, then **Quiz**.
2. Pick the kind of each question and write it. For a blank, write the whole sentence, select the missing words and tap **Make blank** (or type a line of underscores where they go).
3. Tap **Add tab**.

In the **textbook view**, select a few words and tap **Make question**: they become the blank in their sentence. A longer selection becomes a written question.

## Answer them
Open the tab and answer each question: it is checked straight away, with your score at the top. **Take as a quiz** plays them as a quiz, listed in **Quizzes** with your scores.

## Memories
**More → Memories** asks your quiz questions again just before you would forget them. Get one right and it comes back in a few days, then later each time. Miss one and it comes back tomorrow, and once more before you finish. Up to 20 new questions start each day.

In the tab's editor, the **Quizzes** and **Memories** switches choose where its questions also show.`,
  },
  {
    id: 'summary',
    section: 'Studying',
    icon: 'stats-chart-outline',
    title: 'End of a session',
    summary: 'See how it went and revise the cards you pick again.',
    body: `When you finish the last card you see a summary:
- How many cards you rated **Easy**, **OK** and **Hard**, and how many you skipped (**Unmarked**)
- Your cards, grouped as **Unmarked**, **Easy**, **OK** and **Hard**
- How long each card took, kept hidden until you ask for it

## Time per card
StudyMeAI times how long each card is on screen. Tap **Show** on the **Time per card** box to see your cards from slowest to fastest, with your average. Slow cards are often the ones you are unsure of: tick them, or tap **Select slowest 3**, to add them to your next round.

## Revise again straight away
Your **Hard** cards are already ticked. Tick or untick any card, or tap **Select all** / **Clear** on a group. Then tap **Revise selected** to start a new round with just those cards.

Other choices:
- **Study all again**: go through the same cards once more
- **Back**: return to where you started`,
  },
  {
    id: 'favourites',
    section: 'Studying',
    icon: 'star-outline',
    title: 'Favourites',
    summary: 'Star important cards and find them in one place.',
    body: `Star a card to keep it in your **Favourites**. You can do this while studying (the star at the top) or in a deck's card list.

## See your favourites
Open **Flashcards → Favourites**. Your starred cards are ==grouped by the deck they come from==. Tap a deck's name to open that deck.

- Tap **Revise favourites** to study all of them in one session.
- Tap the star on a card to remove it from your favourites.

Favourites are also a filter in **Create revision**, so you can mix "Favourites only" with ratings like Hard.`,
  },
  {
    id: 'streak',
    section: 'Good to know',
    icon: 'flame-outline',
    title: 'Streak and consistency',
    summary: 'Build a habit by studying a little every day.',
    body: `On **Home**, the **Consistency** box shows your study habit.
- **Streak**: how many days in a row you reached your daily study goal (30 minutes unless you set another in **Goals**). Notes, flashcards, quizzes, practice and learning paths all add to it. A shorter day still shows on the grid and earns XP, but doesn't keep the streak.
- **Best**: your longest streak so far.
- **Grid**: one square per day. A filled square means you reached your daily goal, so the day counts for your streak; the darker it is, the longer you studied. A day with some study under the goal gets a yellow outline only. Tap a square to see how long you studied and how far it was from the goal.

Tap your streak for **Consistency**:
- **Streak freezes**: every 7 days in a streak earn one (up to 2). A missed day uses it by itself.
- **Consistency score**: 60 points for how many days you studied in the last 28, 40 for how many met your daily goal
- **Goals**: how today and this week are going against your goals
- A calendar, and weekly and monthly challenges

Tap the **Consistency** heading for all your progress (**Consistency & Stats**): study time, flashcard accuracy, subjects, achievements, reports and study tips.

**Study settings**: tap **Settings** at the top of **Consistency & Stats**, or its **Daily Goal** box, to change your goals (minutes a day, and minutes and days a week) and your study reminder. A new goal counts from today; earlier days keep the goal they had.

**Spaced repetition**: a card you rate Hard is due the next day. OK and Easy make it due after 3, 7, 14, 30, then 60 days. It is mastered once it reaches 30 days after at least 3 successes on time.

A card counts once per session when you rate it. When you are signed in, your streak and grid are saved to your account, so they match on every device.

==Tip:== ten minutes a day beats two hours the night before a test.`,
  },
  {
    id: 'notifications',
    section: 'Good to know',
    icon: 'notifications-outline',
    title: 'Notifications',
    summary: 'What needs you today, and what your phone can remind you of.',
    body: `Tap the **bell** on **Home** (or **More → More tools → Notifications**). A dot on the bell means something is new.
- **Needs you today**: your streak, today's study sessions and Calendar reminders, exams this week, Recall me cards that are ready, cards and Memories questions that are due, today's learning path sessions, and AI work that is ready.
- **Recent**: badges, new levels, finished challenges and XP lost in the last two weeks.

Tap one to open it.

## On your phone
Tap the **gear** on **Notifications** to choose what your phone tells you, and when:
- **Study reminder** on the days you pick
- **Streak saver** in the evening, while today's goal isn't met
- **Due reviews** in the morning, when cards or Memories questions are due
- **Learning path sessions**, 10 minutes before each one
- **Calendar reminders**, at the time each study session, reminder or exam on your **Calendar** is set to remind you
- **Recall me**, when a card you asked to see again is ready
- **AI results**, when a roadmap or new questions are ready while you're away from the app
- **Weekly summary** on Sunday, about the week before

Your phone asks once whether StudyMeAI may send notifications. If you said no, the gear shows how to turn them on in your phone's settings. They come on the app, not the website: there, Calendar reminders and Recall me show as a banner while StudyMeAI is open, and as your browser's notification if you allow it.`,
  },
  {
    id: 'your-data',
    section: 'Good to know',
    icon: 'phone-portrait-outline',
    title: 'Your data',
    summary: 'Where your decks and notes are kept, and how backup works.',
    body: `As a **guest**, your decks, cards, notes, files and progress are saved ==only on this device==.
- They stay when you close the app or restart your phone.
- They are deleted if you uninstall the app or clear its data.

## Sign in to back up
Open **More → Account** and sign in. Everything you made as a guest moves into your account and is kept the same on every device you sign in on.
- Decks, cards, notes, folders, tags and your study streak are backed up.
- Pictures and recordings stay on the device for now.`,
  },
  {
    id: 'ai-tools',
    section: 'Good to know',
    icon: 'sparkles-outline',
    title: 'AI tools in the app',
    summary: 'Ask about your notes, summarize, make quizzes, and get help with hard cards.',
    body: `Tap the **Ask AI** bar on Home (or **More → AI Tools**) to see them all. They need a free account. Each use costs AI credits, and the screen shows how many you have left today (see **Your plan and AI credits**).

## The tools
- **Study assistant**: ask about a note, a folder or all your notes. Each answer says which notes it used, or that the answer **isn't in your notes**. Save any answer as a note.
- **Summarize**: a quick or detailed summary, exam notes with model answers, key points, definitions, or last-minute revision. Save it as a note or a tab.
- **Quizzes**: multiple choice, true or false, fill in the blanks and written answers. Retry the ones you missed until you get them right.
- **Flashcard coach** (on each deck): the cards you keep rating Hard, explained another way, plus new related cards.
- **Learning insights**: your strong and weak topics and what to revise next. **Explain with AI** puts your numbers into words without making up new ones.
- **Type your handwriting**: the AI reads a handwritten note and types it out, as a tidy study note or word for word. Check it, then make it a typed note. Your handwriting stays with it.
- **Import handwritten notes**: photos or PDFs of notes written on paper, typed into a note with tabs for key points, questions and a quiz. Check the words the AI wasn't sure of, then save it in a folder.

On a note, they are under **⋮ → AI tools** (on a handwritten note, **⋮ → Type it with AI**). Select a note or folder in Notes and tap **More** for them too.

## While it works
In a note, you don't have to wait. Close **Ask AI**, or go back to the note, and the AI carries on. A bar at the top of the note says what it is **working on**, and when it **is ready**: tap it to see the answer. If it didn't work, tap it to see why and try again. ==Keep the app open until it is ready.==

## Undo what the AI changed
After the AI changes a note, **Undo** and **Redo** show at the top of it. Undo puts the text back as it was, one change at a time. They stay until you close the app, tap **✕** beside them, or change the note in **Edit** or on another device.

## You stay in control
Everything the AI makes is shown to you first. You can change it, remove parts, or not save it. It never changes your cards' progress.

==Tip:== AI can make mistakes. Check answers against your notes.`,
  },
  {
    id: 'plans',
    section: 'Good to know',
    icon: 'ribbon-outline',
    title: 'Your plan and AI credits',
    summary: 'What your plan gives you each day, and where to see what you have used.',
    body: `Open **More → Account** and look under **Your plan**: the AI credits you have used today, your file storage, and the changes ChatGPT or Claude made today. Tap it to compare the plans.

## AI credits
Each use of an AI tool costs AI credits. The AI screens show what a request used and how many you have left today. You get your plan's credits again every day at midnight, India time.

If a request needs more credits than you have left, StudyMeAI may offer a lighter version that needs fewer.

## Your free trial
A new account gets a free trial of the Starter plan. **Your plan** shows when it ends. After that you're on Free, and nothing is deleted.

## File storage
Pictures, PDFs and other files you add count towards your plan's storage. If you have more than it allows, your files stay and still open: you just can't add new ones until you delete some.

When a paid plan ends, files over Free's storage are kept for 12 months. After that, the oldest are deleted until the rest fit. We email you 3 months, 1 month and 1 week before, and **Your plan** shows the date. Your notes and flashcards are never deleted.

## ChatGPT and Claude
Changes ChatGPT or Claude make in StudyMeAI (a new deck, a note, a reminder) count towards a daily limit on some plans. Reading your notes doesn't count, and neither uses your AI credits.

## Learning paths and Memories
Making a new learning path and putting questions in Memories come with some plans (**Plans** shows which). On a plan without them, what you already have keeps working: your learning paths go on, and the questions already in Memories keep coming back.

## Study music and background sounds
The music button on the study and note screens plays study music (lo-fi, piano and more) and background sounds (rain, waves, noise) while you study. They come with Starter and the plans above it, and with the free trial. On Free they show with a lock, and the focus timer still works.

## Ads on Free
The Free plan has a few ads, kept away from your studying. They never show while you study, take a quiz or review, or in your first minutes in the app.
- **Break ads:** at most one every 2 hours, only as you leave a study session, a quiz or a review.
- **Ads for AI credits:** when you run out of AI credits, you can choose to watch a short ad for 1 more, up to 3 a day. Find it under the AI screens and in **Your plan**. Credits from ads are for that day only.

The ads aren't picked from what you do in StudyMeAI. Other plans have no ads.

## Users on Pro and Pro Max
Pro is for up to 3 people and Pro Max for up to 5, you included. In **More → Account**, under **Users on this plan**, add someone by name: they get their own notes, decks and study history, and share the plan's AI credits and storage.

Tap someone to switch to them on this phone. Your notes stay in your account and leave the phone while they use it; theirs come back when you switch back. They have no email or password of their own, so only you can add or remove them, and signing out signs everyone out of the phone.

## Offers
Now and then StudyMeAI has an offer, such as a plan free for some days. The ones for you show on **Plans** under **Offers for you**: tap its button to take it, and **Your plan** shows when it ends. An offer may have a last day or a number of places, and some are only for new accounts.

Got an offer code? Tap **I have an offer code** on **Plans**, or open the offer's link on your phone. On a plan with more than one user, only the main account takes offers.

Paid plans can't be bought in the app yet.`,
  },
  {
    id: 'ai-apps',
    section: 'Good to know',
    icon: 'sparkles-outline',
    title: 'AI apps (ChatGPT, Claude)',
    summary: 'Let ChatGPT or Claude make notes, flashcards, learning paths and reminders for you.',
    body: `You can connect **ChatGPT** or **Claude** to your StudyMeAI account. Then ask it in a chat to make a deck, write notes or plan a learning path, and they appear in StudyMeAI by themselves within about 20 seconds while the app is open.

## Set it up
1. Sign in to StudyMeAI (**More → Account**).
2. Open **More → Help → Connect AI** and copy the connector link.
3. Add it to ChatGPT or Claude (steps below).
4. Sign in with the **same account (e.g. the same Gmail address)** you use in the StudyMeAI app, and tap **Allow**. With a different account, what the AI makes goes there and won't show up in your app.

## Connect ChatGPT
1. Open a web browser, go to **https://chatgpt.com** and sign in.
2. In the sidebar on the left, click **Plugins**. (Don't see it? Look under **More**.)
3. At the top right, click **Add**, then **Add custom MCP server**.
4. Fill in the form. **Name**: StudyMe AI. **Connection**: keep **Server URL** selected and paste the connector link. **Authentication**: OAuth.
5. Tick **I understand and want to continue**, then click **Create as a plugin**.
6. Click **Continue to StudyMe AI**. A StudyMeAI page opens: sign in with the **same account (e.g. the same Gmail address)** you use in the StudyMeAI app, check it shows that email, and click **Allow**.
7. Back in ChatGPT, start a new chat and choose **StudyMe AI** from the **+** menu.

Custom MCP servers need a paid ChatGPT plan; the Free plan can't add them.

## Test it
Send this in a new chat:

"Using StudyMe AI, write a note on photosynthesis in my folder "StudyMe Test". Add a Key points tab and a Questions & answers tab with 5 questions. Put a labelled diagram of photosynthesis in the note: a clear image from a public link such as Wikimedia Commons, with its source."

Then open **Notes → StudyMe Test**. You should see the note, marked **ChatGPT**, with the diagram in it, and two tabs next to its text: **Key points** and **Questions & answers**. The Connect AI screen has a **Copy prompt** button for this.

## What it can do
- See your decks, notes, folders and tags
- Make new decks, add cards to a deck, and write notes (plain or Cornell) in any folder
- Add tabs to a note: **Key points**, **Questions & answers**, or a **Quiz** of questions to answer in the app
- Put **reminders and exams** on your **Calendar**, with revision days before an exam, and move, tick off or delete them
- Plan a **learning path** for your goal and your study time, show it to you, and save it only when you say yes. Then write its lessons, add practice, tell you how you're doing and move sessions (see **Learning paths with ChatGPT or Claude**)
- Rename, edit, move or delete what you have, but only when you ask it to

Notes an AI writes show its name, like **ChatGPT**, so you can tell them apart.

## Good to know
Each time an AI writes a note in a folder, it also adds that note's key points to the folder's **Good to know** note, under the note's title. It is made with the first note and always sits last among the notes, as a page with a bulb on it. Read it before a test to revise the whole folder from one page.

When you delete a note, its section leaves **Good to know** too. If no points are left, the page is removed.

For notes you already have, ask your AI app: "Add good to know for the notes in my Traffic folder."

==Tip:== be specific. "Make 15 cards on the French Revolution for my History deck" works better than "make some cards".

For the Calendar, say the day and time: "Using StudyMeAI, remind me to study my Biology deck every weekday at 17:00. My time zone is Asia/Kolkata." The Calendar's **Add → Plan with ChatGPT or Claude** writes this for you.

For a learning path, **Learning paths → Plan a learning path → ChatGPT or Claude** writes the prompt for you.

## Stop it
Remove StudyMeAI from the AI app's connector settings.`,
  },
  {
    id: 'ai-learning-paths',
    section: 'Good to know',
    icon: 'map-outline',
    title: 'Learning paths with ChatGPT or Claude',
    summary: 'Plan a learning path in ChatGPT or Claude, make its lessons, practice and quizzes with any AI, or skip a step.',
    body: `ChatGPT or Claude can plan a whole **learning path** for you: a roadmap from where you are to your goal, with practice, projects and revision, fitted to your study days and times. You study it in StudyMeAI like any other path. It doesn't use your StudyMeAI credits.

First connect the AI app once (see **AI apps (ChatGPT, Claude)**), signed in with the **same account** you use here.

## Plan it
1. Open **Learning paths** and tap **Plan a learning path** (**Plan a new learning path** on the **Paths** tab once you have one), then the **ChatGPT or Claude** tab at the top.
2. Say what you want to learn, where you're starting and where you want to get. Tap an example to start from one.
3. Pick your study days and times, and how long it should take. **Add more details** for how you like to learn, the language for lessons, a syllabus note or anything else.
4. Tap **Copy prompt**, or **Open ChatGPT** or **Open Claude**. Turn on StudyMeAI in the chat, and send it.

The prompt says your level, days, times and time zone, so the AI app can start straight away instead of asking.

## Check it before it's saved
The AI app shows you the roadmap first: its stages, topics, projects, how long it takes and your first week of sessions. Ask for changes, for example "Make the first month slower" or "Add a project on files". When you like it, say **"Save it"**.

==Nothing is saved until you say yes.== StudyMeAI refuses to save a roadmap it hasn't shown you.

## Then
- The path shows up in **Learning paths** within about 20 seconds while the app is open, with its study sessions on your **Calendar**.
- If it says **Draft**, open it and tap **Start this path** to plan your sessions from today.
- Open a topic to study it. **Make the lesson** writes it with StudyMe AI, or ask the AI app to write it.

## One step at a time, with any AI
Each step of a topic (**Learn it**, **Practise**, **Pass the quiz**, **Revise it later**) can be made by ChatGPT, Claude, Gemini or any other AI, without connecting it. It uses none of your AI credits.

1. Open the topic and tap **Copy prompt for another AI** under the step, or in its **⋯** menu.
2. Tap **Copy prompt**, or an AI app to open it, and send the prompt there.
3. Copy its whole answer, come back and tap **Paste the answer**.
4. Check what it made, remove anything you don't want, and save it.

## Skip a step you don't need
Tap **Skip** under the step, or in its **⋯** menu. Skipping costs a little XP: 5 for the lesson, 10 for the practice and 10 for the quiz. Its study sessions leave your calendar, and revising later goes with the practice or the quiz.

To undo it, open the step's **⋯** menu and tap **Undo the skip**, or just do the step: either way the XP comes back.

You choose whether steps can be skipped when you make a path (**Allow skipping steps**), and can change it in the path's settings.

## Ask next, in the same chat
- "Write the lessons for the first module of my new learning path."
- "Add 3 practice exercises to each topic in the first module."
- "How am I doing on my learning path? What should I revise this week?"
- "I can't study tomorrow evening. Move that session to 7:00."
- "Add a project module at the end, and give me two more weeks."

It changes your path only when you ask, and never deletes what you've studied or your results. JavaScript and Python exercises it writes are run in the app before you see them; ones that don't pass their own tests are left out.

## It didn't show up
- Check the AI app said it **saved** the path. If it only showed it, say "Save it".
- Tap **Sync now** in **More → Account**.
- Make sure the AI app is signed in with the same account as this app (**More → Help → Connect AI** shows it).`,
  },
  {
    id: 'faq',
    section: 'Good to know',
    icon: 'chatbubbles-outline',
    title: 'Questions and answers',
    summary: 'Quick answers to common questions.',
    body: `## The Save button is grey
A card needs both a question and an answer. A deck needs a name.

## A PDF will not open
Your phone needs an app that can show PDFs. Most phones have one; if not, install a PDF reader.

## Recording does not start
StudyMeAI needs permission to use the microphone. Allow it when asked, or turn it on in your phone's settings for StudyMeAI.

## Voice typing does not get my words
Check that the language at the top of voice typing is the one you speak, and that you're online. Speak close to the phone in a quiet place. In a browser, use Chrome, Edge or Safari.

## Can I change a rating?
Yes. Study the card again and pick a new rating. StudyMeAI keeps the latest one.

## How do I see the welcome tour again?
Go to **More → Help → App tour**.

## How do I get the tips back?
Each screen shows a short tip until you tap **Got it**. To see them all again, go to **More → Help → Help & guide** and tap **Show tips again**.

## I deleted a deck or card by mistake
Open the Flashcards tab, tap the **bin** at the top, and tap the **restore** arrow next to the deck. Its cards come back with it, pictures and recordings too. Single cards you deleted are there as well. Decks and cards stay in the bin for 30 days.

## I deleted a note, a tab or a folder by mistake
Open the Notes tab, tap **Bin** (the bin icon) next to **Favourite** at the top, and tap the **restore** arrow next to it. A note comes back with its tabs and handwriting, and a tab goes back into its note. They stay in the bin for 30 days.`,
  },
];

export const GUIDE_SECTIONS: GuideTopic['section'][] = ['Basics', 'Studying', 'Good to know'];

export function findTopic(id: string): GuideTopic | undefined {
  return GUIDE_TOPICS.find((t) => t.id === id);
}

/** Topics whose title, summary or text contain every word of the query (ignoring case). */
export function searchGuide(query: string): GuideTopic[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return GUIDE_TOPICS;
  return GUIDE_TOPICS.filter((topic) => {
    const haystack = `${topic.title}\n${topic.summary}\n${toPlainText(topic.body)}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}
