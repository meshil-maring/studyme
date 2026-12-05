// How AI apps may format text in StudyMe (cards, notes and lessons). Its own module so the in-app
// AI actions (src/ai) can use it without importing the MCP tools.

export const FORMATTING =
  'Text can use light formatting: "# Heading", "## Subheading", "### Heading 3", "#### Heading 4", "- bullet", "1. numbered", tables ("| A | B |" rows, with a "|---|---|" line under the header row), **bold**, *italic*, __underline__, ==highlight==.';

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

/** Boxes and diagrams, for notes only (they'd crowd a flashcard). */
export const NOTE_EXTRAS =
  'Notes can also have boxes, each on its own lines and closed by a line with only ":::": ' +
  '":::good Advantages" (its "- " points show with a green ✓), ":::bad Limitations" (red ✗) and ":::note Title" ' +
  '(a purple box for other groups of points, e.g. measures or key facts). A :::good box straight after a :::bad ' +
  "one (or the other way round) sits beside it on wide screens. " +
  'DIAGRAMS: when the topic has a shape (a layout, structure, parts of something, a process, a cycle, a flow), ' +
  'add one labelled diagram where it belongs, written as SVG between ":::diagram <caption>" and ":::". ' +
  'Draw it so it reads well on a phone: viewBox about 400 wide (e.g. "0 0 400 300"), font-family="sans-serif", ' +
  'font-size 14 to 18, every label spelled out in full, at most about 10 labels, nothing tiny. Style it like ' +
  'hand-made study notes: dark grey (#374151) outlines 2 to 3 wide, soft fills (green #dcfce7, lavender #ede9fe, ' +
  'yellow #fef3c7), labels in rounded lavender boxes with a thin line or arrow to what they name, purple ' +
  '(#7c5cd6) arrows for movement or flow (use <marker> for arrowheads), round corners (rx). Plain SVG only: ' +
  'shapes, paths, text, markers, gradients. Scripts, event handlers, <foreignObject>, images, links, CSS and ' +
  'filters are removed or not drawn. Keep each diagram under 60,000 characters. ' +
  `MATHS AND TEXTBOOK NOTES (maths, physics, chemistry, engineering, computer science): ${MATHS} ` +
  'Code goes in ``` fences with the language. ' +
  'The app then shows the note like a textbook chapter: numbered sections (use "## " for sections, "### " for ' +
  'subsections), numbered equations, and these blocks, each closed by a line with only ":::": ' +
  '":::definition Name", ":::theorem Name" (also lemma, proposition, corollary, remark), ":::proof", ' +
  '":::example Title" (a worked example: start paragraphs with "Question:", "Step 1: …", "Step 2: …" and ' +
  '"Final answer:", each followed by its equations; \\boxed{} the result), ":::exercise [easy|medium|hard] Title" ' +
  '(numbered questions, with ":::hint" and ":::solution" blocks inside, shown folded), ":::summary" at the end ' +
  'and ":::references". Put "Chapter N: " in the title to number the chapter.';
