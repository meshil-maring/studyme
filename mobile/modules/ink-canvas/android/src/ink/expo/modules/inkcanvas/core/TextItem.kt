package expo.modules.inkcanvas.core

import android.graphics.Color
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Typed text on the page, as InkText in mobile/src/lib/ink.ts: a box whose top-left corner is at
 * ([x], [y]), page units. Its [lines] are kept as the phone showed them while it was typed
 * (worked out by the typing box in React Native), so it wraps the same way wherever it is drawn;
 * [text] is what was typed, for changing it. Texts are drawn over the lines, in id order.
 *
 * A text written with the note's formatting has [richSource]: its lines with their headings,
 * lists and styles, as the app worked them out from [text] (JSON). It is laid out here ([rich]),
 * so its [w] and [lines] come from that layout.
 */
internal class TextItem(
  val id: Long,
  val x: Float,
  val y: Float,
  /** How wide its longest line is. */
  val w: Float,
  /** Font size, page units. */
  val size: Float,
  val color: Int,
  val text: String,
  val lines: List<String>,
  val richSource: String? = null,
  val rich: RichText? = null,
) {
  val lineHeight: Float
    get() = size * LINE_HEIGHT

  val height: Float
    get() = rich?.height ?: (max(1, lines.size) * lineHeight)

  val right: Float
    get() = x + w

  val bottom: Float
    get() = y + height

  fun overlaps(minX: Float, minY: Float, maxX: Float, maxY: Float) =
    right >= minX && x <= maxX && bottom >= minY && y <= maxY

  /** Whether (px, py) is on the box, or within [reach] of it. */
  fun hit(px: Float, py: Float, reach: Float) =
    px >= x - reach && px <= right + reach && py >= y - reach && py <= bottom + reach

  /** The same text somewhere else. A formatted one keeps its layout (it wraps as it did, as a plain one does). */
  fun moved(dx: Float, dy: Float, newId: Long = id) = TextItem(newId, x + dx, y + dy, w, size, color, text, lines, richSource, rich)

  /**
   * The text in a selection made [sx] and [sy] times as big from ([ox], [oy]), page units: it goes
   * where its corner goes, and its letters grow by the two together (they keep their shape). A
   * formatted one is laid out again at its new size, wrapping as it did.
   */
  fun scaled(ox: Float, oy: Float, sx: Float, sy: Float): TextItem {
    val newSize = (size * sqrt(abs(sx * sy))).coerceIn(8f, 200f)
    val k = newSize / size
    val nx = ox + (x - ox) * sx
    val ny = oy + (y - oy) * sy
    val source = richSource
    if (source != null) {
      val laid = RichText.build(source, newSize, color, min(wrapWidth(nx), w * k + 1f))
      if (laid != null) return TextItem(id, nx, ny, laid.width, newSize, color, text, laid.lines, source, laid)
    }
    return TextItem(id, nx, ny, w * k, newSize, color, text, lines, source, rich)
  }

  /**
   * The same text in [newColor] (made solid, as texts are). A formatted one is laid out again in
   * it (its colour is in its layout), wrapping as it did.
   */
  fun recolored(newColor: Int): TextItem {
    val c = newColor or (0xFF shl 24)
    if (c == color) return this
    val source = richSource
    if (source != null) {
      val laid = RichText.build(source, size, c, min(wrapWidth(x), w + 1f))
      if (laid != null) return TextItem(id, x, y, laid.width, size, c, text, laid.lines, source, laid)
    }
    return TextItem(id, x, y, w, size, c, text, lines, source, rich)
  }

  /** Whether [other] says and shows the same, in the same place. */
  fun sameAs(other: TextItem) =
    x == other.x && y == other.y && w == other.w && size == other.size && color == other.color &&
      text == other.text && lines == other.lines && richSource == other.richSource

  /** As the app keeps it: {x, y, w, s, c: "#rrggbb", t, l}, and r for a formatted one. */
  fun toMap(): Map<String, Any> {
    val map = hashMapOf<String, Any>(
      "id" to id.toDouble(),
      "x" to x.toDouble(),
      "y" to y.toDouble(),
      "w" to w.toDouble(),
      "s" to size.toDouble(),
      "c" to hex(color),
      "t" to text,
      "l" to lines,
    )
    richSource?.let { map["r"] = it }
    return map
  }

  companion object {
    /** As TEXT_LINE_HEIGHT and TEXT_BASELINE in mobile/src/lib/ink.ts. */
    const val LINE_HEIGHT = 4f / 3f
    const val BASELINE = 1f

    /** As TEXT_SIZES[1]. */
    const val DEFAULT_SIZE = 42f

    /** As MAX_TEXT_LENGTH and MAX_TEXTS. */
    const val MAX_LENGTH = 5000
    const val MAX_TEXTS = 200

    /** As PAGE_WIDTH, TEXT_PAD and TEXT_MIN_WIDTH: how wide a text starting at x may be (textWrapWidth). */
    private const val PAGE_WIDTH = 1000f
    private const val TEXT_PAD = 24f
    private const val TEXT_MIN_WIDTH = 160f
    /** Narrower than this, a width the box sent is not one to wrap at. */
    private const val MIN_WRAP = 20f

    fun wrapWidth(x: Float) = max(TEXT_MIN_WIDTH, PAGE_WIDTH - TEXT_PAD - x)

    fun hex(color: Int) = String.format("#%06x", color and 0xFFFFFF)

    /** From the app's {x, y, w, s, c, t, l} (and r); null if it says nothing (an emptied box goes). */
    fun from(id: Long, map: Map<String, Any?>): TextItem? {
      val text = (map["t"] as? String)?.take(MAX_LENGTH) ?: return null
      if (text.isBlank()) return null
      val size = (map["s"] as? Number)?.toFloat()?.takeIf { it in 8f..200f } ?: DEFAULT_SIZE
      val parsed = try {
        Color.parseColor(map["c"] as? String ?: "#1f2933")
      } catch (_: IllegalArgumentException) {
        Color.parseColor("#1f2933")
      }
      val color = parsed or (0xFF shl 24)
      val x = (map["x"] as? Number)?.toFloat() ?: 0f
      val y = (map["y"] as? Number)?.toFloat() ?: 0f
      // Formatted: laid out here. If its lines can't be read, it shows as typed, marks and all.
      val source = map["r"] as? String
      // It wraps where the box it was typed in did (w, which the box sends; kept as the text's
      // width, a tiny bit more lays it out the same again), never past the page's edge.
      val asked = (map["w"] as? Number)?.toFloat()?.takeIf { it >= MIN_WRAP }
      val wrap = if (asked != null) min(wrapWidth(x), asked + 1f) else wrapWidth(x)
      val rich = source?.let { RichText.build(it, size, color, wrap) }
      if (source != null && rich != null) {
        return TextItem(id, x, y, rich.width, size, color, text, rich.lines, source, rich)
      }
      val shown = (map["l"] as? List<*>)?.filterIsInstance<String>()?.takeIf { it.isNotEmpty() }
      // Lines worked out for an older version of the text are not kept: it shows as typed.
      val lines = if (source == null && shown != null && shown.joinToString("") == text.replace("\n", "")) shown else text.split('\n')
      val width = (map["w"] as? Number)?.toFloat()?.takeIf { it > 0f && source == null } ?: (lines.maxOf { it.length } * size * 0.55f)
      return TextItem(id, x, y, width, size, color, text, lines)
    }
  }
}
