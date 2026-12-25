package expo.modules.inkcanvas.core

import androidx.ink.brush.InputToolType
import androidx.ink.storage.encode
import androidx.ink.strokes.MutableStrokeInputBatch
import androidx.ink.strokes.Stroke
import androidx.ink.strokes.StrokeInput
import expo.modules.inkcanvas.brushes.InkBrushes
import expo.modules.inkcanvas.model.DraftStroke
import expo.modules.inkcanvas.model.DraftV3
import expo.modules.inkcanvas.testing.SyntheticInk
import java.io.ByteArrayOutputStream
import kotlin.math.PI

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
    )
  }

  /** How many bytes AndroidX Ink's own format takes for the line's samples (compressed). */
  fun inkBytes(item: InkItem): Int {
    val out = ByteArrayOutputStream()
    item.stroke.inputs.encode(out)
    return out.size()
  }
}
