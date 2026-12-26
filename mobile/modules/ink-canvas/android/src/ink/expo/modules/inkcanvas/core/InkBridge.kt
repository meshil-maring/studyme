package expo.modules.inkcanvas.core

import androidx.ink.brush.Brush
import androidx.ink.brush.InputToolType
import androidx.ink.storage.encode
import androidx.ink.strokes.MutableStrokeInputBatch
import androidx.ink.strokes.Stroke
import androidx.ink.strokes.StrokeInput
import expo.modules.inkcanvas.brushes.InkBrushes
import expo.modules.inkcanvas.model.DraftShape
import expo.modules.inkcanvas.model.DraftStroke
import expo.modules.inkcanvas.model.DraftV3
import expo.modules.inkcanvas.testing.SyntheticInk
import java.io.ByteArrayOutputStream
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max

/** Between AndroidX Ink's strokes and the draft format's (which has no Android types). */
internal object InkBridge {
  private const val TWO_PI = (2 * PI).toFloat()
  private const val HALF_PI = (PI / 2).toFloat()

  /** A stroke from the draft format, with its shape worked out (slow: do it off the main thread). */
  fun toStroke(d: DraftStroke, brushes: InkBrushes, stock: Boolean, cmPerUnit: Float): Stroke {
    val kind = brushes.kindOf(d.brush)
    val batch = MutableStrokeInputBatch()
    val type = SyntheticInk.toolType(d.tool)
    val p = d.pressure
    val tilt = d.tilt
    val o = d.orientation
    for (i in d.x.indices) {
      batch.add(
        type,
        d.x[i],
        d.y[i],
        d.t[i],
        cmPerUnit,
        p?.get(i)?.coerceIn(0f, 1f) ?: StrokeInput.NO_PRESSURE,
        tilt?.get(i)?.coerceIn(0f, HALF_PI) ?: StrokeInput.NO_TILT,
        o?.get(i)?.let { ((it % TWO_PI) + TWO_PI) % TWO_PI } ?: StrokeInput.NO_ORIENTATION,
      )
    }
    return Stroke(brushes.brush(kind, d.color, d.size, stock), batch)
  }

  /** A finished line in the draft format: every sample, with pressure, tilt and orientation if the pen gave them. */
  fun toDraft(item: InkItem): DraftStroke {
    val inputs = item.stroke.inputs
    val n = inputs.size
    val input = StrokeInput()
    val x = FloatArray(n)
    val y = FloatArray(n)
    val t = LongArray(n)
    val p = if (inputs.hasPressure()) FloatArray(n) else null
    val tilt = if (inputs.hasTilt()) FloatArray(n) else null
    val o = if (inputs.hasOrientation()) FloatArray(n) else null
    for (i in 0 until n) {
      inputs.populate(i, input)
      x[i] = input.x
      y[i] = input.y
      t[i] = input.elapsedTimeMillis
      p?.set(i, input.pressure)
      tilt?.set(i, input.tiltRadians)
      o?.set(i, input.orientationRadians)
    }
    val tool = when (if (n > 0) inputs.getToolType() else InputToolType.UNKNOWN) {
      InputToolType.STYLUS -> DraftV3.TOOL_STYLUS
      InputToolType.TOUCH -> DraftV3.TOOL_TOUCH
      InputToolType.MOUSE -> DraftV3.TOOL_MOUSE
      else -> DraftV3.TOOL_UNKNOWN
    }
    return DraftStroke(
      id = item.id.toString(36),
      brush = item.brushName,
      color = item.stroke.brush.colorIntArgb,
      size = item.stroke.brush.size,
      tool = tool,
      x = x,
      y = y,
      t = t,
      pressure = p,
      tilt = tilt,
      orientation = o,
      shape = item.shape?.let {
        DraftShape(it.kind, it.group.toString(36), it.part, it.x0, it.y0, it.x1, it.y1, it.corner, it.fill)
      },
    )
  }

  /**
   * The same line [dx], [dy] page units away: every sample moved, the same brush. Its shape is
   * worked out again (slow for many lines: do it off the main thread).
   */
  fun moved(stroke: Stroke, dx: Float, dy: Float): Stroke {
    val inputs = stroke.inputs
    if (inputs.size == 0) return stroke
    val type = inputs.getToolType()
    val cm = inputs.getStrokeUnitLengthCm()
    val input = StrokeInput()
    val batch = MutableStrokeInputBatch()
    for (i in 0 until inputs.size) {
      inputs.populate(i, input)
      batch.add(type, input.x + dx, input.y + dy, input.elapsedTimeMillis, cm, input.pressure, input.tiltRadians, input.orientationRadians)
    }
    return Stroke(stroke.brush, batch)
  }

  /**
   * The same line made [sx] and [sy] times as big from ([ox], [oy]), page units (its pen keeps its
   * width): a resized selection.
   */
  fun scaled(stroke: Stroke, ox: Float, oy: Float, sx: Float, sy: Float): Stroke {
    val inputs = stroke.inputs
    if (inputs.size == 0) return stroke
    val type = inputs.getToolType()
    val cm = inputs.getStrokeUnitLengthCm()
    val input = StrokeInput()
    val batch = MutableStrokeInputBatch()
    for (i in 0 until inputs.size) {
      inputs.populate(i, input)
      batch.add(type, ox + (input.x - ox) * sx, oy + (input.y - oy) * sy, input.elapsedTimeMillis, cm, input.pressure, input.tiltRadians, input.orientationRadians)
    }
    return Stroke(stroke.brush, batch)
  }

  /**
   * A line along [points] (x, y pairs, page units), as if drawn with a finger at an even, gentle
   * speed: [speed] brush widths a second, slow enough that no pen thins or fades it.
   * A point repeating the one before is left out: AndroidX Ink refuses two inputs in a row with the
   * same position and time, and an outline can repeat a corner (it lost the whole shape, 2026-12-26).
   */
  fun line(points: FloatArray, brush: Brush, cmPerUnit: Float, speed: Float = 15f): Stroke {
    val batch = MutableStrokeInputBatch()
    val perMs = max(0.01f, speed * brush.size / 1000f)
    var t = 0.0
    var lastX = Float.NaN
    var lastY = Float.NaN
    for (k in 0 until points.size - 1 step 2) {
      val x = points[k]
      val y = points[k + 1]
      if (k > 0) t += hypot(x - points[k - 2], y - points[k - 1]) / perMs
      val ms = t.toLong()
      if (abs(x - lastX) < SAME_POINT && abs(y - lastY) < SAME_POINT) continue
      batch.add(InputToolType.TOUCH, x, y, ms, cmPerUnit, StrokeInput.NO_PRESSURE, StrokeInput.NO_TILT, StrokeInput.NO_ORIENTATION)
      lastX = x
      lastY = y
    }
    return Stroke(brush, batch)
  }

  /** Closer than this (page units) counts as the same point. */
  private const val SAME_POINT = 0.001f

  /** How many bytes AndroidX Ink's own format takes for the line's samples (compressed). */
  fun inkBytes(item: InkItem): Int {
    val out = ByteArrayOutputStream()
    item.stroke.inputs.encode(out)
    return out.size()
  }
}
