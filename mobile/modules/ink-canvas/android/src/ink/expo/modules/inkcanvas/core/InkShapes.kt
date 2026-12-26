package expo.modules.inkcanvas.core

import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * The shape tool's shapes, as outlines in page units: each outline is one line to draw, a run of
 * x, y pairs. A shape fills the box dragged from ([x0], [y0]) to ([x1], [y1]); a line or an arrow
 * goes from the one point to the other. Once drawn, a shape is ordinary lines, so the lasso, the
 * eraser and undo work on it as on writing.
 */
internal object InkShapes {
  const val RECTANGLE = "rectangle"
  const val ROUNDED = "rounded-rectangle"
  const val ELLIPSE = "ellipse"
  const val LINE = "line"
  const val ARROW = "arrow"
  const val TRIANGLE = "triangle"
  const val STAR = "star"

  /** A regular hexagon. */
  const val POLYGON = "polygon"

  /** How round a rounded rectangle's corners are: a share of its shorter side. */
  private const val CORNER = 0.18f

  /** How far in a star's inner points are, from the middle. */
  private const val STAR_INNER = 0.45f

  /** An arrowhead's half angle. */
  private const val HEAD_ANGLE = (28 * PI / 180).toFloat()

  private const val TURN = (2 * PI).toFloat()
  private const val QUARTER = (PI / 2).toFloat()

  /** The outlines of [kind] (an unknown kind draws a rectangle); [width] is the line's width, for an arrowhead's size. */
  /** Whether [kind] closes round an inside that can be filled (not a line or an arrow). */
  fun closed(kind: String) = kind != LINE && kind != ARROW

  fun outlines(kind: String, x0: Float, y0: Float, x1: Float, y1: Float, width: Float): List<FloatArray> {
    val l = min(x0, x1)
    val r = max(x0, x1)
    val t = min(y0, y1)
    val b = max(y0, y1)
    val cx = (l + r) / 2f
    val cy = (t + b) / 2f
    val rx = (r - l) / 2f
    val ry = (b - t) / 2f
    return when (kind) {
      LINE -> listOf(floatArrayOf(x0, y0, x1, y1))
      ARROW -> arrow(x0, y0, x1, y1, width)
      ELLIPSE -> listOf(around(cx, cy, rx, ry, 72, -QUARTER) { 1f })
      ROUNDED -> listOf(rounded(l, t, r, b))
      TRIANGLE -> listOf(floatArrayOf(cx, t, r, b, l, b, cx, t))
      STAR -> listOf(around(cx, cy, rx, ry, 10, -QUARTER) { if (it % 2 == 0) 1f else STAR_INNER })
      POLYGON -> listOf(around(cx, cy, rx, ry, 6, -QUARTER) { 1f })
      else -> listOf(floatArrayOf(l, t, r, t, r, b, l, b, l, t))
    }
  }

  /** [n] points round the box's middle, from angle [start] clockwise, closed; [reach] is each point's share of the radius. */
  private inline fun around(cx: Float, cy: Float, rx: Float, ry: Float, n: Int, start: Float, reach: (Int) -> Float): FloatArray {
    val out = FloatArray(2 * (n + 1))
    for (k in 0..n) {
      val a = start + TURN * k / n
      val f = reach(k % n)
      out[2 * k] = cx + rx * f * cos(a)
      out[2 * k + 1] = cy + ry * f * sin(a)
    }
    return out
  }

  private fun rounded(l: Float, t: Float, r: Float, b: Float): FloatArray {
    val c = CORNER * min(r - l, b - t)
    val out = ArrayList<Float>(48)
    // Clockwise from the top edge's left end; each corner a quarter turn (page y goes down).
    val corners = listOf(
      Triple(r - c, t + c, -QUARTER),
      Triple(r - c, b - c, 0f),
      Triple(l + c, b - c, QUARTER),
      Triple(l + c, t + c, 2 * QUARTER),
    )
    out.add(l + c)
    out.add(t)
    for ((x, y, from) in corners) {
      for (k in 0..8) {
        val a = from + QUARTER * k / 8
        out.add(x + c * cos(a))
        out.add(y + c * sin(a))
      }
    }
    out.add(l + c)
    out.add(t)
    return out.toFloatArray()
  }

  /** The shaft, then the head as a second line (a V round the tip). */
  private fun arrow(x0: Float, y0: Float, x1: Float, y1: Float, width: Float): List<FloatArray> {
    val shaft = floatArrayOf(x0, y0, x1, y1)
    val length = hypot(x1 - x0, y1 - y0)
    if (length < 1f) return listOf(shaft)
    val head = min(length * 0.4f, max(14f, width * 5f))
    val a = atan2(y1 - y0, x1 - x0)
    return listOf(
      shaft,
      floatArrayOf(
        x1 - head * cos(a - HEAD_ANGLE), y1 - head * sin(a - HEAD_ANGLE),
        x1, y1,
        x1 - head * cos(a + HEAD_ANGLE), y1 - head * sin(a + HEAD_ANGLE),
      ),
    )
  }

  /** The outline with points at most [step] apart, as a line written by hand has; repeated points are left out. */
  fun densify(points: FloatArray, step: Float): FloatArray {
    if (points.size < 4) return points
    val out = ArrayList<Float>(points.size * 4)
    out.add(points[0])
    out.add(points[1])
    for (k in 2 until points.size - 1 step 2) {
      val ax = points[k - 2]
      val ay = points[k - 1]
      val bx = points[k]
      val by = points[k + 1]
      val d = hypot(bx - ax, by - ay)
      if (d < 1e-3f) continue
      val n = max(1, ceil(d / step).toInt())
      for (s in 1..n) {
        out.add(ax + (bx - ax) * s / n)
        out.add(ay + (by - ay) * s / n)
      }
    }
    return out.toFloatArray()
  }
}
