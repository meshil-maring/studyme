package expo.modules.inkcanvas.testing

import androidx.ink.brush.InputToolType
import expo.modules.inkcanvas.model.DraftStroke
import expo.modules.inkcanvas.model.DraftV3
import java.util.Random
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * Lines that look roughly like handwriting, for filling a page in the proof of concept: rows of
 * small loops on the ruled lines, with a highlighter band now and then. Every point has pen
 * pressure, tilt, orientation and a time, as a real pen gives at 240 samples a second.
 */
internal object SyntheticInk {
  private const val FIRST_ROW = 112f
  private const val ROW = 56f
  private const val LEFT = 120f
  private const val RIGHT = 960f

  /** How tall the page must be for [count] lines (it stops at [maxHeight]; later rows start again at the top, shifted). */
  fun heightFor(count: Int, maxHeight: Float): Float {
    val rows = (count / PER_ROW) + 2
    return min(maxHeight, max(1414f, FIRST_ROW + rows * ROW + ROW))
  }

  private const val PER_ROW = 20

  fun strokes(count: Int, height: Float, seed: Long, firstId: Long): List<DraftStroke> {
    val random = Random(seed)
    val out = ArrayList<DraftStroke>(count)
    val rows = max(1, ((height - FIRST_ROW - ROW) / ROW).toInt())
    var row = 0
    var x = LEFT
    var lap = 0
    var id = firstId
    while (out.size < count) {
      if (x > RIGHT - 30f) {
        row++
        x = LEFT + random.nextFloat() * 20f
        if (row >= rows) {
          row = 0
          lap++
        }
      }
      val baseline = FIRST_ROW + row * ROW + (lap % 2) * (ROW / 2f)
      if (random.nextInt(40) == 0) {
        // A highlighter band over the last word or two.
        val w = 80f + random.nextFloat() * 160f
        out.add(line(id++, max(LEFT, x - w), baseline - 14f, w, random, highlighter = true))
        continue
      }
      val w = 14f + random.nextFloat() * 46f
      out.add(word(id++, x, baseline, w, random))
      x += w + 6f + random.nextFloat() * 8f + if (random.nextInt(4) == 0) 18f else 0f
    }
    return out
  }

  private fun word(id: Long, x0: Float, baseline: Float, width: Float, random: Random): DraftStroke {
    val loops = 1 + (width / 14f).toInt()
    val height = 16f + random.nextFloat() * 12f
    val n = max(12, (width * 1.4f).toInt() + loops * 10)
    val phase = random.nextFloat() * 2f * PI.toFloat()
    val xs = FloatArray(n)
    val ys = FloatArray(n)
    val ts = LongArray(n)
    val ps = FloatArray(n)
    val tilts = FloatArray(n)
    val orients = FloatArray(n)
    for (i in 0 until n) {
      val t = i / (n - 1f)
      val a = t * loops * 2f * PI.toFloat() + phase
      xs[i] = x0 + width * t + 4f * sin(a + 1.3f)
      ys[i] = baseline - 3f - height * (0.5f + 0.5f * sin(a))
      ts[i] = i * 4L
      ps[i] = 0.45f + 0.35f * sin(t * PI.toFloat()) + 0.05f * sin(a * 3f)
      tilts[i] = 0.55f + 0.05f * sin(a)
      orients[i] = 1.1f + 0.08f * sin(a * 0.5f)
    }
    return DraftStroke(
      id = id.toString(36),
      brush = "fountain/1",
      color = 0xFF1D1D1F.toInt(),
      size = 2.5f + random.nextFloat(),
      tool = DraftV3.TOOL_STYLUS,
      x = xs,
      y = ys,
      t = ts,
      pressure = ps,
      tilt = tilts,
      orientation = orients,
    )
  }

  private fun line(id: Long, x0: Float, y: Float, width: Float, random: Random, highlighter: Boolean): DraftStroke {
    val n = max(8, (width / 2f).toInt())
    val xs = FloatArray(n) { x0 + width * it / (n - 1f) }
    val ys = FloatArray(n) { y + 1.5f * sin(it * 0.2f + random.nextFloat() * 0.1f) }
    val ts = LongArray(n) { it * 4L }
    val ps = FloatArray(n) { 0.6f }
    val tilts = FloatArray(n) { 0.6f }
    val orients = FloatArray(n) { 1.2f }
    return DraftStroke(
      id = id.toString(36),
      brush = if (highlighter) "highlighter/1" else "fountain/1",
      // The highlighter's yellow as a highlighter line keeps it: 35% opaque.
      color = if (highlighter) 0x59FFE066 else 0xFF1D1D1F.toInt(),
      size = if (highlighter) 22f else 3f,
      tool = DraftV3.TOOL_STYLUS,
      x = xs,
      y = ys,
      t = ts,
      pressure = ps,
      tilt = tilts,
      orientation = orients,
    )
  }

  fun toolType(tool: Int): InputToolType = when (tool) {
    DraftV3.TOOL_STYLUS -> InputToolType.STYLUS
    DraftV3.TOOL_TOUCH -> InputToolType.TOUCH
    DraftV3.TOOL_MOUSE -> InputToolType.MOUSE
    else -> InputToolType.UNKNOWN
  }
}
