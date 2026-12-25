package expo.modules.inkcanvas.core

import android.graphics.Color
import kotlin.math.max

/**
 * Typed text on the page, as InkText in mobile/src/lib/ink.ts: a box whose top-left corner is at
 * ([x], [y]), page units. Its [lines] are kept as the phone showed them while it was typed
 * (worked out by the typing box in React Native), so it wraps the same way wherever it is drawn;
 * [text] is what was typed, for changing it. Texts are drawn over the lines, in id order.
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
) {
  val lineHeight: Float
    get() = size * LINE_HEIGHT

  val height: Float
    get() = max(1, lines.size) * lineHeight

  val right: Float
    get() = x + w

  val bottom: Float
    get() = y + height

  fun overlaps(minX: Float, minY: Float, maxX: Float, maxY: Float) =
    right >= minX && x <= maxX && bottom >= minY && y <= maxY

  /** Whether (px, py) is on the box, or within [reach] of it. */
  fun hit(px: Float, py: Float, reach: Float) =
    px >= x - reach && px <= right + reach && py >= y - reach && py <= bottom + reach

  fun moved(dx: Float, dy: Float, newId: Long = id) = TextItem(newId, x + dx, y + dy, w, size, color, text, lines)

  /** As the app keeps it: {x, y, w, s, c: "#rrggbb", t, l}. */
  fun toMap(): Map<String, Any> = mapOf(
    "id" to id.toDouble(),
    "x" to x.toDouble(),
    "y" to y.toDouble(),
    "w" to w.toDouble(),
    "s" to size.toDouble(),
    "c" to hex(color),
    "t" to text,
    "l" to lines,
  )

  companion object {
    /** As TEXT_LINE_HEIGHT and TEXT_BASELINE in mobile/src/lib/ink.ts. */
    const val LINE_HEIGHT = 4f / 3f
    const val BASELINE = 1f

    /** As TEXT_SIZES[1]. */
    const val DEFAULT_SIZE = 42f

    /** As MAX_TEXT_LENGTH and MAX_TEXTS. */
    const val MAX_LENGTH = 5000
    const val MAX_TEXTS = 200

    fun hex(color: Int) = String.format("#%06x", color and 0xFFFFFF)

    /** From the app's {x, y, w, s, c, t, l}; null if it says nothing (an emptied box goes). */
    fun from(id: Long, map: Map<String, Any?>): TextItem? {
      val text = (map["t"] as? String)?.take(MAX_LENGTH) ?: return null
      if (text.isBlank()) return null
      val size = (map["s"] as? Number)?.toFloat()?.takeIf { it in 8f..200f } ?: DEFAULT_SIZE
      val shown = (map["l"] as? List<*>)?.filterIsInstance<String>()?.takeIf { it.isNotEmpty() }
      // Lines worked out for an older version of the text are not kept: it shows as typed.
      val lines = if (shown != null && shown.joinToString("") == text.replace("\n", "")) shown else text.split('\n')
      val color = try {
        Color.parseColor(map["c"] as? String ?: "#1f2933")
      } catch (_: IllegalArgumentException) {
        Color.parseColor("#1f2933")
      }
      val width = (map["w"] as? Number)?.toFloat()?.takeIf { it > 0f } ?: (lines.maxOf { it.length } * size * 0.55f)
      return TextItem(
        id,
        (map["x"] as? Number)?.toFloat() ?: 0f,
        (map["y"] as? Number)?.toFloat() ?: 0f,
        width,
        size,
        color or (0xFF shl 24),
        text,
        lines,
      )
    }
  }
}
