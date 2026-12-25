package expo.modules.inkcanvas.core

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RenderNode
import android.os.Build
import android.os.SystemClock
import android.view.View
import androidx.annotation.RequiresApi
import androidx.ink.rendering.android.canvas.CanvasStrokeRenderer
import java.util.TreeMap
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * Draws the paper and the finished lines. Lines being written are drawn on top of this by
 * AndroidX Ink's InProgressStrokesView, and handed over here when finished.
 *
 * On Android 10 and later the lines are kept as recorded pictures (RenderNodes) in chunks of
 * [CHUNK] lines, so scrolling and zooming only replay them. A new line records only its own chunk
 * again. While a pinch goes on the pictures are drawn scaled; when it ends they are recorded again
 * at the new zoom, a few per frame. Highlighter chunks are drawn under the pen chunks.
 */
@SuppressLint("ViewConstructor")
internal class PageView(
  context: Context,
  private val camera: Camera,
  private val renderer: CanvasStrokeRenderer,
  private val stats: InkStats,
) : View(context) {
  var paper = "lined"
    set(value) {
      field = value
      invalidate()
    }

  /** Keep recorded pictures of the lines (Android 10 and later); off draws every line each frame. */
  var cache = true
    set(value) {
      if (field == value) return
      field = value
      for (layer in layers) for (chunk in layer.values) chunk.release()
      for (layer in layers) for (chunk in layer.values) chunk.dirty = true
      invalidate()
    }

  /** The eraser's circle (screen pixels), while erasing; radius 0 hides it. */
  var eraserX = 0f
  var eraserY = 0f
  var eraserRadius = 0f

  /** Called once after the next frame is drawn, with how long drawing took (ms). */
  var afterNextDraw: ((Double) -> Unit)? = null

  private val layers = arrayOf(TreeMap<Long, Chunk>(), TreeMap<Long, Chunk>())
  private val matrix = Matrix()
  private val deskPaint = Paint().apply { color = DESK }
  private val sheetPaint = Paint().apply { color = SHEET }
  private val rulePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = RULE
    style = Paint.Style.STROKE
  }
  private val marginPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = MARGIN
    style = Paint.Style.STROKE
  }
  private val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = DOT
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
  }
  private val eraserPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.argb(150, 90, 90, 90)
    style = Paint.Style.STROKE
    strokeWidth = 3f
  }
  private var dots = FloatArray(0)

  /** Lines in drawing order, [CHUNK] ids per chunk. */
  private class Chunk {
    val items = ArrayList<InkItem>()
    var node: Any? = null
    var recordedScale = 0f
    var dirty = true
    var minX = 0f
    var minY = 0f
    var maxX = 0f
    var maxY = 0f

    fun bounds() {
      minX = Float.MAX_VALUE
      minY = Float.MAX_VALUE
      maxX = -Float.MAX_VALUE
      maxY = -Float.MAX_VALUE
      for (item in items) {
        val b = item.box ?: continue
        minX = min(minX, b.xMin)
        minY = min(minY, b.yMin)
        maxX = max(maxX, b.xMax)
        maxY = max(maxY, b.yMax)
      }
    }

    fun visible(x0: Float, y0: Float, x1: Float, y1: Float) = items.isNotEmpty() && maxX >= x0 && minX <= x1 && maxY >= y0 && minY <= y1

    fun release() {
      if (Build.VERSION.SDK_INT >= 29) (node as? RenderNode)?.discardDisplayList()
      node = null
      recordedScale = 0f
    }
  }

  init {
    if (Build.VERSION.SDK_INT >= 29) isForceDarkAllowed = false
  }

  fun added(items: List<InkItem>) {
    val touched = HashSet<Chunk>()
    for (item in items) {
      val chunk = layerOf(item).getOrPut(item.id / CHUNK) { Chunk() }
      val list = chunk.items
      if (list.isEmpty() || list[list.size - 1].id < item.id) {
        list.add(item)
      } else {
        var at = list.indexOfFirst { it.id > item.id }
        if (at < 0) at = list.size
        list.add(at, item)
      }
      touched.add(chunk)
    }
    for (chunk in touched) {
      chunk.bounds()
      chunk.dirty = true
    }
    invalidate()
  }

  fun removed(items: Collection<InkItem>) {
    val touched = HashMap<Chunk, Pair<TreeMap<Long, Chunk>, Long>>()
    for (item in items) {
      val layer = layerOf(item)
      val key = item.id / CHUNK
      val chunk = layer[key] ?: continue
      if (chunk.items.remove(item)) touched[chunk] = layer to key
    }
    for ((chunk, where) in touched) {
      if (chunk.items.isEmpty()) {
        chunk.release()
        where.first.remove(where.second)
      } else {
        chunk.bounds()
        chunk.dirty = true
      }
    }
    invalidate()
  }

  fun clearAll() {
    for (layer in layers) {
      for (chunk in layer.values) chunk.release()
      layer.clear()
    }
    invalidate()
  }

  /** How many recorded pictures there are, for the stats. */
  val chunkCount: Int
    get() = layers.sumOf { it.size }

  private fun layerOf(item: InkItem) = layers[if (item.highlighter) 0 else 1]

  override fun onDraw(canvas: Canvas) {
    val start = SystemClock.elapsedRealtimeNanos()
    drawPaper(canvas)
    val s = camera.scale
    // The part of the page on screen, in page units.
    val x0 = camera.scrollX / s
    val y0 = camera.scrollY / s
    val x1 = (camera.scrollX + width) / s
    val y1 = (camera.scrollY + height) / s
    var more = false
    // Recorded pictures need a hardware canvas (a screenshot into a bitmap draws in software).
    if (cache && Build.VERSION.SDK_INT >= 29 && canvas.isHardwareAccelerated) {
      more = drawRecorded(canvas, s, x0, y0, x1, y1, start)
    } else {
      camera.worldToScreen(matrix)
      var drawn = 0
      // Ink's renderer doesn't move the canvas itself: the transform it is given only tells it how
      // finely to draw. Without this, lines landed in page units and jumped away from the finger.
      canvas.save()
      canvas.concat(matrix)
      for (layer in layers) {
        for (chunk in layer.values) {
          if (!chunk.visible(x0, y0, x1, y1)) continue
          for (item in chunk.items) {
            if (!item.overlaps(x0, y0, x1, y1)) continue
            renderer.draw(canvas, item.stroke, matrix)
            drawn++
          }
        }
      }
      canvas.restore()
      stats.linesDrawn = drawn
    }
    if (eraserRadius > 0f) canvas.drawCircle(eraserX, eraserY, eraserRadius, eraserPaint)
    val ms = (SystemClock.elapsedRealtimeNanos() - start) / 1e6
    stats.drawMs(ms)
    afterNextDraw?.let {
      afterNextDraw = null
      it(ms)
    }
    if (more) postInvalidateOnAnimation()
  }

  /** Draws the recorded chunks, recording those that changed. True if some still wait to be recorded at this zoom. */
  @RequiresApi(29)
  private fun drawRecorded(canvas: Canvas, s: Float, x0: Float, y0: Float, x1: Float, y1: Float, start: Long): Boolean {
    var more = false
    canvas.save()
    canvas.translate(-camera.scrollX, -camera.scrollY)
    for (layer in layers) {
      for (chunk in layer.values) {
        if (!chunk.visible(x0, y0, x1, y1)) continue
        val stale = chunk.node == null || chunk.recordedScale != s
        val overBudget = (SystemClock.elapsedRealtimeNanos() - start) > RECORD_BUDGET_NS
        // A changed chunk is recorded now, or the change would not show. One recorded at another
        // zoom waits until the pinch is over, and then only as many as fit in a frame.
        if (chunk.dirty || (stale && !camera.moving && (!overBudget || chunk.node == null))) {
          record(chunk, s)
        } else if (stale) {
          more = more || !camera.moving
        }
        val node = chunk.node as? RenderNode ?: continue
        if (chunk.recordedScale == s) {
          canvas.drawRenderNode(node)
        } else {
          val k = s / chunk.recordedScale
          canvas.save()
          canvas.scale(k, k)
          canvas.drawRenderNode(node)
          canvas.restore()
        }
      }
    }
    canvas.restore()
    return more
  }

  @RequiresApi(29)
  private fun record(chunk: Chunk, s: Float) {
    val t0 = SystemClock.elapsedRealtimeNanos()
    val node = chunk.node as? RenderNode ?: RenderNode("ink").also {
      it.setClipToBounds(false)
      chunk.node = it
    }
    val left = floor(chunk.minX * s) - PAD
    val top = floor(chunk.minY * s) - PAD
    val right = ceil(chunk.maxX * s) + PAD
    val bottom = ceil(chunk.maxY * s) + PAD
    node.setPosition(left.toInt(), top.toInt(), max(left + 1, right).toInt(), max(top + 1, bottom).toInt())
    val rc = node.beginRecording()
    try {
      matrix.setScale(s, s)
      matrix.postTranslate(-left.toInt().toFloat(), -top.toInt().toFloat())
      // As in onDraw: the canvas must carry the transform, the renderer only reads it.
      rc.concat(matrix)
      for (item in chunk.items) renderer.draw(rc, item.stroke, matrix)
    } finally {
      node.endRecording()
    }
    chunk.recordedScale = s
    chunk.dirty = false
    stats.recordMs((SystemClock.elapsedRealtimeNanos() - t0) / 1e6, chunk.items.size)
  }

  private fun drawPaper(canvas: Canvas) {
    val s = camera.scale
    val left = -camera.scrollX
    val top = -camera.scrollY
    val right = left + camera.pageWidth * s
    val bottom = top + camera.pageHeight * s
    canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), deskPaint)
    canvas.drawRect(left, top, right, bottom, sheetPaint)
    // The page rows on screen.
    val firstY = max(0f, camera.scrollY / s)
    val lastY = min(camera.pageHeight, (camera.scrollY + height) / s)
    when (paper) {
      "lined" -> {
        rulePaint.strokeWidth = 2f * s
        var y = ceil(max(LINE_GAP * 2, firstY) / LINE_GAP) * LINE_GAP
        while (y <= lastY && y < camera.pageHeight) {
          val sy = top + y * s
          canvas.drawLine(left, sy, right, sy, rulePaint)
          y += LINE_GAP
        }
        marginPaint.strokeWidth = 2f * s
        val mx = left + MARGIN_X * s
        canvas.drawLine(mx, max(top, 0f), mx, min(bottom, height.toFloat()), marginPaint)
      }
      "grid" -> {
        rulePaint.strokeWidth = 1.5f * s
        var y = ceil(max(GRID_GAP, firstY) / GRID_GAP) * GRID_GAP
        while (y <= lastY && y < camera.pageHeight) {
          val sy = top + y * s
          canvas.drawLine(left, sy, right, sy, rulePaint)
          y += GRID_GAP
        }
        var x = GRID_GAP
        while (x < camera.pageWidth) {
          val sx = left + x * s
          if (sx >= 0 && sx <= width) canvas.drawLine(sx, max(top, 0f), sx, min(bottom, height.toFloat()), rulePaint)
          x += GRID_GAP
        }
      }
      "dotted" -> {
        dotPaint.strokeWidth = 5f * s
        val cols = (camera.pageWidth / GRID_GAP).toInt()
        var y = ceil(max(GRID_GAP, firstY) / GRID_GAP) * GRID_GAP
        var count = 0
        val rows = ((lastY - y) / GRID_GAP).toInt() + 1
        if (dots.size < rows * cols * 2) dots = FloatArray(max(0, rows * cols * 2))
        while (y <= lastY && y < camera.pageHeight) {
          var x = GRID_GAP
          while (x < camera.pageWidth) {
            if (count + 2 > dots.size) break
            dots[count++] = left + x * s
            dots[count++] = top + y * s
            x += GRID_GAP
          }
          y += GRID_GAP
        }
        if (count > 0) canvas.drawPoints(dots, 0, count, dotPaint)
      }
    }
  }

  companion object {
    const val CHUNK = 128L

    /** Time a frame may spend recording chunks again after a zoom (ns). */
    private const val RECORD_BUDGET_NS = 6_000_000L

    /** Room around a chunk's lines (screen pixels), for their soft edges. */
    private const val PAD = 4f

    /** As in mobile/src/lib/ink.ts. */
    private const val LINE_GAP = 56f
    private const val GRID_GAP = 40f
    private const val MARGIN_X = 96f
    private val SHEET = Color.parseColor("#fffdf6")
    private val RULE = Color.parseColor("#d5e3f3")
    private val MARGIN = Color.parseColor("#e0786d")
    private val DOT = Color.parseColor("#b4c8e2")
    private val DESK = Color.parseColor("#e8e5dd")
  }
}
