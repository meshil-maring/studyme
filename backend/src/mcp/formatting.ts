// How AI apps may format text in StudyMe (cards, notes and lessons). Its own module so the in-app
// AI actions (src/ai) can use it without importing the MCP tools.

export const FORMATTING =
  'Text can use light formatting: "# Heading", "## Subheading", "### Heading 3", "#### Heading 4", "- bullet", "1. numbered", tables ("| A | B |" rows, with a "|---|---|" line under the header row), **bold**, *italic*, __underline__, ~~strikethrough~~, ==highlight==.';

/**
 * Maths as LaTeX, so the app typesets it (stacked fractions, symbols, subscripts). For notes, and
 * for tabs and their questions and answers.
 */
export const MATHS =
  'Write every formula and every calculation in LaTeX, never as plain text: inline as $x^2+y^2=z^2$ and ' +
  'displayed on their own lines as $$…$$ (or \\[ … \\], or \\begin{align}…\\end{align}). Write fractions with ' +
  '\\frac{a}{b}, never a/b: e.g. $\\bar{x} = \\frac{5 + 10 + 15}{3} = \\frac{30}{3} = 10$ and $\\bar{x} = \\frac{\\sum x}{n}$. ' +
  'Use \\sum, \\sqrt{}, x_{i}, x^{2}, \\times, \\le, \\ge, and \\text{…} for words inside a formula. Chemistry with ' +
  '\\ce{2H2 + O2 -> 2H2O}. Write a dollar sign in text as \\$.';

/**
 * Maths on flashcards and in quizzes: LaTeX as in notes. The app typesets it on both sides of a card
 * and in a quiz's questions, options and explanations (on the web with KaTeX, on phones as pictures).
 */
export const CARD_MATHS =
  'Maths, physics and chemistry, on the front and the back of a card and in questions, options and explanations: ' +
  'write every formula in LaTeX, never as plain text: inline between $ signs, e.g. "What is the mean $\\bar{x}$?" and ' +
  '$\\mu_{r} = \\frac{\\sum (x-\\bar{x})^{r}}{n}$, and a formula that is a whole answer on its own line as $$…$$. ' +
  'Fractions as \\frac{a}{b}, never a/b; \\sum, \\sqrt{}, x_{i}, x^{2}, \\bar{x}, \\Delta; units with \\text{} ' +
  '($9.81\\,\\text{m/s}^{2}$); chemistry as \\ce{2H2 + O2 -> 2H2O}. Write a dollar sign in text as \\$.';

/**
 * How an SVG diagram in a note is drawn: part of NOTE_EXTRAS, and on its own for redrawing a drawing
 * from a student's handwritten pages (src/handwriting/diagrams.ts).
 */
export const DIAGRAM_STYLE =
  'Draw it so it reads well on a phone: viewBox about 400 wide (e.g. "0 0 400 300"), font-family="sans-serif", ' +
  'font-size 14 to 18, every label spelled out in full, at most about 10 labels, nothing tiny. Style it like ' +
  'hand-made study notes: dark grey (#374151) outlines 2 to 3 wide, soft fills (green #dcfce7, lavender #ede9fe, ' +
  'yellow #fef3c7), labels in rounded lavender boxes with a thin line or arrow to what they name, purple ' +
  '(#7c5cd6) arrows for movement or flow (use <marker> for arrowheads), round corners (rx). Plain SVG only: ' +
  'shapes, paths, text, markers, gradients. Scripts, event handlers, <foreignObject>, images, links, CSS and ' +
  'filters are removed or not drawn. Keep each diagram under 60,000 characters. ';

/** Boxes and diagrams, for notes only (they'd crowd a flashcard). */
export const NOTE_EXTRAS =
  'Notes can also have boxes, each on its own lines and closed by a line with only ":::": ' +
  '":::good Advantages" (its "- " points show with a green ✓), ":::bad Limitations" (red ✗) and ":::note Title" ' +
  '(a purple box for other groups of points, e.g. measures or key facts). A :::good box straight after a :::bad ' +
  "one (or the other way round) sits beside it on wide screens. " +
  'DIAGRAMS: when the topic has a shape (a layout, structure, parts of something, a process, a cycle, a flow), ' +
  'add one labelled diagram where it belongs, written as SVG between ":::diagram <caption>" and ":::". ' +
  DIAGRAM_STYLE +
  `MATHS AND TEXTBOOK NOTES (maths, physics, chemistry, engineering, computer science): ${MATHS} ` +
  'Code goes in ``` fences with the language. ' +
  'The app then shows the note like a textbook chapter: numbered sections (use "## " for sections, "### " for ' +
  'subsections), numbered equations, and these blocks, each closed by a line with only ":::": ' +
  '":::definition Name", ":::theorem Name" (also lemma, proposition, corollary, remark), ":::proof", ' +
  '":::example Title" (a worked example: start paragraphs with "Question:", "Step 1: …", "Step 2: …" and ' +
  '"Final answer:", each followed by its equations; \\boxed{} the result), ":::exercise [easy|medium|hard] Title" ' +
  '(numbered questions, with ":::hint" and ":::solution" blocks inside, shown folded), ":::summary" at the end ' +
  'and ":::references". Put "Chapter N: " in the title to number the chapter. ' +
  'MARKS: "{#Name}" written just before some words (or "{#}" at the end of a heading\'s line, for the whole ' +
  'section) is a place the student marked to come back to; the app lists the marks at the side of the note and ' +
  'jumps to them. Keep every mark where it is when you change a note, and add one only when the user asks. ' +
  'CHECKLISTS: "- [ ] Revise chapter 3" is a checklist item to do and "- [x] Read the summary" one that is done, ' +
  'one item a line; the student ticks an item by tapping its box. Use a checklist for things to do (a revision ' +
  'plan, steps to finish, topics still to learn), not for facts. To tick an item, change "[ ]" to "[x]" (or back), ' +
  'and keep the student\'s ticks as they are when you change a note. ' +
  'LAYOUT: "A. ", "B. " (or "a. ") lines are a lettered list; two spaces in front of a line indent it one step ' +
  '(for points under a point); "---" on its own line is a dividing line; lines between ":::center" (or ":::right") ' +
  'and a line with only ":::" sit in the middle (or at the right) of the page. Keep the student\'s indents, ' +
  'dividers and centred lines when you change a note. ' +
  'TABLES: in the "|---|---|" line, "|:-:|" centers a column and "|--:|" puts it at the right; in a cell, "<br>" is ' +
  'a new line and "\\|" a "|". Dashes with a space after them ("|-------- |") are a width the student set, and a ' +
  '"|---|" line under a row is that row\'s height and sides: keep both when you change a table. ' +
  'LINKS TO NOTES: "[[Note title]]" in the text links to the student\'s note with that exact title (any case), ' +
  '"[[Note title#Section]]" to a section in it (a heading\'s words), "[[Note title|words]]" shows other words, ' +
  'and "[[#Section]]" goes to a section of the same note. Tapped, the app opens that note there, e.g. "In ' +
  '[[1990 history|1990]], …". Only link to notes you know exist, by their exact title, and keep links when you ' +
  'change a note.';

/**
 * Where a connected AI app (ChatGPT, Claude) gets a note's diagram from, best first. Only for the MCP
 * tools: the in-app AI writes text only, so it can't fetch or generate images and keeps to SVG.
 */
export const DIAGRAM_ORDER =
  'DIAGRAM ORDER: when a note needs a diagram, use the first of these you can. ' +
  '1) A real image from a public https link (one the user shares, or a good, clear one you find online): ' +
  'upload it with upload_image `image_url`. Its link is kept and shown under the image as its source; when you ' +
  'attach it, pass `source_url` with the page that shows the image and its licence (e.g. its Wikimedia Commons ' +
  'page) if that is not the link you uploaded from, and say the author and licence in the caption when you know them. ' +
  '2) An image you generate with AI, but only after asking the user and hearing yes: upload it with upload_image. ' +
  '3) If neither works, an SVG ":::diagram" written in the note (see DIAGRAMS). ' +
  'Show an uploaded image where it belongs: in a new note, create_note_with_images with a ' +
  '":::image <attachment_id>" line in `body`; in an existing note, attach_image_to_note, then update_note with ' +
  'that line added to the body (in a Cornell note, pass `cornell_row` instead).';
