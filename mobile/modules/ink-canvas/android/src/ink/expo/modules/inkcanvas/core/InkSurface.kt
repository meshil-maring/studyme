package expo.modules.inkcanvas.core

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.Matrix
import android.os.Build
import android.os.SystemClock
import android.view.MotionEvent
import android.view.Window
import android.widget.FrameLayout
import androidx.input.motionprediction.MotionEventPredictor
import androidx.ink.authoring.InProgressStrokeId
import androidx.ink.authoring.InProgressStrokesFinishedListener
import androidx.ink.authoring.InProgressStrokesView
import androidx.ink.geometry.AffineTransform
import androidx.ink.geometry.ImmutableParallelogram
import androidx.ink.geometry.ImmutableSegment
import androidx.ink.geometry.ImmutableVec
import androidx.ink.geometry.Intersection.intersects
import androidx.ink.rendering.android.canvas.CanvasStrokeRenderer
import androidx.ink.strokes.Stroke
import com.facebook.react.uimanager.events.NativeGestureUtil
import expo.modules.inkcanvas.brushes.InkBrushes
import expo.modules.inkcanvas.model.DraftPage
import expo.modules.inkcanvas.model.DraftStroke
import expo.modules.inkcanvas.model.DraftV3
import expo.modules.inkcanvas.testing.SyntheticInk
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/** What the page tells the app. */
internal interface InkSurfaceListener {
  /** After each finished change: one event per line written (or batch of quick lines), erase, undo... */
  fun strokesChanged(count: Int, added: Int, removed: Int, reason: String)

  /** When undo or redo becomes possible or impossible. */
  fun historyChanged(canUndo: Boolean, canRedo: Boolean)

  /** Measurements, when asked for or when a fill, save or reload is done. */
  fun statsReady(stats: Map<String, Any>)
}

/**
 * The native handwriting page: input, the page and the lines being written.
 *
 * Pen samples never go to JavaScript. A pen or finger writes (a finger only when [penOnly] is
 * off); the pen's eraser end or its button erases; two fingers pinch and pan; with the pan tool,
 * one finger pans. While the pen writes, fingers on the screen (a palm) are ignored, also for a
 * moment after the pen lifts.
 */
@SuppressLint("ViewConstructor", "ClickableViewAccessibility")
internal class InkSurface(context: Context) : FrameLayout(context), InProgressStrokesFinishedListener {
  var listener: InkSurfaceListener? = null

  private val stats = InkStats()
  private val camera = Camera()
  private val doc = PageDocument()
  private val brushes = InkBrushes()
  private val renderer = CanvasStrokeRenderer.create(brushes.textures)
  private val page = PageView(context, camera, renderer, stats)
  private val live = InProgressStrokesView(context)
  private val predictor = MotionEventPredictor.newInstance(this)
  private val screenToWorld = Matrix()
  private val worker = Executors.newSingleThreadExecutor()

  /** A fill, save or reload is going on. */
  private var busy = false
  @Volatile private var lastDraft: String? = null

  // Set from the app (props).
  var tool = TOOL_DRAW
  var brushKind = InkBrushes.FOUNTAIN
  var stockBrushes = false
  var color = Color.BLACK
  var size = 3f
  var opacity = 1f

  /** The eraser's radius, page units. */
  var eraserSize = 12f
  var penOnly = false
  var prediction = true
  private var pageHeightProp = Camera.PAGE_HEIGHT
  private var filledHeight = 0f

  // What the current touch is doing.
  private var mode = IDLE
  private var strokeId: InProgressStrokeId? = null
  private var drawPointer = -1
  private var strokeTool = MotionEvent.TOOL_TYPE_UNKNOWN
  private var strokeStart = 0L
  private var strokeEvents = 0
  private var strokeSamples = 0
  private var lastPenUp = Long.MIN_VALUE / 2
  private var seq = 0L
  private val pending = HashMap<InProgressStrokeId, Pending>()

  private var erasePointer = -1
  private var eraseTool = MotionEvent.TOOL_TYPE_UNKNOWN
  private var eraseX = 0f
  private var eraseY = 0f
  private val erased = ArrayList<InkItem>()

  private var panPointer = -1
  private var panX = 0f
  private var panY = 0f

  private var pinchA = -1
  private var pinchB = -1
  private var pinchX = 0f
  private var pinchY = 0f
  private var pinchSpan = 0f

  private var sentUndo = false
  private var sentRedo = false

  /** A line being written: its pen, and how much input it got. */
  private class Pending(val kind: String, val name: String, val seq: Long) {
    var events = 0
    var samples = 0
  }

  init {
    live.textureBitmapStore = brushes.textures
    live.addFinishedStrokesListener(this)
    addView(page, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    addView(live, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    if (Build.VERSION.SDK_INT >= 29) isForceDarkAllowed = false
  }

  fun setPaper(paper: String) {
    page.paper = paper
  }

  fun setCache(on: Boolean) {
    page.cache = on
  }

  fun setPageHeight(height: Float) {
    pageHeightProp = height
    applyPageHeight()
  }

  private fun applyPageHeight() {
    camera.setPageHeight(min(Camera.MAX_PAGE_HEIGHT, max(pageHeightProp, filledHeight)))
    page.invalidate()
  }

  fun attachFrameStats(window: Window) = stats.attach(window)

  fun release() {
    cancelLine()
    stats.detach()
    worker.shutdownNow()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    camera.setViewSize(w.toFloat(), h.toFloat())
    page.invalidate()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    // Sets up the low-latency drawing now rather than on the first line.
    post {
      try {
        live.eagerInit()
      } catch (_: Throwable) {
      }
    }
  }

  override fun onDetachedFromWindow() {
    cancelLine()
    stats.detach()
    super.onDetachedFromWindow()
  }

  // --- Touch ------------------------------------------------------------------------------

  override fun onInterceptTouchEvent(ev: MotionEvent) = true

  override fun onTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> down(event)
      MotionEvent.ACTION_POINTER_DOWN -> pointerDown(event)
      MotionEvent.ACTION_MOVE -> move(event)
      MotionEvent.ACTION_POINTER_UP -> pointerUp(event)
      MotionEvent.ACTION_UP -> up(event)
      MotionEvent.ACTION_CANCEL -> cancel(event)
    }
    return true
  }

  private fun isPen(type: Int) = type == MotionEvent.TOOL_TYPE_STYLUS || type == MotionEvent.TOOL_TYPE_ERASER

  private fun down(e: MotionEvent) {
    parent?.requestDisallowInterceptTouchEvent(true)
    val i = e.actionIndex
    val type = e.getToolType(i)
    val pen = isPen(type)
    if (pen) stats.stylusSeen = true
    try {
      // Any touch that JavaScript was following is cancelled: this page has it now.
      NativeGestureUtil.notifyNativeGestureStarted(this, e)
    } catch (_: Throwable) {
    }
    if (!pen && e.eventTime - lastPenUp < AFTER_PEN_MS) {
      mode = IGNORE
      return
    }
    val eraser = type == MotionEvent.TOOL_TYPE_ERASER ||
      (pen && (e.buttonState and MotionEvent.BUTTON_STYLUS_PRIMARY) != 0) ||
      tool == TOOL_ERASE
    when {
      tool == TOOL_PAN || (!pen && penOnly) -> startPan(e, i)
      eraser -> startErase(e, i)
      else -> startLine(e, i)
    }
  }

  private fun pointerDown(e: MotionEvent) {
    val type = e.getToolType(e.actionIndex)
    if (type != MotionEvent.TOOL_TYPE_FINGER) return
    when (mode) {
      // A finger was writing and a second one came: it was the start of a pinch.
      DRAW -> if (strokeTool == MotionEvent.TOOL_TYPE_FINGER) {
        val id = strokeId
        if (id != null) {
          if (e.eventTime - strokeStart < PINCH_GRACE_MS) {
            live.cancelStroke(id, e)
            pending.remove(id)
            stats.cancelled++
          } else {
            // A long line is kept.
            countInput(e)
            live.finishStroke(e, drawPointer, id)
            pending[id]?.let {
              it.events = strokeEvents
              it.samples = strokeSamples
            }
          }
        }
        strokeId = null
        startPinch(e)
      }
      ERASE -> if (eraseTool == MotionEvent.TOOL_TYPE_FINGER) {
        endErase()
        startPinch(e)
      }
      PAN -> startPinch(e)
      // While the pen writes (or just after), a finger is a palm.
      else -> Unit
    }
  }

  private fun move(e: MotionEvent) {
    when (mode) {
      DRAW -> {
        val id = strokeId ?: return
        if (e.findPointerIndex(drawPointer) < 0) return
        countInput(e)
        var predicted: MotionEvent? = null
        if (prediction) {
          predictor.record(e)
          predicted = predictor.predict()
        }
        try {
          live.addToStroke(e, drawPointer, id, predicted)
        } catch (_: Throwable) {
        } finally {
          predicted?.recycle()
        }
      }
      ERASE -> {
        val i = e.findPointerIndex(erasePointer)
        if (i < 0) return
        for (h in 0 until e.historySize) eraseTo(e.getHistoricalX(i, h), e.getHistoricalY(i, h))
        eraseTo(e.getX(i), e.getY(i))
        showEraser(e.getX(i), e.getY(i))
      }
      PAN -> {
        val i = e.findPointerIndex(panPointer)
        if (i < 0) return
        val x = e.getX(i)
        val y = e.getY(i)
        camera.panBy(x - panX, y - panY)
        panX = x
        panY = y
        page.invalidate()
      }
      PINCH -> {
        val a = e.findPointerIndex(pinchA)
        val b = e.findPointerIndex(pinchB)
        if (a < 0 || b < 0) return
        val x = (e.getX(a) + e.getX(b)) / 2f
        val y = (e.getY(a) + e.getY(b)) / 2f
        val span = hypot(e.getX(a) - e.getX(b), e.getY(a) - e.getY(b))
        val factor = if (pinchSpan > MIN_SPAN && span > MIN_SPAN) span / pinchSpan else 1f
        camera.pinchBy(x, y, factor, x - pinchX, y - pinchY)
        pinchX = x
        pinchY = y
        pinchSpan = span
        page.invalidate()
      }
    }
  }

  private fun pointerUp(e: MotionEvent) {
    val id = e.getPointerId(e.actionIndex)
    when (mode) {
      DRAW -> if (id == drawPointer) {
        finishLine(e)
        mode = IGNORE
      }
      ERASE -> if (id == erasePointer) {
        endErase()
        mode = IGNORE
      }
      PAN -> if (id == panPointer) {
        endMove()
        mode = IGNORE
      }
      // One finger of a pinch lifts: the other goes on moving the page.
      PINCH -> if (id == pinchA || id == pinchB) {
        val other = if (id == pinchA) pinchB else pinchA
        val i = e.findPointerIndex(other)
        if (i >= 0) {
          panPointer = other
          panX = e.getX(i)
          panY = e.getY(i)
          mode = PAN
        } else {
          endMove()
          mode = IGNORE
        }
      }
    }
  }

  private fun up(e: MotionEvent) {
    when (mode) {
      DRAW -> finishLine(e)
      ERASE -> endErase()
      PAN, PINCH -> endMove()
    }
    mode = IDLE
    stats.activity = InkStats.IDLE
    try {
      NativeGestureUtil.notifyNativeGestureEnded(this, e)
    } catch (_: Throwable) {
    }
  }

  private fun cancel(e: MotionEvent) {
    when (mode) {
      DRAW -> strokeId?.let {
        live.cancelStroke(it, e)
        pending.remove(it)
        stats.cancelled++
      }
      ERASE -> endErase()
      PAN, PINCH -> endMove()
    }
    strokeId = null
    mode = IDLE
    stats.activity = InkStats.IDLE
  }

  private fun countInput(e: MotionEvent) {
    strokeEvents++
    strokeSamples += e.historySize + 1
  }

  // --- Writing ----------------------------------------------------------------------------

  private fun startLine(e: MotionEvent, i: Int) {
    val pointer = e.getPointerId(i)
    val kind = brushKind
    // Each pen's own width for the toolbar's size; a saved line keeps the width it got here.
    val lineWidth = brushes.lineSize(kind, size, stockBrushes)
    val brush = brushes.brush(kind, brushes.lineColor(kind, color, opacity), lineWidth, stockBrushes)
    // Every sample as soon as it comes, not batched once a frame.
    requestUnbufferedDispatch(e)
    if (prediction) predictor.record(e)
    val id = try {
      live.startStroke(
        event = e,
        pointerId = pointer,
        brush = brush,
        motionEventToWorldTransform = camera.screenToWorld(screenToWorld),
      )
    } catch (_: Throwable) {
      mode = IGNORE
      return
    }
    pending[id] = Pending(kind, brushes.savedName(kind, stockBrushes), seq++)
    strokeId = id
    drawPointer = pointer
    strokeTool = e.getToolType(i)
    strokeStart = e.eventTime
    strokeEvents = 1
    strokeSamples = e.historySize + 1
    mode = DRAW
    stats.activity = InkStats.WRITING
  }

  private fun finishLine(e: MotionEvent) {
    val id = strokeId ?: return
    strokeId = null
    countInput(e)
    if (prediction) predictor.record(e)
    // Android 13 and later mark a touch that turned out to be a palm as cancelled.
    val cancelled = Build.VERSION.SDK_INT >= 33 && (e.flags and MotionEvent.FLAG_CANCELED) != 0
    if (cancelled) {
      live.cancelStroke(id, e)
      pending.remove(id)
      stats.cancelled++
    } else {
      live.finishStroke(e, drawPointer, id)
      pending[id]?.let {
        it.events = strokeEvents
        it.samples = strokeSamples
      }
    }
    if (isPen(strokeTool)) lastPenUp = e.eventTime
  }

  private fun cancelLine() {
    strokeId?.let {
      try {
        live.cancelStroke(it, null)
      } catch (_: Throwable) {
      }
      pending.remove(it)
    }
    strokeId = null
    mode = IDLE
  }

  /** Finished lines move from the live layer to the page, in the same frame. */
  override fun onStrokesFinished(strokes: Map<InProgressStrokeId, Stroke>) {
    if (strokes.isEmpty()) return
    val ordered = strokes.entries
      .map { (id, stroke) -> Triple(id, stroke, pending.remove(id)) }
      .sortedBy { it.third?.seq ?: Long.MAX_VALUE }
    val added = ArrayList<InkItem>(ordered.size)
    for ((_, stroke, p) in ordered) {
      val kind = p?.kind ?: brushKind
      added.add(InkItem(doc.newId(), stroke, kind, p?.name ?: brushes.savedName(kind, stockBrushes), kind == InkBrushes.HIGHLIGHTER))
      stats.strokeEnded(p?.events ?: 0, p?.samples ?: 0, stroke.inputs.size)
    }
    doc.add(added)
    page.added(added)
    live.removeFinishedStrokes(strokes.keys)
    changed(added.size, 0, "draw")
  }

  // --- Erasing ----------------------------------------------------------------------------

  private fun startErase(e: MotionEvent, i: Int) {
    requestUnbufferedDispatch(e)
    erasePointer = e.getPointerId(i)
    eraseTool = e.getToolType(i)
    eraseX = camera.toWorldX(e.getX(i))
    eraseY = camera.toWorldY(e.getY(i))
    erased.clear()
    mode = ERASE
    stats.activity = InkStats.WRITING
    eraseAlong(eraseX, eraseY, eraseX, eraseY)
    showEraser(e.getX(i), e.getY(i))
  }

  private fun eraseTo(screenX: Float, screenY: Float) {
    val x = camera.toWorldX(screenX)
    val y = camera.toWorldY(screenY)
    eraseAlong(eraseX, eraseY, x, y)
    eraseX = x
    eraseY = y
  }

  /** Takes off every line the eraser touches between two points (page units). */
  private fun eraseAlong(x0: Float, y0: Float, x1: Float, y1: Float) {
    val r = eraserSize
    val minX = min(x0, x1) - r
    val minY = min(y0, y1) - r
    val maxX = max(x0, x1) + r
    val maxY = max(y0, y1) + r
    val end = if (abs(x1 - x0) < 0.01f && abs(y1 - y0) < 0.01f) ImmutableVec(x0 + 0.01f, y0) else ImmutableVec(x1, y1)
    val area = ImmutableParallelogram.fromSegmentAndPadding(ImmutableSegment(ImmutableVec(x0, y0), end), r)
    var gone: ArrayList<InkItem>? = null
    for (item in doc.items) {
      if (!item.overlaps(minX, minY, maxX, maxY)) continue
      if (item.stroke.shape.intersects(area, AffineTransform.IDENTITY)) {
        if (gone == null) gone = ArrayList()
        gone.add(item)
      }
    }
    if (gone == null) return
    doc.takeOff(gone)
    page.removed(gone)
    erased.addAll(gone)
  }

  private fun endErase() {
    hideEraser()
    if (erased.isEmpty()) return
    doc.rememberRemoved(erased)
    val n = erased.size
    erased.clear()
    changed(0, n, "erase")
  }

  private fun showEraser(x: Float, y: Float) {
    page.eraserX = x
    page.eraserY = y
    page.eraserRadius = eraserSize * camera.scale
    page.invalidate()
  }

  private fun hideEraser() {
    if (page.eraserRadius == 0f) return
    page.eraserRadius = 0f
    page.invalidate()
  }

  // --- Moving the page --------------------------------------------------------------------

  private fun startPan(e: MotionEvent, i: Int) {
    panPointer = e.getPointerId(i)
    panX = e.getX(i)
    panY = e.getY(i)
    mode = PAN
    camera.moving = true
    stats.activity = InkStats.MOVING
  }

  private fun startPinch(e: MotionEvent) {
    var a = -1
    var b = -1
    for (k in 0 until e.pointerCount) {
      if (e.getToolType(k) != MotionEvent.TOOL_TYPE_FINGER) continue
      if (a < 0) a = e.getPointerId(k) else if (b < 0) b = e.getPointerId(k)
    }
    if (a < 0 || b < 0) {
      mode = IGNORE
      return
    }
    pinchA = a
    pinchB = b
    val ia = e.findPointerIndex(a)
    val ib = e.findPointerIndex(b)
    pinchX = (e.getX(ia) + e.getX(ib)) / 2f
    pinchY = (e.getY(ia) + e.getY(ib)) / 2f
    pinchSpan = hypot(e.getX(ia) - e.getX(ib), e.getY(ia) - e.getY(ib))
    mode = PINCH
    camera.moving = true
    stats.activity = InkStats.MOVING
    hideEraser()
  }

  private fun endMove() {
    camera.moving = false
    // Records the lines again at the new zoom.
    page.invalidate()
  }

  // --- Commands from the app --------------------------------------------------------------

  fun undo() {
    if (busy) return
    val change = doc.undo() ?: return
    show(change)
    changed(change.added.size, change.removed.size, "undo")
  }

  fun redo() {
    if (busy) return
    val change = doc.redo() ?: return
    show(change)
    changed(change.added.size, change.removed.size, "redo")
  }

  fun clear() {
    if (busy) return
    val change = doc.clear()
    if (change.removed.isEmpty()) return
    page.clearAll()
    changed(0, change.removed.size, "clear")
  }

  private fun show(change: PageChange) {
    if (change.removed.isNotEmpty()) page.removed(change.removed)
    if (change.added.isNotEmpty()) page.added(change.added)
  }

  private fun changed(added: Int, removed: Int, reason: String) {
    listener?.strokesChanged(doc.items.size, added, removed, reason)
    val u = doc.canUndo
    val r = doc.canRedo
    if (u != sentUndo || r != sentRedo) {
      sentUndo = u
      sentRedo = r
      listener?.historyChanged(u, r)
    }
  }

  fun requestStats() {
    var points = 0L
    for (item in doc.items) points += item.stroke.inputs.size
    val extra = HashMap<String, Any>()
    extra["brushSavedBytes"] = HashMap<String, Any>(brushes.savedSizes)
    brushes.savedError?.let { extra["brushError"] = it }
    extra["cache"] = page.cache && Build.VERSION.SDK_INT >= 29
    extra["prediction"] = prediction
    listener?.statsReady(stats.toMap(doc.items.size, points, page.chunkCount, camera.pageHeight, camera.zoom) + extra)
  }

  fun resetStats() = stats.reset()

  /** Adds [count] test lines (one undoable step) and reports how long that took. */
  fun fill(count: Int) {
    if (busy) return
    busy = true
    val n = count.coerceIn(1, 20000)
    val height = SyntheticInk.heightFor(n, Camera.MAX_PAGE_HEIGHT)
    val stock = stockBrushes
    val cm = cmPerUnit()
    val seed = 42L + doc.items.size
    val start = SystemClock.elapsedRealtime()
    inBackground {
      try {
        val t0 = SystemClock.elapsedRealtimeNanos()
        val drafts = SyntheticInk.strokes(n, height, seed, 1)
        val t1 = SystemClock.elapsedRealtimeNanos()
        val built = buildStrokes(drafts, stock, cm)
        val t2 = SystemClock.elapsedRealtimeNanos()
        post {
          filledHeight = max(filledHeight, height)
          applyPageHeight()
          show("fill", drafts, built, start, mapOf("makeMs" to ms(t1 - t0), "shapeMs" to ms(t2 - t1)), replace = false)
        }
      } catch (t: Throwable) {
        post { failed("fill", t) }
      }
    }
  }

  /** Writes the page in the draft v3 format (kept here, not saved) and reports sizes and times. */
  fun exportDraft() {
    if (busy) return
    busy = true
    val items = ArrayList(doc.items)
    val paper = page.paper
    val width = camera.pageWidth
    val height = camera.pageHeight
    inBackground {
      try {
        val t0 = SystemClock.elapsedRealtimeNanos()
        val drafts = items.map { InkBridge.toDraft(it) }
        val t1 = SystemClock.elapsedRealtimeNanos()
        val json = DraftV3.encode(DraftPage(width, height, paper, drafts))
        val t2 = SystemClock.elapsedRealtimeNanos()
        val back = DraftV3.decode(json)
        val t3 = SystemClock.elapsedRealtimeNanos()
        val v1 = DraftV3.v1Length(drafts) { it.brush.startsWith("highlighter") }
        var inkBytes = 0L
        var inkText = 0L
        for (item in items) {
          val b = InkBridge.inkBytes(item)
          inkBytes += b
          inkText += 4L * ((b + 2) / 3)
        }
        val points = drafts.sumOf { it.x.size.toLong() }
        val same = back.strokes.size == drafts.size && back.strokes.sumOf { it.x.size.toLong() } == points
        lastDraft = json
        val result = mapOf(
          "kind" to "export",
          "lines" to drafts.size,
          "points" to points.toDouble(),
          "v3Chars" to json.length.toDouble(),
          "v1Chars" to v1.toDouble(),
          "inkBytes" to inkBytes.toDouble(),
          "inkBase64Chars" to inkText.toDouble(),
          "overPageLimit" to (json.length > MAX_INK_LENGTH),
          "readMs" to ms(t1 - t0),
          "encodeMs" to ms(t2 - t1),
          "decodeMs" to ms(t3 - t2),
          "roundTrip" to same,
        )
        post {
          busy = false
          listener?.statsReady(result)
        }
      } catch (t: Throwable) {
        post { failed("export", t) }
      }
    }
  }

  /** Opens the last saved draft again, as opening a note would: read, shapes, first frame. */
  fun reloadDraft() {
    if (busy) return
    val json = lastDraft
    if (json == null) {
      listener?.statsReady(mapOf("kind" to "error", "action" to "reload", "message" to "Save a draft first."))
      return
    }
    busy = true
    val stock = stockBrushes
    val cm = cmPerUnit()
    val start = SystemClock.elapsedRealtime()
    inBackground {
      try {
        val t0 = SystemClock.elapsedRealtimeNanos()
        val draft = DraftV3.decode(json)
        val t1 = SystemClock.elapsedRealtimeNanos()
        val built = buildStrokes(draft.strokes, stock, cm)
        val t2 = SystemClock.elapsedRealtimeNanos()
        post {
          filledHeight = draft.height
          applyPageHeight()
          show("reload", draft.strokes, built, start, mapOf("parseMs" to ms(t1 - t0), "shapeMs" to ms(t2 - t1)), replace = true)
        }
      } catch (t: Throwable) {
        post { failed("reload", t) }
      }
    }
  }

  /** Puts built lines on the page and reports, once the first frame with them is drawn. */
  private fun show(kind: String, drafts: List<DraftStroke>, built: List<Stroke>, start: Long, times: Map<String, Any>, replace: Boolean) {
    val t0 = SystemClock.elapsedRealtimeNanos()
    val items = built.mapIndexed { i, stroke ->
      val k = brushes.kindOf(drafts[i].brush)
      InkItem(doc.newId(), stroke, k, drafts[i].brush, k == InkBrushes.HIGHLIGHTER)
    }
    if (replace) {
      cancelLine()
      doc.replaceAll(items)
      page.clearAll()
    } else {
      doc.add(items)
    }
    page.added(items)
    val addMs = ms(SystemClock.elapsedRealtimeNanos() - t0)
    val points = drafts.sumOf { it.x.size.toLong() }
    page.afterNextDraw = { drawMs ->
      busy = false
      listener?.statsReady(
        times + mapOf(
          "kind" to kind,
          "lines" to items.size,
          "points" to points.toDouble(),
          "threads" to THREADS,
          "addMs" to addMs,
          "firstDrawMs" to InkStats.round(drawMs),
          "totalMs" to (SystemClock.elapsedRealtime() - start).toDouble(),
        ),
      )
      changed(items.size, 0, kind)
    }
    page.invalidate()
  }

  private fun failed(action: String, t: Throwable) {
    busy = false
    listener?.statsReady(mapOf("kind" to "error", "action" to action, "message" to (t.message ?: t.javaClass.simpleName)))
  }

  /** Runs [block] on the worker; if the page is already gone, nothing runs. */
  private fun inBackground(block: () -> Unit) {
    try {
      worker.execute(block)
    } catch (_: java.util.concurrent.RejectedExecutionException) {
      busy = false
    }
  }

  /** Works out the lines' shapes on a few threads at once (the slow part of opening a page). */
  private fun buildStrokes(drafts: List<DraftStroke>, stock: Boolean, cm: Float): List<Stroke> {
    if (drafts.isEmpty()) return emptyList()
    val pool = Executors.newFixedThreadPool(THREADS)
    try {
      val per = (drafts.size + THREADS - 1) / THREADS
      val parts = (0 until THREADS).map { k ->
        val from = min(drafts.size, k * per)
        val to = min(drafts.size, (k + 1) * per)
        pool.submit<List<Stroke>> { drafts.subList(from, to).map { InkBridge.toStroke(it, brushes, stock, cm) } }
      }
      return parts.flatMap { it.get() }
    } finally {
      pool.shutdown()
    }
  }

  /** How long one page unit is on this screen at zoom 1, in cm. */
  private fun cmPerUnit(): Float {
    val dpi = resources.displayMetrics.xdpi
    val pxPerUnit = if (width > 0) width / camera.pageWidth else 1f
    return if (dpi > 0f) pxPerUnit * 2.54f / dpi else 0f
  }

  private fun ms(nanos: Long): Double = InkStats.round(nanos / 1e6)

  companion object {
    const val TOOL_DRAW = "draw"
    const val TOOL_ERASE = "erase"
    const val TOOL_PAN = "pan"

    private const val IDLE = 0
    private const val DRAW = 1
    private const val ERASE = 2
    private const val PAN = 3
    private const val PINCH = 4

    /** The rest of a touch is ignored (a palm, or fingers left after the line ended). */
    private const val IGNORE = 5

    /** As in mobile/src/components/notes/ink-input.ts. */
    private const val AFTER_PEN_MS = 300L

    /** A finger line this young is dropped when a second finger comes (it was a pinch). */
    private const val PINCH_GRACE_MS = 250L

    private const val MIN_SPAN = 10f

    /** As MAX_INK_LENGTH in mobile/src/lib/ink.ts: the most one page may hold today. */
    private const val MAX_INK_LENGTH = 400_000

    private val THREADS = max(1, min(4, Runtime.getRuntime().availableProcessors() - 1))
  }
}
