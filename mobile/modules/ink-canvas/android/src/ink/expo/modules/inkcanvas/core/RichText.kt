package expo.modules.inkcanvas.core

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.style.AlignmentSpan
import android.text.style.BackgroundColorSpan
import android.text.style.ForegroundColorSpan
import android.text.style.LeadingMarginSpan
import android.text.style.LineBackgroundSpan
import android.text.style.LineHeightSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StrikethroughSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.text.style.UnderlineSpan
import expo.modules.inkcanvas.model.Json
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * A text box written with the note's formatting (headings, lists, to-dos, indents, alignment,
 * boxes, dividing lines, bold and the rest), laid out to draw. The app reads the Markdown and sends
 * its lines (inkRichLines in mobile/src/lib/ink-rich-text.ts, as JSON); this only lays them out,
 * in page units, at the box's width. Draw it with the canvas scaled to the zoom.
 */
internal class RichText private constructor(
  private val layout: StaticLayout,
  /** How wide the box is: its longest line, or all of its width when lines are placed across it. */
  val width: Float,
  val height: Float,
  /** Its lines as plain words, as they wrap (for the draft's "l", and for readers without formatting). */
  val lines: List<String>,
) {
  fun draw(canvas: Canvas) = layout.draw(canvas)

  companion object {
    // As RICH_BOLD... in ink-rich-text.ts.
    private const val BOLD = 1
    private const val ITALIC = 2
    private const val UNDERLINE = 4
    private const val STRIKE = 8
    private const val HIGHLIGHT = 16
    private const val CODE = 32
    private const val LINK = 64
    private const val FADED = 128

    /** Headings 1 to 4, against the text's size: as the note editor's 28, 24, 21 and 19 to 18. */
    private val HEADING = floatArrayOf(28f / 18f, 24f / 18f, 21f / 18f, 19f / 18f)

    /** One step of indent, and the room for a list's marker at least, against the text's size. */
    private const val INDENT = 1.1f
    private const val MARKER = 1.15f

    /** Room inside a box, against the text's size, and the width of its bar at the left. */
    private const val BOX_PAD = 0.5f
    private const val BOX_BAR = 0.12f

    // The light look of the note editor (LIGHT_LOOK in components/notes/editor/look.ts): the page is paper.
    private val HIGHLIGHT_COLOR = Color.argb(89, 245, 176, 65)
    private val CODE_BACK = Color.parseColor("#EEF1F5")
    private val LINK_COLOR = Color.parseColor("#2F6BD8")
    private val BOX_FILL = mapOf(
      "good" to Color.parseColor("#E5F5EA"),
      "bad" to Color.parseColor("#FCE8E8"),
      "note" to Color.parseColor("#EEE9FC"),
    )
    private val BOX_EDGE = mapOf(
      "good" to Color.parseColor("#1F7A3E"),
      "bad" to Color.parseColor("#B42828"),
      "note" to Color.parseColor("#5B3FC4"),
    )

    private val BOLD_FACE = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)

    /**
     * The text laid out from its lines ([json]), at [size] and [color], wrapping at [wrap] page
     * units. Null if the lines can't be read or have nothing to show.
     */
    fun build(json: String, size: Float, color: Int, wrap: Float): RichText? {
      val list = try {
        Json.parse(json) as? List<*>
      } catch (_: Exception) {
        null
      } ?: return null
      val sb = SpannableStringBuilder()
      // Each paragraph's spans are set once the text is whole: a paragraph's spans must cover it to its line break.
      val paragraphs = ArrayList<Pair<IntArray, List<Any>>>()
      val paint = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
        typeface = Typeface.SANS_SERIF
        textSize = size
        this.color = color
      }
      var across = false
      var shows = false
      for ((n, any) in list.withIndex()) {
        val line = any as? Map<*, *> ?: continue
        if (n > 0) sb.append('\n')
        val start = sb.length
        val heading = (line["h"] as? Number)?.toInt()?.takeIf { it in 1..4 }
        val rule = line["rule"] == true
        val align = line["a"] as? String
        val indent = ((line["i"] as? Number)?.toInt() ?: 0).coerceIn(0, 6)
        val marker = line["m"] as? String
        val box = (line["b"] as? String)?.takeIf { it in BOX_FILL }
        val fontSize = size * (if (heading != null) HEADING[heading - 1] else 1f)

        if (rule) {
          // Something to lay out, drawn over by the line.
          sb.append('\u200B')
          shows = true
        }
        for (piece in (line["s"] as? List<*>).orEmpty()) {
          val parts = piece as? List<*> ?: continue
          val words = parts.getOrNull(0) as? String ?: continue
          if (words.isEmpty()) continue
          val style = (parts.getOrNull(1) as? Number)?.toInt() ?: 0
          val from = sb.length
          sb.append(words)
          styleWords(sb, from, sb.length, style, color)
          if (words.isNotBlank()) shows = true
        }
        if (marker != null) shows = true
        val end = sb.length
        if (heading != null && end > start) {
          sb.setSpan(RelativeSizeSpan(HEADING[heading - 1]), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          sb.setSpan(StyleSpan(Typeface.BOLD), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }

        val spans = ArrayList<Any>()
        spans.add(LineHeight(ceil(fontSize * TextItem.LINE_HEIGHT).toInt()))
        when (align) {
          "center" -> spans.add(AlignmentSpan.Standard(Layout.Alignment.ALIGN_CENTER))
          "right" -> spans.add(AlignmentSpan.Standard(Layout.Alignment.ALIGN_OPPOSITE))
        }
        if (box != null) {
          spans.add(BoxBack(BOX_FILL.getValue(box), BOX_EDGE.getValue(box), size * BOX_BAR))
          spans.add(LeadingMarginSpan.Standard((size * BOX_PAD).roundToInt()))
        }
        // Deep indents in a narrow box still leave room for the words.
        val indentPx = min(indent * size * INDENT, wrap * 0.4f)
        when {
          marker != null -> {
            val markColor = when (marker) {
              "✓" -> BOX_EDGE.getValue("good")
              "✗" -> BOX_EDGE.getValue("bad")
              else -> color
            }
            spans.add(Marker(marker, indentPx, max(size * MARKER, markerWidth(paint, marker) + size * 0.4f), markColor))
          }
          indent > 0 -> spans.add(LeadingMarginSpan.Standard(indentPx.roundToInt()))
        }
        if (rule) spans.add(Rule(withAlpha(color, 0.35f), max(1.5f, size * 0.05f)))
        if (align != null || rule || box != null) across = true
        paragraphs.add(intArrayOf(start, end) to spans)
      }
      if (!shows) return null
      for ((range, spans) in paragraphs) {
        // To the line break after it, or the end.
        val end = if (range[1] < sb.length) range[1] + 1 else range[1]
        for (span in spans) sb.setSpan(span, range[0], max(end, range[0]), Spanned.SPAN_INCLUSIVE_EXCLUSIVE)
      }
      val width = max(1, ceil(wrap).toInt())
      val layout = StaticLayout.Builder.obtain(sb, 0, sb.length, paint, width)
        .setAlignment(Layout.Alignment.ALIGN_NORMAL)
        .setIncludePad(false)
        .setLineSpacing(0f, 1f)
        .setBreakStrategy(Layout.BREAK_STRATEGY_SIMPLE)
        .setHyphenationFrequency(Layout.HYPHENATION_FREQUENCY_NONE)
        .build()
      var widest = 0f
      val shown = ArrayList<String>(layout.lineCount)
      for (i in 0 until layout.lineCount) {
        widest = max(widest, layout.getLineRight(i))
        shown.add(sb.substring(layout.getLineStart(i), layout.getLineEnd(i)).trimEnd('\n').replace("\u200B", ""))
      }
      return RichText(layout, if (across) width.toFloat() else max(1f, ceil(widest)), layout.height.toFloat(), shown)
    }

    private fun styleWords(sb: SpannableStringBuilder, from: Int, to: Int, style: Int, color: Int) {
      val flag = Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
      val face = (if (style and BOLD != 0) Typeface.BOLD else 0) or (if (style and ITALIC != 0) Typeface.ITALIC else 0)
      if (face != 0) sb.setSpan(StyleSpan(face), from, to, flag)
      if (style and (UNDERLINE or LINK) != 0) sb.setSpan(UnderlineSpan(), from, to, flag)
      if (style and STRIKE != 0) sb.setSpan(StrikethroughSpan(), from, to, flag)
      if (style and HIGHLIGHT != 0) sb.setSpan(BackgroundColorSpan(HIGHLIGHT_COLOR), from, to, flag)
      if (style and CODE != 0) {
        sb.setSpan(TypefaceSpan("monospace"), from, to, flag)
        sb.setSpan(BackgroundColorSpan(CODE_BACK), from, to, flag)
      }
      if (style and LINK != 0) sb.setSpan(ForegroundColorSpan(LINK_COLOR), from, to, flag)
      if (style and FADED != 0) sb.setSpan(ForegroundColorSpan(withAlpha(color, 0.55f)), from, to, flag)
    }

    private fun markerWidth(paint: TextPaint, marker: String): Float =
      if (isCheck(marker)) paint.textSize * 0.8f else paint.measureText(marker)

    private fun isCheck(marker: String) = marker == "[ ]" || marker == "[x]"

    private fun withAlpha(color: Int, alpha: Float) = (color and 0xFFFFFF) or ((alpha * 255).roundToInt() shl 24)
  }

  /** Every line of a paragraph this high, its words in the middle (as the typing box, whose lines are 4/3 of their size). */
  private class LineHeight(private val height: Int) : LineHeightSpan {
    override fun chooseHeight(text: CharSequence, start: Int, end: Int, spanstartv: Int, lineHeight: Int, fm: Paint.FontMetricsInt) {
      val glyphs = fm.descent - fm.ascent
      if (glyphs <= 0) return
      val extra = height - glyphs
      val above = extra / 2
      fm.ascent -= above
      fm.descent += extra - above
      fm.top = fm.ascent
      fm.bottom = fm.descent
    }
  }

  /**
   * A list item's marker ("•", "3.", "C.", "✓", or a box to tick) in front of its first line, the
   * item's lines all starting after it.
   */
  private class Marker(private val mark: String, private val indent: Float, private val room: Float, private val color: Int) :
    LeadingMarginSpan {
    private val box = RectF()
    private val tick = Path()

    override fun getLeadingMargin(first: Boolean) = (indent + room).roundToInt()

    override fun drawLeadingMargin(
      c: Canvas, p: Paint, x: Int, dir: Int, top: Int, baseline: Int, bottom: Int,
      text: CharSequence, start: Int, end: Int, first: Boolean, layout: Layout?,
    ) {
      if ((text as? Spanned)?.getSpanStart(this) != start) return
      val oldColor = p.color
      val oldStyle = p.style
      val oldWidth = p.strokeWidth
      val oldCap = p.strokeCap
      val oldJoin = p.strokeJoin
      val oldFace = p.typeface
      val size = p.textSize
      val left = x + dir * indent
      p.color = color
      if (isCheck(mark)) {
        // A rounded square sitting on the line, ticked or not.
        val side = size * 0.72f
        val boxLeft = if (dir > 0) left else left - side
        val boxBottom = baseline + size * 0.06f
        box.set(boxLeft, boxBottom - side, boxLeft + side, boxBottom)
        val r = side * 0.2f
        if (mark == "[x]") {
          p.style = Paint.Style.FILL
          c.drawRoundRect(box, r, r, p)
          p.color = Color.WHITE
          p.style = Paint.Style.STROKE
          p.strokeWidth = side * 0.14f
          p.strokeCap = Paint.Cap.ROUND
          p.strokeJoin = Paint.Join.ROUND
          tick.reset()
          tick.moveTo(box.left + side * 0.24f, box.top + side * 0.52f)
          tick.lineTo(box.left + side * 0.43f, box.top + side * 0.72f)
          tick.lineTo(box.left + side * 0.78f, box.top + side * 0.3f)
          c.drawPath(tick, p)
        } else {
          p.style = Paint.Style.STROKE
          p.strokeWidth = side * 0.1f
          c.drawRoundRect(box, r, r, p)
        }
      } else {
        p.style = Paint.Style.FILL
        p.typeface = BOLD_FACE
        val width = p.measureText(mark)
        c.drawText(mark, if (dir > 0) left else left - width, baseline.toFloat(), p)
      }
      p.color = oldColor
      p.style = oldStyle
      p.strokeWidth = oldWidth
      p.strokeCap = oldCap
      p.strokeJoin = oldJoin
      p.typeface = oldFace
    }
  }

  /** The tint behind a box's lines (good, bad or note), with a bar down its left. */
  private class BoxBack(private val fill: Int, private val edge: Int, private val bar: Float) : LineBackgroundSpan {
    override fun drawBackground(
      c: Canvas, p: Paint, left: Int, right: Int, top: Int, baseline: Int, bottom: Int,
      text: CharSequence, start: Int, end: Int, lineNumber: Int,
    ) {
      val oldColor = p.color
      val oldStyle = p.style
      p.style = Paint.Style.FILL
      p.color = fill
      c.drawRect(left.toFloat(), top.toFloat(), right.toFloat(), bottom.toFloat(), p)
      p.color = edge
      c.drawRect(left.toFloat(), top.toFloat(), left + bar, bottom.toFloat(), p)
      p.color = oldColor
      p.style = oldStyle
    }
  }

  /** A dividing line across the box, in the middle of its line. */
  private class Rule(private val color: Int, private val thickness: Float) : LineBackgroundSpan {
    override fun drawBackground(
      c: Canvas, p: Paint, left: Int, right: Int, top: Int, baseline: Int, bottom: Int,
      text: CharSequence, start: Int, end: Int, lineNumber: Int,
    ) {
      val oldColor = p.color
      val oldStyle = p.style
      p.style = Paint.Style.FILL
      p.color = color
      val mid = (top + bottom) / 2f
      c.drawRect(left.toFloat(), mid - thickness / 2, right.toFloat(), mid + thickness / 2, p)
      p.color = oldColor
      p.style = oldStyle
    }
  }
}
