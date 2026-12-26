package expo.modules.inkcanvas.core

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/**
 * The shape tool's shapes, as outlines in page units: each outline is one line to draw, a run of
 * x, y pairs. A shape fills the box dragged from ([x0], [y0]) to ([x1], [y1]); a line or an arrow
 * goes from the one point to the other. Once drawn, a shape is ordinary lines that remember what
 * they are ([ShapeInfo]), so the lasso, the eraser and undo work on it as on writing, and its fill
 * and corners can still be changed.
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

  /** How round a new rounded rectangle's corners are: a share of the most they can be (a stadium). */
  const val ROUNDED_CORNER = 0.36f

  /** How far in a star's inner points are, from the middle. */
  private const val STAR_INNER = 0.45f

  /** An arrowhead's half angle. */
  private const val HEAD_ANGLE = (28 * PI / 180).toFloat()

  /** The angles a line or an arrow snaps to while drawn even: every 15°. */
  private const val SNAP = (PI / 12).toFloat()

  /** A rounded corner's arc is drawn in steps of at most this angle. */
  private const val ARC_STEP = (PI / 18).toFloat()

  private const val TURN = (2 * PI).toFloat()
  private const val QUARTER = (PI / 2).toFloat()

  /** How tall an equilateral triangle is for its width. */
  private val TRIANGLE_HEIGHT = (sqrt(3.0) / 2).toFloat()

  /** Whether [kind] closes round an inside that can be filled (not a line or an arrow). */
  fun closed(kind: String) = kind != LINE && kind != ARROW

  /** Whether [kind] has corners that can be rounded (not an ellipse, a line or an arrow). */
  fun cornered(kind: String) = closed(kind) && kind != ELLIPSE

  /** How round a new shape of [kind] is: a share of the most its corners can be rounded. */
  fun defaultCorner(kind: String) = if (kind == ROUNDED) ROUNDED_CORNER else 0f

  /**
   * The outlines of [kind] (an unknown kind draws a rectangle); [width] is the line's width, for an
   * arrowhead's size; [corner] how round the corners are, a share of the most they can be.
   */
  fun outlines(kind: String, x0: Float, y0: Float, x1: Float, y1: Float, width: Float, corner: Float = defaultCorner(kind)): List<FloatArray> {
    val l = min(x0, x1)
    val r = max(x0, x1)
    val t = min(y0, y1)
    val b = max(y0, y1)
    return when (kind) {
      LINE -> listOf(floatArrayOf(x0, y0, x1, y1))
      ARROW -> arrow(x0, y0, x1, y1, width)
      ELLIPSE -> listOf(around((l + r) / 2f, (t + b) / 2f, (r - l) / 2f, (b - t) / 2f, 72, -QUARTER, closed = true) { 1f })
      else -> listOf(rounded(corners(kind, l, t, r, b), corner))
    }
  }

  /**
   * Where the drag's far corner goes for the shape to come out even (drawn with a second finger
   * down): a square, a circle, an equilateral triangle, a regular star or hexagon, or a line or an
   * arrow at a multiple of 15°. It stays as far out as the finger, on the finger's side.
   */
  fun even(kind: String, x0: Float, y0: Float, x1: Float, y1: Float): FloatArray {
    val dx = x1 - x0
    val dy = y1 - y0
    if (!closed(kind)) {
      val length = hypot(dx, dy)
      if (length < 1e-3f) return floatArrayOf(x1, y1)
      val a = round(atan2(dy, dx) / SNAP) * SNAP
      return floatArrayOf(x0 + length * cos(a), y0 + length * sin(a))
    }
    // Height for width: a star and a hexagon are regular in a square box.
    val ratio = if (kind == TRIANGLE) TRIANGLE_HEIGHT else 1f
    val w = max(abs(dx), abs(dy) / ratio)
    return floatArrayOf(x0 + (if (dx < 0) -w else w), y0 + (if (dy < 0) -w * ratio else w * ratio))
  }

  /** The corners of a shape with corners, in the box, clockwise (page y goes down), not closed. */
  private fun corners(kind: String, l: Float, t: Float, r: Float, b: Float): FloatArray {
    val cx = (l + r) / 2f
    val cy = (t + b) / 2f
    val rx = (r - l) / 2f
    val ry = (b - t) / 2f
    return when (kind) {
      TRIANGLE -> floatArrayOf(cx, t, r, b, l, b)
      STAR -> around(cx, cy, rx, ry, 10, -QUARTER, closed = false) { if (it % 2 == 0) 1f else STAR_INNER }
      POLYGON -> around(cx, cy, rx, ry, 6, -QUARTER, closed = false) { 1f }
      else -> floatArrayOf(l, t, r, t, r, b, l, b)
    }
  }

  /** [n] points round the box's middle, from angle [start] clockwise (and the first again if [closed]); [reach] is each point's share of the radius. */
  private inline fun around(cx: Float, cy: Float, rx: Float, ry: Float, n: Int, start: Float, closed: Boolean, reach: (Int) -> Float): FloatArray {
    val count = if (closed) n + 1 else n
    val out = FloatArray(2 * count)
    for (k in 0 until count) {
      val a = start + TURN * k / n
      val f = reach(k % n)
      out[2 * k] = cx + rx * f * cos(a)
      out[2 * k + 1] = cy + ry * f * sin(a)
    }
    return out
  }

  /**
   * The closed outline through the corners [v] (x, y pairs, not closed), each corner rounded by an
   * arc: [share] of the most rounding all the corners can take at once (1: a rectangle becomes a
   * stadium or a circle, a triangle or hexagon its inscribed circle). An inward corner (a star's)
   * is rounded the other way.
   */
  fun rounded(v: FloatArray, share: Float): FloatArray {
    val n = v.size / 2
    val s = share.coerceIn(0f, 1f)
    if (n < 3 || s < 0.001f) return v.copyOf(v.size + 2).also {
      it[v.size] = v[0]
      it[v.size + 1] = v[1]
    }
    // At each corner, the sides to the corners before and after it, and the angle between them.
    val ux = FloatArray(n)
    val uy = FloatArray(n)
    val wx = FloatArray(n)
    val wy = FloatArray(n)
    val angle = FloatArray(n)
    var most = Float.MAX_VALUE
    for (i in 0 until n) {
      val px = v[2 * i]
      val py = v[2 * i + 1]
      val p = (i + n - 1) % n
      val q = (i + 1) % n
      val ax = v[2 * p] - px
      val ay = v[2 * p + 1] - py
      val bx = v[2 * q] - px
      val by = v[2 * q + 1] - py
      val la = hypot(ax, ay)
      val lb = hypot(bx, by)
      if (la < 1e-3f || lb < 1e-3f) {
        angle[i] = Float.NaN
        continue
      }
      ux[i] = ax / la
      uy[i] = ay / la
      wx[i] = bx / lb
      wy[i] = by / lb
      val phi = acos((ux[i] * wx[i] + uy[i] * wy[i]).coerceIn(-1f, 1f))
      angle[i] = phi
      // A corner rounded with radius r takes r / tan(phi / 2) of each side; half a side at most.
      if (phi < PI.toFloat() - 0.01f) most = min(most, min(la, lb) / 2f * tan(phi / 2f))
    }
    if (most == Float.MAX_VALUE) most = 0f
    val radius = s * most
    val out = ArrayList<Float>(n * 24)
    for (i in 0 until n) {
      val px = v[2 * i]
      val py = v[2 * i + 1]
      val phi = angle[i]
      // A straight or broken corner stays a point.
      if (phi.isNaN() || phi >= PI.toFloat() - 0.01f || radius < 1e-3f) {
        out.add(px)
        out.add(py)
        continue
      }
      val d = radius / tan(phi / 2f)
      val half = sin(phi / 2f)
      var mx = ux[i] + wx[i]
      var my = uy[i] + wy[i]
      val ml = hypot(mx, my)
      if (ml < 1e-6f) {
        out.add(px)
        out.add(py)
        continue
      }
      mx /= ml
      my /= ml
      val cx = px + mx * radius / half
      val cy = py + my * radius / half
      val a1 = atan2(py + uy[i] * d - cy, px + ux[i] * d - cx)
      val a2 = atan2(py + wy[i] * d - cy, px + wx[i] * d - cx)
      var sweep = a2 - a1
      while (sweep > PI) sweep -= TURN
      while (sweep <= -PI) sweep += TURN
      val steps = max(2, ceil(abs(sweep) / ARC_STEP).toInt())
      for (k in 0..steps) {
        val a = a1 + sweep * k / steps
        out.add(cx + radius * cos(a))
        out.add(cy + radius * sin(a))
      }
    }
    out.add(out[0])
    out.add(out[1])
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

/**
 * What a line drawn with the shape tool is part of, so the shape can still be changed (its fill,
 * its corners) and is drawn again from it when resized, corners staying round. All the lines of
 * one shape share [group]; [part] is which of its outlines a line is (an arrow: 0 the shaft, 1 the
 * head). The box is page units: from ([x0], [y0]) to ([x1], [y1]), a line's or an arrow's ends.
 */
internal data class ShapeInfo(
  val group: Long,
  val part: Int,
  val kind: String,
  val x0: Float,
  val y0: Float,
  val x1: Float,
  val y1: Float,
  /** How round the corners are: a share of the most they can be (see [InkShapes.rounded]). */
  val corner: Float,
  /** The inside's colour (ARGB), painted under the outline; null: not filled. Only on a closed shape's outline. */
  val fill: Int?,
) {
  /** This line is the outline round an inside that can be filled. */
  val fillable: Boolean
    get() = part == 0 && InkShapes.closed(kind)

  /** This line is the outline of a shape with corners that can be rounded. */
  val cornered: Boolean
    get() = part == 0 && InkShapes.cornered(kind)

  fun moved(dx: Float, dy: Float) = copy(x0 = x0 + dx, y0 = y0 + dy, x1 = x1 + dx, y1 = y1 + dy)

  /** Made [sx] and [sy] times as big from ([ox], [oy]), as a resized selection is. */
  fun scaled(ox: Float, oy: Float, sx: Float, sy: Float) =
    copy(x0 = ox + (x0 - ox) * sx, y0 = oy + (y0 - oy) * sy, x1 = ox + (x1 - ox) * sx, y1 = oy + (y1 - oy) * sy)

  /** This line's outline, drawn with a pen [width] wide (an arrowhead's size depends on it). */
  fun outline(width: Float): FloatArray? = InkShapes.outlines(kind, x0, y0, x1, y1, width, corner).getOrNull(part)
}
