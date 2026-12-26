package expo.modules.inkcanvas.core

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.RenderNode
import android.graphics.Typeface
import android.text.TextPaint
import android.os.Build
import android.os.SystemClock
import android.view.View
import androidx.annotation.RequiresApi
import androidx.ink.rendering.android.canvas.CanvasStrokeRenderer
import java.util.TreeMap
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.hypot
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

  /**
   * The selected lines. They are taken out of the recorded pictures (the caller does that with
   * [removed]) and drawn over the page instead, [selectionDx] and [selectionDy] page units away
   * while they are being dragged, with a dashed box round them.
   */
  var selection: List<InkItem> = emptyList()
    private set

  /** Round the selection, page units (without the drag). */
  var selectionBox: RectF? = null
    private set
  var selectionDx = 0f
  var selectionDy = 0f

  /** While a corner of the selection is dragged: it is drawn this many times as big from the pivot (page units). */
  var selectionScaleX = 1f
  var selectionScaleY = 1f
  var selectionPivotX = 0f
  var selectionPivotY = 0f

  /** The shape being dragged out with the shape tool (screen pixels), before it becomes lines. */
  val shape = Path()
  var shapeOn = false

  /** The shape being dragged out is filled (its outline, closed, painted with this paint). */
  var shapeFillOn = false
  val shapeFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }

  /**
   * The eyedropper: while a finger looks for a colour, a round sample of the colour under it,
   * above the finger (screen pixels).
   */
  var pickOn = false
  var pickX = 0f
  var pickY = 0f
  var pickColor = Color.WHITE

  // A filled shape's inside, painted in its colour (see InkItem.fillPath).
  private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }

  /** A line, a filled shape's inside first, on a canvas in page units ([matrix] tells Ink how finely to draw). */
  private fun drawItem(canvas: Canvas, item: InkItem, matrix: Matrix) {
    val path = item.fillPath
    val fill = item.shape?.fill
    if (path != null && fill != null) {
      fillPaint.color = fill
      canvas.drawPath(path, fillPaint)
    }
    renderer.draw(canvas, item.stroke, matrix)
  }
  val shapePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeJoin = Paint.Join.ROUND
    strokeCap = Paint.Cap.ROUND
  }

  /** The loop being drawn round lines to select them, screen pixels. */
  val lasso = Path()
  var lassoOn = false

  /** The selected texts, drawn over the page with the selected lines. */
  var selectionTexts: List<TextItem> = emptyList()
    private set

  /** The text being typed in: the typing box shows it, so the page doesn't (0: none). */
  var hiddenText = 0L
    set(value) {
      field = value
      invalidate()
    }

  /** The texts on the page (not the selected ones), in id order. */
  private val texts = ArrayList<TextItem>()
  private val textPaint = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
    // The phone's own font, as the typing box (PHONE_FONT, "sans-serif") and the Skia page use.
    typeface = Typeface.SANS_SERIF
  }

  private val density = resources.displayMetrics.density
  private val selectMatrix = Matrix()
  private val selectRect = RectF()
  private val selectPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = SELECT
    style = Paint.Style.STROKE
    strokeWidth = 1.5f * density
    pathEffect = DashPathEffect(floatArrayOf(6f * density, 5f * density), 0f)
  }

  // The round handles on the selection's corners, dragged to resize it.
  private val handleFill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    style = Paint.Style.FILL
  }
  private val handleEdge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = SELECT
    style = Paint.Style.STROKE
    strokeWidth = 2f * density
  }
  private val boxNow = RectF()

  /** Shows [items] and [texts] as the selection (highlighter under ink, in drawing order); empty: none. */
  fun select(items: List<InkItem>, texts: List<TextItem> = emptyList()) {
    selection = items.sortedWith(compareBy<InkItem>({ !it.highlighter }, { it.id }))
    selectionTexts = texts.sortedBy { it.id }
    selectionDx = 0f
    selectionDy = 0f
    selectionScaleX = 1f
    selectionScaleY = 1f
    var box: RectF? = null
    for (item in items) {
      val b = item.box ?: continue
      if (box == null) box = RectF(b.xMin, b.yMin, b.xMax, b.yMax) else box.union(b.xMin, b.yMin, b.xMax, b.yMax)
    }
    for (t in texts) {
      if (box == null) box = RectF(t.x, t.y, t.right, t.bottom) else box.union(t.x, t.y, t.right, t.bottom)
    }
    selectionBox = box
    invalidate()
  }

  fun hasSelection() = selection.isNotEmpty() || selectionTexts.isNotEmpty()

  fun addedTexts(added: List<TextItem>) {
    for (text in added) {
      var at = texts.size
      while (at > 0 && texts[at - 1].id > text.id) at--
      texts.add(at, text)
    }
    if (added.isNotEmpty()) invalidate()
  }

  fun removedTexts(gone: Collection<TextItem>) {
    if (gone.isEmpty()) return
    val ids = gone.mapTo(HashSet()) { it.id }
    texts.removeAll { it.id in ids }
    invalidate()
  }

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
    texts.clear()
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
            drawItem(canvas, item, matrix)
            drawn++
          }
        }
      }
      canvas.restore()
      stats.linesDrawn = drawn
    }
    drawTexts(canvas, texts, 0f, 0f, x0, y0, x1, y1)
    if (hasSelection()) drawSelection(canvas)
    if (lassoOn) canvas.drawPath(lasso, selectPaint)
    if (shapeOn) {
      if (shapeFillOn) canvas.drawPath(shape, shapeFillPaint)
      canvas.drawPath(shape, shapePaint)
    }
    if (eraserRadius > 0f) canvas.drawCircle(eraserX, eraserY, eraserRadius, eraserPaint)
    if (pickOn) drawPick(canvas)
    val ms = (SystemClock.elapsedRealtimeNanos() - start) / 1e6
    stats.drawMs(ms)
    afterNextDraw?.let {
      afterNextDraw = null
      it(ms)
    }
    if (more) postInvalidateOnAnimation()
  }

  private val pickFill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val pickRing = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    color = Color.WHITE
    strokeWidth = 4f * density
    setShadowLayer(3f * density, 0f, 1f * density, Color.argb(110, 0, 0, 0))
  }
  private val pickAim = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    color = Color.argb(200, 40, 40, 40)
    strokeWidth = 1.5f * density
  }

  /** The eyedropper's sample: the colour under the finger in a ring above it, and a small circle where it looks. */
  private fun drawPick(canvas: Canvas) {
    val r = PICK_RADIUS * density
    val cy = max(r + 6f * density, pickY - PICK_ABOVE * density)
    pickFill.color = pickColor
    canvas.drawCircle(pickX, cy, r, pickFill)
    canvas.drawCircle(pickX, cy, r, pickRing)
    canvas.drawCircle(pickX, pickY, 6f * density, pickAim)
  }

  /** The paper's colour at (x, y), page units: the sheet, or the desk round it. */
  fun paperColor(x: Float, y: Float): Int =
    if (x >= 0f && y >= 0f && x <= camera.pageWidth && y <= camera.pageHeight) SHEET else DESK

  /** The selected lines where they are being dragged to, and the dashed box round them. */
  private fun drawSelection(canvas: Canvas) {
    camera.worldToScreen(selectMatrix)
    selectMatrix.preTranslate(selectionDx, selectionDy)
    selectMatrix.preScale(selectionScaleX, selectionScaleY, selectionPivotX, selectionPivotY)
    canvas.save()
    canvas.concat(selectMatrix)
    for (item in selection) drawItem(canvas, item, selectMatrix)
    canvas.restore()
    val s = camera.scale
    canvas.save()
    canvas.scale(
      selectionScaleX,
      selectionScaleY,
      (selectionPivotX + selectionDx) * s - camera.scrollX,
      (selectionPivotY + selectionDy) * s - camera.scrollY,
    )
    drawTexts(canvas, selectionTexts, selectionDx, selectionDy, -Float.MAX_VALUE, -Float.MAX_VALUE, Float.MAX_VALUE, Float.MAX_VALUE)
    canvas.restore()
    if (!selectionScreenBox(selectRect)) return
    canvas.drawRect(selectRect, selectPaint)
    val r = HANDLE_RADIUS * density
    for (k in 0 until 4) {
      val x = if (k == 0 || k == 3) selectRect.left else selectRect.right
      val y = if (k == 0 || k == 1) selectRect.top else selectRect.bottom
      canvas.drawCircle(x, y, r, handleFill)
      canvas.drawCircle(x, y, r, handleEdge)
    }
  }

  /** The selection's dashed box on screen, as it is drawn now (dragged, resized), with its padding. */
  private fun selectionScreenBox(out: RectF): Boolean {
    val b = selectionBox ?: return false
    val x0 = selectionPivotX + (b.left - selectionPivotX) * selectionScaleX
    val x1 = selectionPivotX + (b.right - selectionPivotX) * selectionScaleX
    val y0 = selectionPivotY + (b.top - selectionPivotY) * selectionScaleY
    val y1 = selectionPivotY + (b.bottom - selectionPivotY) * selectionScaleY
    boxNow.set(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))
    val s = camera.scale
    val pad = SELECT_PAD * density
    out.set(
      (boxNow.left + selectionDx) * s - camera.scrollX - pad,
      (boxNow.top + selectionDy) * s - camera.scrollY - pad,
      (boxNow.right + selectionDx) * s - camera.scrollX + pad,
      (boxNow.bottom + selectionDy) * s - camera.scrollY + pad,
    )
    return true
  }

  private val handleRect = RectF()

  /**
   * Which corner handle of the selection is under (x, y), screen pixels: 0 top left, 1 top right,
   * 2 bottom right, 3 bottom left; -1 none. The nearest, within reach of a finger.
   */
  fun handleAt(x: Float, y: Float): Int {
    if (!selectionScreenBox(handleRect)) return -1
    val reach = HANDLE_REACH * density
    var best = -1
    var bestDistance = reach
    for (k in 0 until 4) {
      val hx = if (k == 0 || k == 3) handleRect.left else handleRect.right
      val hy = if (k == 0 || k == 1) handleRect.top else handleRect.bottom
      val d = hypot(x - hx, y - hy)
      if (d <= bestDistance) {
        best = k
        bestDistance = d
      }
    }
    return best
  }

  /**
   * Typed texts on screen, [dx] and [dy] page units away (a drag): a plain one line by line on its
   * baselines, a formatted one as laid out (in page units, so the canvas is scaled to the zoom).
   */
  private fun drawTexts(canvas: Canvas, list: List<TextItem>, dx: Float, dy: Float, x0: Float, y0: Float, x1: Float, y1: Float) {
    if (list.isEmpty()) return
    val s = camera.scale
    for (t in list) {
      if (t.id == hiddenText || !t.overlaps(x0 - dx, y0 - dy, x1 - dx, y1 - dy)) continue
      val rich = t.rich
      if (rich != null) {
        canvas.save()
        canvas.translate((t.x + dx) * s - camera.scrollX, (t.y + dy) * s - camera.scrollY)
        canvas.scale(s, s)
        rich.draw(canvas)
        canvas.restore()
        continue
      }
      textPaint.color = t.color
      textPaint.textSize = t.size * s
      val left = (t.x + dx) * s - camera.scrollX
      for ((i, line) in t.lines.withIndex()) {
        if (line.isEmpty()) continue
        val base = (t.y + dy + t.size * TextItem.BASELINE + i * t.lineHeight) * s - camera.scrollY
        canvas.drawText(line, left, base, textPaint)
      }
    }
  }

  /** Whether (x, y), page units, is on the selection's box, with the padding it is drawn with. */
  fun onSelection(x: Float, y: Float): Boolean {
    val b = selectionBox ?: return false
    val pad = SELECT_PAD * density / camera.scale
    return x >= b.left - pad && x <= b.right + pad && y >= b.top - pad && y <= b.bottom + pad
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
      for (item in chunk.items) drawItem(rc, item, matrix)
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

    /** The lasso and the box round the selection. */
    private val SELECT = Color.parseColor("#2f6fed")

    /** Room between the selected lines and their box (dp); touching inside it drags them. */
    private const val SELECT_PAD = 10f

    /** The corner handles' size (dp), and how far from one (dp) a touch still takes it. */
    private const val HANDLE_RADIUS = 7f
    private const val HANDLE_REACH = 24f

    /** The eyedropper's sample (dp): how big, and how far above the finger, so the finger doesn't hide it. */
    private const val PICK_RADIUS = 26f
    private const val PICK_ABOVE = 64f
  }
}
