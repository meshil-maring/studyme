package expo.modules.inkcanvas.editor

import android.graphics.Color
import android.text.Editable
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import expo.modules.inkcanvas.editor.MarkdownPlan.Kind
import expo.modules.inkcanvas.editor.MarkdownPlan.Line
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/** The editor's colours (ARGB). */
internal data class EditorTheme(
  val text: Int = Color.parseColor("#1F2933"),
  val accent: Int = Color.parseColor("#C47F0A"),
  val secondary: Int = Color.parseColor("#5C6773"),
  val faint: Int = Color.parseColor("#A7AFB9"),
  val link: Int = Color.parseColor("#2F6BD8"),
  val highlight: Int = Color.argb(89, 245, 176, 65),
  val code: Int = Color.parseColor("#EEF1F5"),
  val line: Int = Color.parseColor("#D5D9DF"),
  val chipFill: Int = Color.parseColor("#ECEEF1"),
  val chipInk: Int = Color.parseColor("#5C6773"),
  val tick: Int = Color.WHITE,
  val goodFill: Int = Color.parseColor("#E5F5EA"),
  val goodBar: Int = Color.parseColor("#1F7A3E"),
  val badFill: Int = Color.parseColor("#FCE8E8"),
  val badBar: Int = Color.parseColor("#B42828"),
  val noteFill: Int = Color.parseColor("#EEE9FC"),
  val noteBar: Int = Color.parseColor("#5B3FC4"),
)

/**
 * Puts the editor's spans on its text, line by line: a line whose spans are already what it wants
 * keeps them, so a key press only changes the line it was typed in (and lines whose look it changed).
 */
internal class MarkdownStyler(private val density: Float) {
  var theme = EditorTheme()

  /** The text's size (px). */
  var textSize = 18f * density

  /**
   * Each line's height as a part of its size (a text box on a handwritten page: 4/3). Null: the
   * note page's line heights, a little more open.
   */
  var lineRatio: Float? = null

  /** The text is a table's cell: the side its words are at (null: it isn't one), and whether they are bold. */
  var cellAlign: Int? = null
  var cellBold = false

  /** The room (px) to keep for each of the text's tables, which are drawn over the box. Null: they are drawn here. */
  var gaps: List<Int>? = null

  private fun plan(text: String): List<Line> {
    cellAlign?.let { return MarkdownPlan.planCell(text, it, cellBold) }
    val lines = MarkdownPlan.plan(text)
    return gaps?.let { MarkdownPlan.withTableGaps(lines, it, (GAP * density).toInt()) } ?: lines
  }

  /** How far from the box's left a table on `line` is: in a coloured box, inside its bar. */
  fun gapLeft(line: Line): Int = if (line.box != MarkdownPlan.BOX_NONE) boxPad else 0

  /** How each line was shown last time. */
  var lines: List<Line> = emptyList()
    private set
  private var starts = IntArray(0)

  // Roles of colours, so a Look doesn't change with the theme.
  private val roleHighlight = 1
  private val roleCode = 2
  private val roleLink = 3
  private val roleFaded = 4
  private val roleGood = 5
  private val roleBad = 6
  private val roleNote = 7

  /** Styles the text; `all` puts every line's spans on again (the look or the size changed). */
  fun restyle(text: Editable, paint: TextPaint, all: Boolean) {
    if (text.length > MAX_STYLED) {
      for (span in text.getSpans(0, text.length, EditorSpan::class.java)) text.removeSpan(span)
      lines = emptyList()
      starts = IntArray(0)
      return
    }
    val planned = withTables(plan(text.toString()), text, paint)
    val lineStarts = IntArray(planned.size) { planned[it].start }

    // The spans there now, by the line they start in.
    val buckets = arrayOfNulls<ArrayList<EditorSpan>>(planned.size)
    for (span in text.getSpans(0, text.length, EditorSpan::class.java)) {
      val at = text.getSpanStart(span)
      if (at < 0) continue
      val k = lineIndex(lineStarts, at)
      (buckets[k] ?: ArrayList<EditorSpan>().also { buckets[k] = it }).add(span)
    }

    for (k in planned.indices) {
      val line = planned[k]
      val want = wants(line, k == planned.size - 1)
      val have = buckets[k]
      if (!all && keeps(text, line.start, have, want)) continue
      have?.forEach { text.removeSpan(it) }
      for (look in want) {
        val from = line.start + look.start
        val to = line.start + look.end
        if (from >= to || to > text.length) continue
        text.setSpan(make(look), from, to, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
    }
    lines = planned
    starts = lineStarts
  }

  /** Whether a line's spans are already the ones it wants. */
  private fun keeps(text: Editable, start: Int, have: List<EditorSpan>?, want: List<Look>): Boolean {
    if ((have?.size ?: 0) != want.size) return false
    if (want.isEmpty()) return true
    val left = HashMap<Look, Int>(want.size * 2)
    for (look in want) left[look] = (left[look] ?: 0) + 1
    for (span in have!!) {
      val now = span.look.copy(start = text.getSpanStart(span) - start, end = text.getSpanEnd(span) - start)
      val count = left[now] ?: return false
      if (count == 1) left.remove(now) else left[now] = count - 1
    }
    return left.isEmpty()
  }

  // --- What each line wants ------------------------------------------------------------------

  private val lineText get() = lineHeight(1f, 28f / 18f)

  /** A line's height for words `size` times the text's size (`note`: its height on the note page). */
  private fun lineHeight(size: Float, note: Float): Int {
    val ratio = lineRatio
    return ceil(if (ratio != null) textSize * size * ratio else textSize * note).toInt()
  }

  private fun heightOf(line: Line): Int = when (line.kind) {
    Kind.HEADING -> when (line.level) {
      1 -> lineHeight(HEADING_SIZES[1], 36f / 18f)
      2 -> lineHeight(HEADING_SIZES[2], 32f / 18f)
      3 -> lineHeight(HEADING_SIZES[3], 29f / 18f)
      else -> lineHeight(HEADING_SIZES[4], 27f / 18f)
    }
    Kind.CODE -> lineHeight(CODE_SIZE, 24f / 18f)
    Kind.FENCE -> if (line.tiny) 1 else max(1, (lineText * if (line.boxTop || line.boxBottom) 0.45f else 0.3f).toInt())
    Kind.DIVIDER -> if (line.gap > 0) line.gap else max(1, (lineText * 0.3f).toInt())
    Kind.RULE -> max(1, (lineText * 0.8f).toInt())
    else -> lineText
  }

  private val boxPad get() = (textSize * 0.6f).toInt()
  private val indentStep get() = textSize * 1.1f
  private val ruleWidth get() = max(1f, density * 1.2f)

  /** Where a list's marker starts (px from the left), and how much room it has. */
  private fun markerAt(line: Line): Float = (if (line.box != MarkdownPlan.BOX_NONE) boxPad else 0) + line.indent * indentStep

  private fun markerWidth(line: Line, paint: TextPaint? = null): Float = when (line.kind) {
    Kind.CHECK -> textSize * 1.35f
    Kind.NUMBER -> max(textSize * 1.3f, (paint?.measureText(line.marker ?: "") ?: textSize) + textSize * 0.45f)
    Kind.BULLET -> textSize * 1.25f
    else -> 0f
  }

  /** Where a checklist item's box is (px from the left of the text), to tick it with a tap. */
  fun checkArea(line: Line): Pair<Float, Float> {
    val at = markerAt(line)
    return (at - textSize * 0.3f) to (at + markerWidth(line))
  }

  private var measure: TextPaint? = null

  private fun wants(line: Line, last: Boolean): List<Look> {
    val out = ArrayList<Look>(8)
    val len = line.length
    // Paragraph spans take in the line's "\n" (the text's last line has none).
    val end = if (last) len else len + 1
    val box = line.box
    if (end > 0) {
      out.add(Look(Look.HEIGHT, 0, end, heightOf(line), if (line.gap > 0) 1 else 0))
      if (line.align != MarkdownPlan.ALIGN_LEFT) out.add(Look(Look.ALIGN, 0, end, line.align))
      val inBox = box != MarkdownPlan.BOX_NONE
      val markerAt = markerAt(line)
      val margin = (markerAt + markerWidth(line, measure)).toInt()
      if (margin > 0) {
        val check = if (line.kind == Kind.CHECK) (if (line.done) 2 else 1) else 0
        val marker = if (line.kind == Kind.BULLET || line.kind == Kind.NUMBER) line.marker else null
        out.add(Look(Look.LEAD, 0, end, margin, markerAt.toInt(), check, text = marker))
      }
      val code = line.kind == Kind.CODE
      val rule = line.kind == Kind.RULE
      val row = line.row
      if (inBox || code || rule || row != null) {
        val flags = (if (code) 1 else 0) or (if (rule) 2 else 0) or (if (row?.first == true) 4 else 0) or (if (row?.header == true) 8 else 0)
        out.add(Look(Look.BACK, 0, end, box, flags, if (inBox) boxPad else 0, row?.tableWidth ?: 0))
      }
    }
    when (line.kind) {
      Kind.HEADING -> if (len > 0) out.add(Look(Look.SIZE, 0, len, line.level))
      Kind.CODE -> if (len > 0) {
        out.add(Look(Look.FACE, 0, len, text = "monospace"))
        out.add(Look(Look.SIZE, 0, len, 10))
      }
      Kind.LABEL -> {
        if (len > 0) out.add(Look(Look.LABEL, 0, len, text = line.label ?: ""))
        return out
      }
      Kind.TITLE -> if (len > line.prefix) {
        out.add(Look(Look.COLOR, line.prefix, len, boxRole(box)))
      }
      else -> Unit
    }
    for ((k, run) in line.runs.withIndex()) {
      if (run.start >= run.end) continue
      when {
        // A textbook block's name, in place of ":::definition ".
        k == 0 && run.hide && line.kind == Kind.TITLE && line.label != null ->
          out.add(Look(Look.LABEL, run.start, run.end, text = line.label))
        run.hide -> out.add(Look(Look.HIDDEN, run.start, run.end))
        run.flag -> out.add(Look(Look.FLAG, run.start, run.end))
        else -> styles(run.style, run.start, run.end, out)
      }
    }
    val row = line.row
    if (row != null) {
      for ((k, pipe) in row.pipes.withIndex()) {
        if (k < row.widths.size) out.add(Look(Look.PIPE, pipe, pipe + 1, row.widths[k], row.lineAt[k]))
      }
    }
    return out
  }

  private fun styles(style: Int, start: Int, end: Int, out: MutableList<Look>) {
    if (style and MarkdownPlan.BOLD != 0) out.add(Look(Look.BOLD, start, end))
    if (style and MarkdownPlan.ITALIC != 0) out.add(Look(Look.ITALIC, start, end))
    if (style and (MarkdownPlan.UNDERLINE or MarkdownPlan.LINK) != 0) out.add(Look(Look.UNDERLINE, start, end))
    if (style and MarkdownPlan.STRIKE != 0) out.add(Look(Look.STRIKE, start, end))
    if (style and MarkdownPlan.HIGHLIGHT != 0) out.add(Look(Look.FILL, start, end, roleHighlight))
    if (style and MarkdownPlan.CODE != 0) {
      out.add(Look(Look.FACE, start, end, text = "monospace"))
      out.add(Look(Look.FILL, start, end, roleCode))
    }
    if (style and MarkdownPlan.SERIF != 0) out.add(Look(Look.FACE, start, end, text = "serif"))
    if (style and MarkdownPlan.LINK != 0) out.add(Look(Look.COLOR, start, end, roleLink))
    else if (style and MarkdownPlan.FADED != 0) out.add(Look(Look.COLOR, start, end, roleFaded))
  }

  private fun boxRole(box: Int) = when (box) {
    MarkdownPlan.BOX_GOOD -> roleGood
    MarkdownPlan.BOX_BAD -> roleBad
    else -> roleNote
  }

  private fun color(role: Int): Int = when (role) {
    roleHighlight -> theme.highlight
    roleCode -> theme.code
    roleLink -> theme.link
    roleFaded -> theme.secondary
    roleGood -> theme.goodBar
    roleBad -> theme.badBar
    else -> theme.noteBar
  }

  private fun make(look: Look): Any = when (look.type) {
    Look.HIDDEN -> HiddenSpan(look)
    Look.BOLD -> BoldSpan(look)
    Look.ITALIC -> ItalicSpan(look)
    Look.UNDERLINE -> UnderSpan(look)
    Look.STRIKE -> StrikeSpan(look)
    Look.FILL -> FillSpan(look, color(look.a))
    Look.COLOR -> ColorSpan(look, color(look.a))
    Look.SIZE -> SizeSpan(look, if (look.a == 10) CODE_SIZE else HEADING_SIZES[look.a.coerceIn(1, 4)])
    Look.FACE -> FaceSpan(look, look.text ?: "monospace")
    Look.ALIGN -> AlignSpan(look, if (look.a == MarkdownPlan.ALIGN_CENTER) Layout.Alignment.ALIGN_CENTER else Layout.Alignment.ALIGN_OPPOSITE)
    Look.LEAD -> LeadSpan(look, look.a, look.b.toFloat(), look.text, look.c, theme.accent, theme.tick)
    Look.BACK -> {
      val box = look.a
      val fill = when (box) {
        MarkdownPlan.BOX_GOOD -> theme.goodFill
        MarkdownPlan.BOX_BAD -> theme.badFill
        MarkdownPlan.BOX_NOTE -> theme.noteFill
        else -> 0
      }
      val bar = if (box == MarkdownPlan.BOX_NONE) 0 else color(boxRole(box))
      BackSpan(
        look,
        fill = fill,
        bar = bar,
        barWidth = density * 3f,
        code = if (look.b and 1 != 0) theme.code else 0,
        rule = if (look.b and 2 != 0) theme.line else 0,
        ruleWidth = ruleWidth,
        inset = look.c,
        tableWidth = look.d,
        tableColor = theme.line,
        tableTop = look.b and 4 != 0,
        header = look.b and 8 != 0,
      )
    }
    Look.HEIGHT -> if (look.b == 1) GapSpan(look, look.a) else HeightSpan(look, look.a)
    Look.LABEL -> LabelSpan(look, look.text ?: "", theme.chipFill, theme.chipInk)
    Look.FLAG -> FlagSpan(look, theme.accent)
    else -> PipeSpan(look, look.a, look.b, theme.line, ruleWidth)
  }

  // --- Tables ------------------------------------------------------------------------------

  /** The rows of each table, with the width of each "|" so the cells line up in columns. */
  private fun withTables(planned: List<Line>, text: CharSequence, paint: TextPaint): List<Line> {
    measure = paint
    if (planned.none { it.row != null }) return planned
    val out = planned.toMutableList()
    val pad = (textSize * 0.5f).toInt()
    val byTable = planned.withIndex().filter { it.value.row != null }.groupBy { it.value.row!!.table }
    for ((_, rows) in byTable) {
      val widths = rows.map { (_, line) -> line.row!!.cells.map { cell -> cellWidth(text, line, cell, paint) } }
      val columns = widths.maxOf { it.size }
      val column = IntArray(columns) { c -> widths.maxOf { it.getOrNull(c) ?: 0 } }
      val tableWidth = column.sum() + 2 * pad * columns
      for ((r, indexed) in rows.withIndex()) {
        val (k, line) = indexed
        val row = line.row!!
        val pipeWidths = ArrayList<Int>()
        val lineAt = ArrayList<Int>()
        for (p in row.pipes.indices) {
          if (p == 0) {
            // In front of the first cell: the table's left edge.
            pipeWidths.add(pad)
            lineAt.add(0)
            continue
          }
          val c = p - 1
          val fill = max(0, column.getOrElse(c) { 0 } - (widths[r].getOrNull(c) ?: 0))
          val last = p == row.pipes.size - 1
          pipeWidths.add(fill + if (last) pad + 1 else 2 * pad)
          lineAt.add(fill + pad)
        }
        out[k] = line.copy(row = row.copy(widths = pipeWidths, lineAt = lineAt, tableWidth = tableWidth))
      }
    }
    return out
  }

  /** How wide a cell's words are drawn, marks hidden and styles on. */
  private fun cellWidth(text: CharSequence, line: Line, cell: IntArray, paint: TextPaint): Int {
    val from = line.start + cell[0]
    val to = min(text.length, line.start + cell[1])
    if (to <= from) return 0
    val words = SpannableStringBuilder(text.subSequence(from, to).toString())
    for (run in line.runs) {
      if (run.start < cell[0] || run.end > cell[1] || run.start >= run.end) continue
      val looks = ArrayList<Look>()
      when {
        run.hide -> looks.add(Look(Look.HIDDEN, run.start, run.end))
        run.flag -> looks.add(Look(Look.FLAG, run.start, run.end))
        else -> styles(run.style, run.start, run.end, looks)
      }
      for (look in looks) words.setSpan(make(look), look.start - cell[0], look.end - cell[0], Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    return ceil(Layout.getDesiredWidth(words, paint)).toInt()
  }

  // --- The cursor ----------------------------------------------------------------------------

  /** The line `offset` is on (a line takes in the place after its last character). */
  fun lineAt(offset: Int): Line? {
    if (lines.isEmpty()) return null
    return lines[lineIndex(starts, offset)]
  }

  fun indexOf(line: Line): Int = lineIndex(starts, line.start)

  fun lineNumber(k: Int): Line? = lines.getOrNull(k)

  /** How many characters at the line's start are hidden: its indent and marker, or a mark. */
  fun leadOf(line: Line): Int {
    if (line.prefix > 0) return line.prefix
    val first = line.runs.firstOrNull()
    return if (first != null && first.start == 0 && (first.hide || first.flag)) first.end else 0
  }

  /** A line the cursor doesn't go on: block syntax, a dividing line, a label. */
  fun hiddenLine(line: Line) =
    line.kind == Kind.FENCE || line.kind == Kind.RULE || line.kind == Kind.LABEL || line.kind == Kind.DIVIDER

  /**
   * Where the cursor goes instead of `pos`, if `pos` is inside something hidden. `from` is where
   * it was: one step back (an arrow key, a swipe on the keyboard) goes on back past what is hidden,
   * one step on goes on forwards; a jump (a tap) goes to the nearer side.
   */
  fun snap(pos: Int, from: Int): Int {
    if (lines.isEmpty()) return pos
    val k = lineIndex(starts, pos)
    val line = lines[k]
    val back = from - pos == 1
    val on = pos - from == 1
    if (hiddenLine(line)) return visibleNear(k, back) ?: pos
    val lead = leadOf(line)
    if (pos < line.start + lead) {
      if (back && k > 0) visibleNear(k, true)?.let { return it }
      return line.start + lead
    }
    for (run in line.runs) {
      if (!run.hide && !run.flag) continue
      val a = line.start + run.start
      val b = line.start + run.end
      if (pos in (a + 1) until b) {
        return when {
          back -> a
          on -> b
          pos - a < b - pos -> a
          else -> b
        }
      }
    }
    return pos
  }

  /** The nearest place the cursor can be, on a line before (`back`) or after line `k`. */
  private fun visibleNear(k: Int, back: Boolean): Int? {
    fun before(): Int? {
      for (j in k - 1 downTo 0) if (!hiddenLine(lines[j])) return lines[j].start + lines[j].length
      return null
    }
    fun after(): Int? {
      for (j in k + 1 until lines.size) if (!hiddenLine(lines[j])) return lines[j].start + leadOf(lines[j])
      return null
    }
    return if (back) before() ?: after() else after() ?: before()
  }

  /**
   * Where the visible character before `pos` is, past hidden marks: a backspace deletes that one.
   * -1 if there is none on the line.
   */
  fun visibleBefore(pos: Int): Int {
    val line = lineAt(pos) ?: return pos - 1
    var at = pos
    var moved = true
    while (moved && at > line.start) {
      moved = false
      for (run in line.runs) {
        if (!run.hide) continue
        if (line.start + run.end == at && line.start + run.start < at) {
          at = line.start + run.start
          moved = true
        }
      }
    }
    return if (at <= line.start) (if (at == pos) pos - 1 else -1) else at - 1
  }

  companion object {
    /** Past this many characters the text is shown as written, so typing stays quick. */
    const val MAX_STYLED = 60000

    /** Room (dp) for a table that hasn't said how tall it is. */
    const val GAP = 120

    /** Headings' sizes, as the note page's (h1 28, h2 24, h3 21, h4 19 for text of 18). */
    val HEADING_SIZES = floatArrayOf(1f, 28f / 18f, 24f / 18f, 21f / 18f, 19f / 18f)
    const val CODE_SIZE = 16f / 18f

    private fun lineIndex(starts: IntArray, offset: Int): Int {
      var lo = 0
      var hi = starts.size - 1
      while (lo < hi) {
        val mid = (lo + hi + 1) ushr 1
        if (starts[mid] <= offset) lo = mid else hi = mid - 1
      }
      return lo
    }
  }
}
