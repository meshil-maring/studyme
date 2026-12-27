package expo.modules.inkcanvas.editor

/**
 * How the editor shows each line of a note written in the app's Markdown (the rules of
 * mobile/src/lib/rich-text.ts): which characters are marks to hide, and what they mean. Nothing is
 * added or left out of the text; the editor only draws it differently.
 */
internal object MarkdownPlan {
  // How a run of characters looks, as bits.
  const val BOLD = 1
  const val ITALIC = 2
  const val UNDERLINE = 4
  const val STRIKE = 8
  const val HIGHLIGHT = 16
  const val CODE = 32
  const val LINK = 64
  const val FADED = 128
  const val SERIF = 256

  const val ALIGN_LEFT = 0
  const val ALIGN_CENTER = 1
  const val ALIGN_RIGHT = 2

  const val BOX_NONE = 0
  const val BOX_GOOD = 1
  const val BOX_BAD = 2
  const val BOX_NOTE = 3

  /** The most steps of indent a line has (as INDENT_MAX). */
  const val INDENT_MAX = 6

  private val INLINE = Regex(
    "`([^`\\n]+)`|\\{#[^{}|\\n]{0,80}\\}|\\[\\[([^\\[\\]\\n]{1,300})\\]\\]|\\*\\*(.+?)\\*\\*|__(.+?)__|==(.+?)==|~~(.+?)~~|\\*([^*\\s][^*]*?)\\*",
  )

  /** A pair of marks with nothing between them yet, as the toolbar puts them in: "****". */
  private val EMPTY_PAIR = Regex("\\*\\*\\*\\*|____|====|~~~~")

  private val FENCE_OPEN = Regex("^:::\\s*([a-zA-Z]+)\\b\\s*(.*)$")
  private val IMAGE_LINE = Regex("^:::\\s*image\\s+([A-Za-z0-9-]{1,100})\\s*$", RegexOption.IGNORE_CASE)
  private val CODE_FENCE = Regex("^```\\s*([\\w+#.-]*)\\s*$")
  private val SVG_FENCE = Regex("^```\\s*svg\\b", RegexOption.IGNORE_CASE)
  private val MATH_FENCE = Regex("^```\\s*(math|latex|tex|katex)\\s*$", RegexOption.IGNORE_CASE)
  private val MATH_ENVIRONMENT = Regex("^\\\\begin\\{(equation|align|gather|multline|alignat|flalign)(\\*?)\\}")
  private val RULE_LINE = Regex("^([-*_])(?: *\\1){2,}$")
  private val CHECK_LINE = Regex("^[-•] \\[([ xX])\\](?: (.*))?$")
  private val NUMBER_LINE = Regex("^(\\d+)\\. (.*)$")
  private val LETTER_LINE = Regex("^([A-Za-z])\\. (.*)$")

  private val ALIGNS = mapOf("left" to ALIGN_LEFT, "center" to ALIGN_CENTER, "right" to ALIGN_RIGHT)
  private val BOX_KINDS = mapOf(
    "good" to BOX_GOOD, "pros" to BOX_GOOD, "advantages" to BOX_GOOD,
    "bad" to BOX_BAD, "cons" to BOX_BAD, "limitations" to BOX_BAD,
    "note" to BOX_NOTE, "info" to BOX_NOTE, "key" to BOX_NOTE, "tip" to BOX_NOTE,
  )

  /** Textbook blocks (":::definition Limits") and what the editor calls them. */
  private val ENV_KINDS = mapOf(
    "definition" to "Definition", "defn" to "Definition", "theorem" to "Theorem", "thm" to "Theorem",
    "lemma" to "Lemma", "proposition" to "Proposition", "prop" to "Proposition", "corollary" to "Corollary",
    "remark" to "Remark", "proof" to "Proof", "example" to "Example", "exercise" to "Exercise",
    "exercises" to "Exercise", "problem" to "Exercise", "problems" to "Exercise", "practice" to "Exercise",
    "hint" to "Hint", "solution" to "Solution", "answer" to "Answer", "answers" to "Answer",
    "summary" to "Summary", "references" to "References", "bibliography" to "References",
  )

  enum class Kind {
    /** A paragraph, or an empty line. */
    TEXT,
    HEADING,
    BULLET,
    /** A numbered or lettered list item: its marker is `marker` ("3.", "C."). */
    NUMBER,
    CHECK,
    /** "---": drawn as a line across. */
    RULE,

    /** A line of block syntax only (":::center", ":::", a closing "```"): hidden, and short. */
    FENCE,

    /** A box's first line (":::good Advantages"): its title, the marks hidden. */
    TITLE,

    /** A line shown as a label in place of its words: an image, a diagram, the start of code. */
    LABEL,
    CODE,
    MATH,

    /** A line of a table, its "|"s drawn as the lines between cells. */
    ROW,

    /** The |---|---| line under a table's header. */
    DIVIDER,
  }

  /** Some characters of a line (from `start` to `end`, counted from the line's start). */
  data class Run(
    val start: Int,
    val end: Int,
    val style: Int = 0,
    /** A mark: not shown. */
    val hide: Boolean = false,
    /** A place mark ("{#Causes}"): shown as a small flag. */
    val flag: Boolean = false,
  )

  /** A table's line: where its "|"s are, and how wide its cells are drawn. */
  data class Row(
    /** The "|"s, from the line's start. */
    val pipes: List<Int>,
    /** The cells between them: start and end, from the line's start. */
    val cells: List<IntArray>,
    val header: Boolean,
    /** Which table of the text (to work out its columns' widths). */
    val table: Int,
    /** Set by the editor: the width (px) each "|" is drawn, and where in it its line goes. */
    val widths: List<Int> = emptyList(),
    val lineAt: List<Int> = emptyList(),
    /** The whole table's width (px), for the lines between rows. */
    val tableWidth: Int = 0,
    val first: Boolean = false,
  ) {
    // Arrays don't compare by contents, so cells are compared as lists.
    override fun equals(other: Any?): Boolean =
      other is Row && pipes == other.pipes && header == other.header && table == other.table &&
        widths == other.widths && lineAt == other.lineAt && tableWidth == other.tableWidth && first == other.first &&
        cells.size == other.cells.size && cells.indices.all { cells[it].contentEquals(other.cells[it]) }

    override fun hashCode(): Int = pipes.hashCode() * 31 + widths.hashCode()
  }

  /** How one line of the text is shown. `start` is where it starts in the text. */
  data class Line(
    val start: Int,
    val length: Int,
    val kind: Kind,
    val level: Int = 0,
    val indent: Int = 0,
    val marker: String? = null,
    val done: Boolean = false,
    /** How many characters at the line's start are marks (its indent and list marker): hidden. */
    val prefix: Int = 0,
    val align: Int = ALIGN_LEFT,
    val box: Int = BOX_NONE,
    val boxTop: Boolean = false,
    val boxBottom: Boolean = false,
    /** For LABEL lines, and a textbook block's name on its TITLE line. */
    val label: String? = null,
    val runs: List<Run> = emptyList(),
    val row: Row? = null,
    /** A FENCE line inside a diagram: its source, drawn as almost nothing. */
    val tiny: Boolean = false,
    /** A line of a table that is drawn over the box: which table of the text (-1: not one). */
    val table: Int = -1,
    /** How tall such a line is (px): the table's first one is the room for all of it. */
    val gap: Int = 0,
  ) {
    /** The same look, wherever the line is in the text. */
    fun sameLook(other: Line): Boolean = this == other.copy(start = start)
  }

  /** A block open at a line: its alignment (null: it doesn't set one) or its box. */
  private class Frame(val align: Int?, val box: Int)

  /** Every line of the text, as the editor shows it. */
  fun plan(text: String): List<Line> {
    val starts = ArrayList<Int>()
    starts.add(0)
    for (k in text.indices) if (text[k] == '\n') starts.add(k + 1)
    val n = starts.size
    val lines = Array(n) { k -> text.substring(starts[k], if (k + 1 < n) starts[k + 1] - 1 else text.length) }
    val out = arrayOfNulls<Line>(n)
    val stack = ArrayList<Frame>()
    var tables = 0

    fun align() = stack.lastOrNull { it.align != null }?.align ?: ALIGN_LEFT
    fun box() = stack.lastOrNull { it.box != BOX_NONE }?.box ?: BOX_NONE
    fun fence(k: Int) = Line(starts[k], lines[k].length, Kind.FENCE, align = align(), box = box(), runs = hideAll(lines[k]))

    var i = 0
    while (i < n) {
      val line = lines[i]
      val t = line.trim()
      val start = starts[i]

      // :::image <id>: one of the note's pictures.
      if (IMAGE_LINE.matches(t)) {
        out[i] = Line(start, line.length, Kind.LABEL, align = align(), box = box(), label = "Picture")
        i++
        continue
      }

      val fence = FENCE_OPEN.find(t)
      if (fence != null) {
        val kind = fence.groupValues[1].lowercase()
        val rest = fence.groupValues[2]
        val titleAt = if (rest.isEmpty()) line.length else line.lastIndexOf(rest)
        val alignKind = ALIGNS[kind]
        if (alignKind != null) {
          stack.add(Frame(alignKind, BOX_NONE))
          // Words after ":::center" are the block's first line (its marks hidden with the words' own).
          out[i] = if (rest.isBlank()) fence(i) else bareLine(start, line, titleAt).copy(align = align(), box = box())
          i++
          continue
        }
        val env = ENV_KINDS[kind]
        val boxKind = BOX_KINDS[kind]
        if (env != null || boxKind != null) {
          val shownBox = boxKind ?: BOX_NOTE
          stack.add(Frame(null, shownBox))
          val runs = ArrayList<Run>()
          runs.add(Run(0, titleAt, hide = true))
          inline(line.substring(titleAt), titleAt, BOLD, runs)
          out[i] = Line(
            start,
            line.length,
            if (env == null && rest.isBlank()) Kind.FENCE else Kind.TITLE,
            align = align(),
            box = shownBox,
            boxTop = true,
            label = env,
            prefix = titleAt,
            runs = runs,
          )
          i++
          continue
        }
        if (kind == "diagram" || kind == "svg") {
          val end = fenceEnd(lines, i)
          out[i] = Line(start, line.length, Kind.LABEL, align = align(), box = box(), label = "Diagram")
          for (k in i + 1..minOf(end, n - 1)) out[k] = fence(k).copy(tiny = true)
          i = end + 1
          continue
        }
      }

      if (t == ":::" && stack.isNotEmpty()) {
        val frame = stack.removeAt(stack.size - 1)
        val closing = fence(i)
        out[i] = if (frame.box != BOX_NONE) closing.copy(box = frame.box, boxBottom = true) else closing
        i++
        continue
      }

      // ```svg … ```: a diagram.
      if (SVG_FENCE.containsMatchIn(t)) {
        var end = i + 1
        while (end < n && !lines[end].trim().startsWith("```")) end++
        out[i] = Line(start, line.length, Kind.LABEL, align = align(), box = box(), label = "Diagram")
        for (k in i + 1..minOf(end, n - 1)) out[k] = fence(k).copy(tiny = true)
        i = end + 1
        continue
      }

      // Displayed equations.
      val mathEnd = displayMathEnd(lines, i)
      if (mathEnd >= 0) {
        for (k in i..mathEnd) out[k] = mathLine(starts[k], lines[k], k == i, k == mathEnd, box())
        i = mathEnd + 1
        continue
      }

      // ```lang … ``` code; an unclosed fence runs to the end, as in Markdown.
      val code = CODE_FENCE.find(t)
      if (code != null) {
        var end = i + 1
        while (end < n && !lines[end].trim().startsWith("```")) end++
        val lang = code.groupValues[1]
        out[i] = Line(start, line.length, Kind.LABEL, align = align(), box = box(), label = if (lang.isEmpty()) "Code" else "Code · $lang")
        for (k in i + 1 until minOf(end, n)) out[k] = Line(starts[k], lines[k].length, Kind.CODE, box = box())
        if (end < n) out[end] = fence(end)
        i = end + 1
        continue
      }

      // A bare <svg>…</svg>.
      if (t.startsWith("<svg", ignoreCase = true) && (t.length == 4 || t[4] == ' ' || t[4] == '>')) {
        var end = i
        while (end < n && !lines[end].contains("</svg>", ignoreCase = true)) end++
        if (end < n) {
          out[i] = Line(start, line.length, Kind.LABEL, align = align(), box = box(), label = "Diagram")
          for (k in i + 1..end) out[k] = fence(k).copy(tiny = true)
          i = end + 1
          continue
        }
      }

      // Two or more "|" lines in a row make a table.
      if (t.startsWith("|")) {
        var end = i
        while (end + 1 < n && lines[end + 1].trim().startsWith("|")) end++
        if (end > i) {
          val divided = isTableDivider(lines[i])
          val header = !divided && isTableDivider(lines[i + 1])
          // Its first line is a row, or the |---| line of a table without a header.
          val top = if (divided) i + 1 else i
          for (k in i..end) {
            out[k] = if (isTableDivider(lines[k])) {
              Line(starts[k], lines[k].length, Kind.DIVIDER, box = box(), runs = hideAll(lines[k]))
            } else {
              tableRow(starts[k], lines[k], header && k == i, tables, k == top, box())
            }
          }
          tables++
          i = end + 1
          continue
        }
      }

      val bare = bareLine(start, line, 0)
      out[i] = bare.copy(align = align(), box = box())
      i++
    }
    @Suppress("UNCHECKED_CAST")
    return (out as Array<Line>).toList()
  }

  /** A table's cell: its words have no blocks ("- " is a dash), sit at a side, and are bold in the header. */
  fun planCell(text: String, align: Int, bold: Boolean): List<Line> {
    var start = 0
    return text.split('\n').map { line ->
      val runs = ArrayList<Run>()
      inline(line, 0, if (bold) BOLD else 0, runs)
      val plan = Line(start, line.length, Kind.TEXT, align = align, runs = runs)
      start += line.length + 1
      plan
    }
  }

  /** The lines with the tables' ones hidden, and room (px, `gaps`) in their place for the tables drawn over the box. */
  fun withTableGaps(lines: List<Line>, gaps: List<Int>, other: Int): List<Line> {
    fun ofTable(k: Int) = k in lines.indices && (lines[k].kind == Kind.ROW || lines[k].kind == Kind.DIVIDER)
    var table = -1
    return lines.mapIndexed { k, line ->
      if (!ofTable(k)) return@mapIndexed line
      var gap = 1
      if (!ofTable(k - 1)) {
        table++
        var last = k
        while (ofTable(last + 1)) last++
        // The other lines are 1 px each.
        gap = maxOf(1, (gaps.getOrNull(table) ?: other) - (last - k))
      }
      val hidden = if (line.length > 0) listOf(Run(0, line.length, hide = true)) else emptyList()
      line.copy(kind = Kind.DIVIDER, prefix = 0, row = null, runs = hidden, table = table, gap = gap)
    }
  }

  /** A line of the text that is no block's syntax: a heading, a list item, a rule or a paragraph. */
  private fun bareLine(start: Int, line: String, from: Int): Line {
    val written = line.substring(from)
    if (written.isBlank()) return Line(start, line.length, Kind.TEXT)
    var lead = 0
    var width = 0
    while (lead < written.length && (written[lead] == ' ' || written[lead] == '\t')) {
      width += if (written[lead] == '\t') 2 else 1
      lead++
    }
    val steps = minOf(INDENT_MAX, width / 2)
    val bare = written.substring(lead)
    val at = from + lead
    val runs = ArrayList<Run>()

    fun item(kind: Kind, marker: String?, prefix: Int, style: Int = 0, level: Int = 0, done: Boolean = false): Line {
      runs.add(0, Run(0, at + prefix, hide = true))
      inline(bare.substring(minOf(prefix, bare.length)), at + prefix, style, runs)
      return Line(start, line.length, kind, level = level, indent = steps, marker = marker, done = done, prefix = at + prefix, runs = runs)
    }

    for (level in 4 downTo 1) {
      val hashes = "#".repeat(level) + " "
      if (bare.startsWith(hashes)) return item(Kind.HEADING, null, hashes.length, BOLD, level = level)
    }
    if (RULE_LINE.matches(bare.trim())) {
      return Line(start, line.length, Kind.RULE, runs = listOf(Run(0, line.length, hide = true)))
    }
    val check = CHECK_LINE.find(bare)
    if (check != null) {
      val done = check.groupValues[1] != " "
      val prefix = minOf(bare.length, 6)
      return item(Kind.CHECK, if (done) "[x]" else "[ ]", prefix, if (done) FADED or STRIKE else 0, done = done)
    }
    if (bare.startsWith("- ") || bare.startsWith("• ")) return item(Kind.BULLET, "•", 2)
    val number = NUMBER_LINE.find(bare)
    if (number != null) return item(Kind.NUMBER, "${number.groupValues[1]}.", number.groupValues[1].length + 2)
    val letter = LETTER_LINE.find(bare)
    if (letter != null) return item(Kind.NUMBER, "${letter.groupValues[1]}.", 3)

    if (at > 0) runs.add(Run(0, at, hide = true))
    inline(bare, at, 0, runs)
    return Line(start, line.length, Kind.TEXT, indent = steps, prefix = at, runs = runs)
  }

  /** A line of a displayed equation: its "$$" (or "\[", "```math") hidden, the rest in italics. */
  private fun mathLine(start: Int, line: String, first: Boolean, last: Boolean, box: Int): Line {
    val runs = ArrayList<Run>()
    var from = 0
    var to = line.length
    val t = line.trimStart()
    val lead = line.length - t.length
    if (first) {
      val open = when {
        t.startsWith("$$") -> 2
        t.startsWith("\\[") -> 2
        MATH_FENCE.matches(t.trim()) -> t.length
        else -> 0
      }
      if (open > 0) {
        runs.add(Run(0, lead + open, hide = true))
        from = lead + open
      }
    }
    if (last && to > from) {
      val trimmed = line.trimEnd()
      val close = when {
        trimmed.endsWith("$$") && trimmed.length - 2 >= from -> 2
        trimmed.endsWith("\\]") && trimmed.length - 2 >= from -> 2
        trimmed.trim() == "```" -> trimmed.length - from
        else -> 0
      }
      if (close > 0) {
        to = trimmed.length - close
        runs.add(Run(to, line.length, hide = true))
      }
    }
    if (to > from) runs.add(Run(from, to, ITALIC or SERIF))
    val shown = to > from
    return Line(start, line.length, if (shown) Kind.MATH else Kind.FENCE, align = ALIGN_CENTER, box = box, runs = runs.sortedBy { it.start })
  }

  /** A row of a table: its "|"s and cells (header cells bold). */
  private fun tableRow(start: Int, line: String, header: Boolean, table: Int, first: Boolean, box: Int): Line {
    val pipes = ArrayList<Int>()
    var k = 0
    while (k < line.length) {
      // A "|" inside a link to a note ("[[Title|words]]") doesn't split cells.
      if (line.startsWith("[[", k)) {
        val close = line.indexOf("]]", k + 2)
        if (close > 0) {
          k = close + 2
          continue
        }
      }
      // "\|" is a "|" in a cell's words.
      if (line[k] == '|' && (k == 0 || line[k - 1] != '\\')) pipes.add(k)
      k++
    }
    val runs = ArrayList<Run>()
    val lead = line.length - line.trimStart().length
    if (lead > 0) runs.add(Run(0, lead, hide = true))
    val cells = ArrayList<IntArray>()
    for (p in pipes.indices) {
      val from = pipes[p] + 1
      val to = if (p + 1 < pipes.size) pipes[p + 1] else line.length
      if (p + 1 == pipes.size && to - from == 0) break
      cells.add(intArrayOf(from, to))
      inline(line.substring(from, to), from, if (header) BOLD else 0, runs)
    }
    runs.sortBy { it.start }
    return Line(start, line.length, Kind.ROW, box = box, runs = runs, row = Row(pipes, cells, header, table, first = first))
  }

  /** The styled runs of some words that start at `offset` in their line, their marks hidden. */
  private fun inline(s: String, offset: Int, style: Int, out: MutableList<Run>) {
    var at = 0
    while (at < s.length) {
      val empty = EMPTY_PAIR.find(s, at)
      val m = INLINE.find(s, at)
      // An empty pair of marks (the toolbar's "****", ready to type in): both hidden.
      if (empty != null && (m == null || empty.range.first < m.range.first)) {
        if (empty.range.first > at && style != 0) out.add(Run(offset + at, offset + empty.range.first, style))
        val o = offset + empty.range.first
        out.add(Run(o, o + 2, hide = true))
        out.add(Run(o + 2, o + 4, hide = true))
        at = empty.range.last + 1
        continue
      }
      if (m == null) break
      if (m.range.first > at && style != 0) out.add(Run(offset + at, offset + m.range.first, style))
      val o = offset + m.range.first
      val end = offset + m.range.last + 1
      val whole = m.value
      val g = m.groups
      when {
        g[1] != null -> {
          out.add(Run(o, o + 1, hide = true))
          out.add(Run(o + 1, end - 1, style or CODE))
          out.add(Run(end - 1, end, hide = true))
        }
        whole.startsWith("{#") -> out.add(Run(o, end, style, flag = true))
        g[2] != null -> {
          val inside = g[2]!!.value
          val bar = inside.indexOf('|')
          // [[Title|the words shown]]: only the words show.
          val wordsAt = if (bar >= 0) o + 2 + bar + 1 else o + 2
          out.add(Run(o, wordsAt, hide = true))
          if (end - 2 > wordsAt) out.add(Run(wordsAt, end - 2, style or LINK))
          out.add(Run(end - 2, end, hide = true))
        }
        else -> {
          val (mark, bit) = when {
            g[3] != null -> "**" to BOLD
            g[4] != null -> "__" to UNDERLINE
            g[5] != null -> "==" to HIGHLIGHT
            g[6] != null -> "~~" to STRIKE
            else -> "*" to ITALIC
          }
          out.add(Run(o, o + mark.length, hide = true))
          inline(whole.substring(mark.length, whole.length - mark.length), o + mark.length, style or bit, out)
          out.add(Run(end - mark.length, end, hide = true))
        }
      }
      at = m.range.last + 1
    }
    if (at < s.length && style != 0) out.add(Run(offset + at, offset + s.length, style))
  }

  private fun hideAll(line: String): List<Run> = if (line.isEmpty()) emptyList() else listOf(Run(0, line.length, hide = true))

  /** The line of the ":::" closing the block opened on line `start` (the last line if none does). */
  private fun fenceEnd(lines: Array<String>, start: Int): Int {
    var depth = 0
    for (k in start + 1 until lines.size) {
      val t = lines[k].trim()
      if (t == ":::") {
        if (depth == 0) return k
        depth--
      } else if (FENCE_OPEN.containsMatchIn(t) && !IMAGE_LINE.matches(t)) {
        depth++
      }
    }
    return lines.size - 1
  }

  private fun isTableDivider(line: String): Boolean {
    val t = line.trim()
    return t.contains('|') && t.contains('-') && t.all { it == '|' || it == ':' || it == '-' || it == ' ' || it == '\t' }
  }

  /** The last line of a displayed equation starting on line `i`, or -1 (an unclosed one isn't one). */
  private fun displayMathEnd(lines: Array<String>, i: Int): Int {
    val first = lines[i].trim()
    fun closedBy(open: String, close: String): Int {
      val rest = first.substring(open.length)
      if (rest.trimEnd().endsWith(close) && rest.trim().length > close.length) {
        val math = rest.trimEnd().dropLast(close.length)
        return if (math.contains(open) || math.contains(close)) -1 else i
      }
      for (j in i + 1 until lines.size) if (lines[j].trimEnd().endsWith(close)) return j
      return -1
    }
    if (first.startsWith("$$")) return closedBy("$$", "$$")
    if (first.startsWith("\\[")) return closedBy("\\[", "\\]")
    if (MATH_FENCE.matches(first)) {
      for (j in i + 1 until lines.size) if (lines[j].trim().startsWith("```")) return j
      return -1
    }
    val env = MATH_ENVIRONMENT.find(first)
    if (env != null) {
      val close = "\\end{${env.groupValues[1]}${env.groupValues[2]}}"
      for (j in i until lines.size) if (lines[j].contains(close)) return j
    }
    return -1
  }
}
