package expo.modules.inkcanvas.editor

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.text.Layout
import android.text.Spanned
import android.text.style.AlignmentSpan
import android.text.style.BackgroundColorSpan
import android.text.style.ForegroundColorSpan
import android.text.style.LeadingMarginSpan
import android.text.style.LineBackgroundSpan
import android.text.style.LineHeightSpan
import android.text.style.RelativeSizeSpan
import android.text.style.ReplacementSpan
import android.text.style.StrikethroughSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.text.style.UnderlineSpan
import android.text.style.UpdateLayout
import kotlin.math.ceil
import kotlin.math.max

/**
 * What one of the editor's spans does, and where it goes in its line (from the line's start). Two
 * with the same Look draw the same: the editor keeps a line's spans while they are what it wants.
 */
internal data class Look(
  val type: Int,
  val start: Int,
  val end: Int,
  val a: Int = 0,
  val b: Int = 0,
  val c: Int = 0,
  val d: Int = 0,
  val text: String? = null,
) {
  companion object {
    const val HIDDEN = 1
    const val BOLD = 2
    const val ITALIC = 3
    const val UNDERLINE = 4
    const val STRIKE = 5
    const val FILL = 6
    const val COLOR = 7
    const val SIZE = 8
    const val FACE = 9
    const val ALIGN = 10
    const val LEAD = 11
    const val BACK = 12
    const val HEIGHT = 13
    const val LABEL = 14
    const val FLAG = 15
    const val PIPE = 16
  }
}

/** The editor's own spans: it takes them off and puts them back as the text changes. */
internal interface EditorSpan {
  val look: Look
}

/** Characters that are not shown: formatting marks. */
internal class HiddenSpan(override val look: Look) : ReplacementSpan(), EditorSpan {
  override fun getSize(paint: Paint, text: CharSequence?, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
    if (fm != null) paint.getFontMetricsInt(fm)
    return 0
  }

  override fun draw(canvas: Canvas, text: CharSequence?, start: Int, end: Int, x: Float, top: Int, y: Int, bottom: Int, paint: Paint) = Unit
}

internal class BoldSpan(override val look: Look) : StyleSpan(Typeface.BOLD), EditorSpan

internal class ItalicSpan(override val look: Look) : StyleSpan(Typeface.ITALIC), EditorSpan

internal class UnderSpan(override val look: Look) : UnderlineSpan(), EditorSpan

internal class StrikeSpan(override val look: Look) : StrikethroughSpan(), EditorSpan

internal class FillSpan(override val look: Look, color: Int) : BackgroundColorSpan(color), EditorSpan

internal class ColorSpan(override val look: Look, color: Int) : ForegroundColorSpan(color), EditorSpan

internal class SizeSpan(override val look: Look, ratio: Float) : RelativeSizeSpan(ratio), EditorSpan

internal class FaceSpan(override val look: Look, family: String) : TypefaceSpan(family), EditorSpan

internal class AlignSpan(override val look: Look, align: Layout.Alignment) : AlignmentSpan.Standard(align), EditorSpan

/** Each line of a paragraph is `height` px tall, its words in the middle. */
internal open class HeightSpan(override val look: Look, private val height: Int) : LineHeightSpan, EditorSpan {
  override fun chooseHeight(text: CharSequence, start: Int, end: Int, spanstartv: Int, lineHeight: Int, fm: Paint.FontMetricsInt) {
    val now = fm.descent - fm.ascent
    if (now <= 0) return
    val extra = height - now
    val up = extra / 2
    fm.ascent -= up
    fm.descent += extra - up
    fm.top = fm.ascent
    fm.bottom = fm.descent
  }
}

/** The room kept for a table drawn over the box. Its height changes with no word typed, so the text is laid out again for it. */
internal class GapSpan(look: Look, height: Int) : HeightSpan(look, height), UpdateLayout

/**
 * Room in front of a paragraph: a box's padding, the indent, and a list's marker, which is drawn
 * here: a bullet, a number or letter, or a checkbox (ticked or not).
 */
internal class LeadSpan(
  override val look: Look,
  private val margin: Int,
  private val markerAt: Float,
  private val marker: String?,
  /** 0: no checkbox; 1: an empty one; 2: ticked. */
  private val check: Int,
  private val color: Int,
  private val tick: Int,
) : LeadingMarginSpan, EditorSpan {
  override fun getLeadingMargin(first: Boolean) = margin

  override fun drawLeadingMargin(
    c: Canvas,
    p: Paint,
    x: Int,
    dir: Int,
    top: Int,
    baseline: Int,
    bottom: Int,
    text: CharSequence,
    start: Int,
    end: Int,
    first: Boolean,
    layout: Layout?,
  ) {
    if (!first || (marker == null && check == 0)) return
    // Only on the paragraph's own first line (not an empty line just after it).
    if (text is Spanned && text.getSpanStart(this) != start) return
    val oldColor = p.color
    val oldStyle = p.style
    val oldStroke = p.strokeWidth
    val oldCap = p.strokeCap
    val oldJoin = p.strokeJoin
    val oldTypeface = p.typeface
    val oldAntiAlias = p.isAntiAlias
    p.isAntiAlias = true
    val size = p.textSize
    val left = x + markerAt
    // The middle of the line's small letters.
    val middle = baseline - size * 0.34f
    when {
      check != 0 -> {
        val side = size * 0.8f
        val box = RectF(left, middle - side / 2f, left + side, middle + side / 2f)
        val corner = side * 0.22f
        p.color = color
        if (check == 2) {
          p.style = Paint.Style.FILL
          c.drawRoundRect(box, corner, corner, p)
          p.color = tick
          p.style = Paint.Style.STROKE
          p.strokeWidth = side * 0.13f
          p.strokeCap = Paint.Cap.ROUND
          p.strokeJoin = Paint.Join.ROUND
          val path = Path()
          path.moveTo(box.left + side * 0.24f, box.top + side * 0.52f)
          path.lineTo(box.left + side * 0.43f, box.top + side * 0.7f)
          path.lineTo(box.left + side * 0.77f, box.top + side * 0.31f)
          c.drawPath(path, p)
        } else {
          p.style = Paint.Style.STROKE
          p.strokeWidth = max(1f, side * 0.1f)
          box.inset(p.strokeWidth / 2f, p.strokeWidth / 2f)
          c.drawRoundRect(box, corner, corner, p)
        }
      }
      marker == "•" -> {
        p.color = color
        p.style = Paint.Style.FILL
        c.drawCircle(left + size * 0.3f, middle, size * 0.15f, p)
      }
      marker != null -> {
        p.color = color
        p.style = Paint.Style.FILL
        p.typeface = Typeface.create(oldTypeface, Typeface.BOLD)
        c.drawText(marker, left, baseline.toFloat(), p)
      }
    }
    p.color = oldColor
    p.style = oldStyle
    p.strokeWidth = oldStroke
    p.strokeCap = oldCap
    p.strokeJoin = oldJoin
    p.typeface = oldTypeface
    p.isAntiAlias = oldAntiAlias
  }
}

/**
 * What is drawn behind a line: a box's colour and the bar down its left, code's background, a
 * dividing line across, and a table's lines between rows.
 */
internal class BackSpan(
  override val look: Look,
  private val fill: Int,
  private val bar: Int,
  private val barWidth: Float,
  private val code: Int,
  private val rule: Int,
  private val ruleWidth: Float,
  /** Where code, a rule or a table starts (px from the left): inside a box, after its padding. */
  private val inset: Int,
  private val tableWidth: Int,
  private val tableColor: Int,
  private val tableTop: Boolean,
  /** The table's header row: a thicker line under it. */
  private val header: Boolean,
) : LineBackgroundSpan, EditorSpan {
  override fun drawBackground(
    c: Canvas,
    p: Paint,
    left: Int,
    right: Int,
    top: Int,
    baseline: Int,
    bottom: Int,
    text: CharSequence,
    start: Int,
    end: Int,
    lineNumber: Int,
  ) {
    val oldColor = p.color
    val oldStyle = p.style
    p.style = Paint.Style.FILL
    val l = left.toFloat()
    val r = right.toFloat()
    val t = top.toFloat()
    val b = bottom.toFloat()
    if (fill != 0) {
      p.color = fill
      c.drawRect(l, t, r, b, p)
    }
    if (bar != 0) {
      p.color = bar
      c.drawRect(l, t, l + barWidth, b, p)
    }
    if (code != 0) {
      p.color = code
      c.drawRect(l + inset, t, r, b, p)
    }
    if (rule != 0) {
      p.color = rule
      val mid = (t + b) / 2f
      c.drawRect(l + inset, mid - ruleWidth / 2f, r, mid + ruleWidth / 2f, p)
    }
    if (tableWidth > 0) {
      val spanned = text as? Spanned
      val firstLine = spanned == null || spanned.getSpanStart(this) == start
      val lastLine = spanned == null || end >= spanned.getSpanEnd(this)
      p.color = tableColor
      val x0 = l + inset
      val x1 = x0 + tableWidth
      if (tableTop && firstLine) c.drawRect(x0, t, x1, t + ruleWidth, p)
      if (lastLine) {
        val thick = if (header) ruleWidth * 2f else ruleWidth
        c.drawRect(x0, b - thick, x1, b, p)
      }
    }
    p.color = oldColor
    p.style = oldStyle
  }
}

/** A short label in place of a line's words ("Code · js", "Picture"), in a rounded chip. */
internal class LabelSpan(override val look: Look, private val label: String, private val fill: Int, private val ink: Int) :
  ReplacementSpan(), EditorSpan {
  private fun labelPaint(paint: Paint): Paint =
    Paint(paint).apply {
      textSize = paint.textSize * 0.78f
      typeface = Typeface.create(paint.typeface, Typeface.BOLD)
      isUnderlineText = false
      isStrikeThruText = false
      isAntiAlias = true
    }

  private fun padding(paint: Paint) = paint.textSize * 0.45f

  override fun getSize(paint: Paint, text: CharSequence?, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
    if (fm != null) paint.getFontMetricsInt(fm)
    return ceil(labelPaint(paint).measureText(label) + padding(paint) * 2f).toInt()
  }

  override fun draw(canvas: Canvas, text: CharSequence?, start: Int, end: Int, x: Float, top: Int, y: Int, bottom: Int, paint: Paint) {
    val p = labelPaint(paint)
    val pad = padding(paint)
    val m = p.fontMetrics
    val height = (m.descent - m.ascent) + pad * 0.6f
    val middle = (top + bottom) / 2f
    val box = RectF(x, middle - height / 2f, x + p.measureText(label) + pad * 2f, middle + height / 2f)
    p.color = fill
    p.style = Paint.Style.FILL
    canvas.drawRoundRect(box, height / 2f, height / 2f, p)
    p.color = ink
    canvas.drawText(label, x + pad, middle - (m.ascent + m.descent) / 2f, p)
  }
}

/** A place mark ("{#Causes}"): a small bookmark where it is. */
internal class FlagSpan(override val look: Look, private val color: Int) : ReplacementSpan(), EditorSpan {
  override fun getSize(paint: Paint, text: CharSequence?, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
    if (fm != null) paint.getFontMetricsInt(fm)
    return ceil(paint.textSize * 0.55f).toInt()
  }

  override fun draw(canvas: Canvas, text: CharSequence?, start: Int, end: Int, x: Float, top: Int, y: Int, bottom: Int, paint: Paint) {
    val p = Paint(paint).apply {
      color = this@FlagSpan.color
      style = Paint.Style.FILL
      isAntiAlias = true
    }
    val size = paint.textSize
    val w = size * 0.3f
    val h = size * 0.55f
    val left = x + (size * 0.55f - w) / 2f
    val t = y - h * 1.05f
    val path = Path()
    path.moveTo(left, t)
    path.lineTo(left + w, t)
    path.lineTo(left + w, t + h)
    path.lineTo(left + w / 2f, t + h * 0.72f)
    path.lineTo(left, t + h)
    path.close()
    canvas.drawPath(path, p)
  }
}

/** A table's "|": room between two cells, and the line between them. */
internal class PipeSpan(override val look: Look, private val width: Int, private val lineAt: Int, private val color: Int, private val stroke: Float) :
  ReplacementSpan(), EditorSpan {
  override fun getSize(paint: Paint, text: CharSequence?, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
    if (fm != null) paint.getFontMetricsInt(fm)
    return width
  }

  override fun draw(canvas: Canvas, text: CharSequence?, start: Int, end: Int, x: Float, top: Int, y: Int, bottom: Int, paint: Paint) {
    val p = Paint(paint).apply {
      color = this@PipeSpan.color
      style = Paint.Style.FILL
    }
    val at = x + lineAt
    canvas.drawRect(at - stroke / 2f, top.toFloat(), at + stroke / 2f, bottom.toFloat(), p)
  }
}
