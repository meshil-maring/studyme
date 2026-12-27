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
import expo.modules.inkcanvas.model.DraftText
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

  /**
   * When the selection changes or is restyled: how many things are selected ("count", 0: none; a
   * shape counts once), the colour of the first ("color", "#rrggbb"; "" with nothing selected),
   * and its shapes: how many ("shapes"), how many can be filled ("fillable") or have corners
   * ("cornered"), the first one's fill ("fill", "#rrggbb", "" for none, and "fillOpacity") and how
   * round its corners are ("corner", 0 to 1).
   */
  fun selectionChanged(info: Map<String, Any>)

  /** The eyedropper lifted: the colour under it ("color", "#rrggbb", and "opacity", 0 to 1). */
  fun colorPicked(pick: Map<String, Any>)

  /**
   * A tap with the text tool: where (page units), the text there if any (see [TextItem.toMap]),
   * how many texts the page has, and where the page is on screen (see [InkSurface.cameraMap]).
   */
  fun textTapped(tap: Map<String, Any>)

  /** While a text is being typed in: the page moved or zoomed, so the typing box must follow. */
  fun cameraChanged(camera: Map<String, Any>)

  /**
   * With [InkSurface.pageEvents] on, a moment after the page changed: the whole page in the app's
   * format (see [InkV1]), for the note to save, and the number the page was opened with (see
   * [InkSurface.loadPage]), so a page sent after another was opened is told apart. Not after loadPage.
   */
  fun pageChanged(json: String, seq: Int)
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
    set(value) {
      // A tool that writes, erases, types or moves the page: the selection goes back onto the page.
      // The lasso and the shape tool work on it, and the eyedropper picks a colour for it.
      if (value != TOOL_SELECT && value != TOOL_SHAPE && value != TOOL_PICK) deselect()
      if (field == TOOL_PICK && value != TOOL_PICK) endPick(null)
      field = value
    }
  var brushKind = InkBrushes.FOUNTAIN
  var stockBrushes = false
  var color = Color.BLACK
  var size = 3f
  var opacity = 1f

  /** What the shape tool draws: one of [InkShapes]' kinds. */
  var shape = InkShapes.RECTANGLE

  /** The colour (ARGB) a new closed shape (not a line or an arrow) is filled with; null: not filled. */
  var shapeFill: Int? = null

  private fun shapeFillNow(): Int? = if (InkShapes.closed(shape)) shapeFill else null

  /** The eraser's radius, page units. */
  var eraserSize = 12f
  var penOnly = false
  var prediction = true

  /** Tell the app the whole page after each change ([InkSurfaceListener.pageChanged]): a note's page. */
  var pageEvents = false
    set(value) {
      field = value
      if (!value) {
        reportSeq++
        removeCallbacks(reportSoon)
      }
    }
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

  // A touch with the text tool: a tap opens a text there, a drag moves the page.
  private var textTap = false
  private var textDownX = 0f
  private var textDownY = 0f
  private var textDownTime = 0L
  private var textFarthest = 0f

  /** A text is being typed in (in React Native's typing box, over the page). */
  private var textEditing = false

  private var pinchA = -1
  private var pinchB = -1
  private var pinchX = 0f
  private var pinchY = 0f
  private var pinchSpan = 0f

  // The lasso: the loop being drawn (page units), or the drag of the selection.
  private var selectPointer = -1
  private var selectTool = MotionEvent.TOOL_TYPE_UNKNOWN
  private var selectDownX = 0f
  private var selectDownY = 0f
  private var selectFarthest = 0f
  private var dragFromX = 0f
  private var dragFromY = 0f

  // A corner handle of the selection being dragged: the corner opposite stays put (page units).
  private var resizeAnchorX = 0f
  private var resizeAnchorY = 0f
  private var resizeCornerX = 0f
  private var resizeCornerY = 0f
  private var resizeTouchX = 0f
  private var resizeTouchY = 0f
  private var loop = FloatArray(256)
  private var loopSize = 0

  // The shape being dragged out: its corners (page units) and the touch drawing it.
  private var shapePointer = -1
  private var shapeTool = MotionEvent.TOOL_TYPE_UNKNOWN
  private var shapeX0 = 0f
  private var shapeY0 = 0f
  private var shapeX1 = 0f
  private var shapeY1 = 0f
  private var shapeDownX = 0f
  private var shapeDownY = 0f
  private var shapeFarthest = 0f
  private var shapeStart = 0L
  private var shapeLastX = 0f
  private var shapeLastY = 0f

  /** A second finger is down while a finger drags out a shape: it comes out even (see InkShapes.even). */
  private var evenPointer = -1

  /** The eyedropper's touch. */
  private var pickPointer = -1

  /** Changes to the look of one selection (its fill, its corners) are one step to undo: this marks them. */
  private var styleSession = Any()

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
    // The keyboard coming up makes the page shorter.
    tellCamera()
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
      // The eyedropper takes any touch, a finger too when only the pen writes.
      tool == TOOL_PICK -> startPick(e, i)
      // With the text tool a finger taps too, also when only the pen writes.
      tool == TOOL_TEXT && type != MotionEvent.TOOL_TYPE_ERASER -> startTextTouch(e, i)
      tool == TOOL_PAN || (!pen && penOnly) -> startPan(e, i)
      eraser -> startErase(e, i)
      tool == TOOL_SELECT -> startSelect(e, i)
      tool == TOOL_SHAPE -> startShape(e, i)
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
      // A finger drawing a loop or dragging the selection, and a second one came: a pinch.
      LASSO, DRAG, RESIZE -> if (selectTool == MotionEvent.TOOL_TYPE_FINGER) {
        cancelSelectGesture()
        startPinch(e)
      }
      // A finger dragging out a shape, and a second one came. Both at once: a pinch, no shape.
      // Once the shape is being drawn: while the second finger stays, the shape comes out even.
      SHAPE -> if (shapeTool == MotionEvent.TOOL_TYPE_FINGER) {
        val moved = shapeFarthest >= TAP_SLOP * resources.displayMetrics.density
        if (!moved && e.eventTime - shapeStart < PINCH_GRACE_MS) {
          cancelShape()
          startPinch(e)
        } else if (evenPointer < 0) {
          evenPointer = e.getPointerId(e.actionIndex)
          shapeTo(shapeLastX, shapeLastY)
        }
      }
      PICK -> {
        endPick(null)
        startPinch(e)
      }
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
        if (textTap) textFarthest = max(textFarthest, hypot(x - textDownX, y - textDownY))
        camera.panBy(x - panX, y - panY)
        panX = x
        panY = y
        page.invalidate()
        tellCamera()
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
        tellCamera()
      }
      LASSO -> {
        val i = e.findPointerIndex(selectPointer)
        if (i < 0) return
        for (h in 0 until e.historySize) loopTo(e.getHistoricalX(i, h), e.getHistoricalY(i, h))
        loopTo(e.getX(i), e.getY(i))
        page.invalidate()
      }
      DRAG -> {
        val i = e.findPointerIndex(selectPointer)
        if (i < 0) return
        noteFarthest(e.getX(i), e.getY(i))
        page.selectionDx = camera.toWorldX(e.getX(i)) - dragFromX
        page.selectionDy = camera.toWorldY(e.getY(i)) - dragFromY
        page.invalidate()
      }
      SHAPE -> {
        val i = e.findPointerIndex(shapePointer)
        if (i < 0) return
        shapeTo(e.getX(i), e.getY(i))
      }
      RESIZE -> {
        val i = e.findPointerIndex(selectPointer)
        if (i < 0) return
        noteFarthest(e.getX(i), e.getY(i))
        resizeTo(camera.toWorldX(e.getX(i)), camera.toWorldY(e.getY(i)))
      }
      PICK -> {
        val i = e.findPointerIndex(pickPointer)
        if (i < 0) return
        pickAt(e.getX(i), e.getY(i))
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
      LASSO, DRAG -> if (id == selectPointer) {
        endSelect(e)
        mode = IGNORE
      }
      RESIZE -> if (id == selectPointer) {
        endResize()
        mode = IGNORE
      }
      SHAPE -> if (id == shapePointer) {
        endShape(e)
        mode = IGNORE
      } else if (id == evenPointer) {
        // The second finger lifted: the shape follows the finger freely again.
        evenPointer = -1
        shapeTo(shapeLastX, shapeLastY)
      }
      PICK -> if (id == pickPointer) {
        val i = e.findPointerIndex(pickPointer)
        endPick(if (i >= 0) e.getX(i) to e.getY(i) else null)
        mode = IGNORE
      }
      PAN -> if (id == panPointer) {
        endMove()
        endTextTouch(e)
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
      PAN, PINCH -> {
        endMove()
        if (mode == PAN) endTextTouch(e)
      }
      LASSO, DRAG -> endSelect(e)
      RESIZE -> endResize()
      SHAPE -> endShape(e)
      PICK -> endPick(e.getX(e.actionIndex) to e.getY(e.actionIndex))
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
      LASSO, DRAG, RESIZE -> cancelSelectGesture()
      SHAPE -> cancelShape()
      PICK -> endPick(null)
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
    // The pen's eraser end works with the lasso too; the selection goes back onto the page first.
    deselect()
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
    // A shape goes whole: an arrow's head with its shaft.
    val groups = gone.mapNotNullTo(HashSet()) { it.shape?.group }
    if (groups.isNotEmpty()) {
      val taken = gone.mapTo(HashSet()) { it.id }
      for (item in doc.items) if (item.shape?.group in groups && item.id !in taken) gone.add(item)
    }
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

  // --- Selecting --------------------------------------------------------------------------

  /** A touch with the lasso: on the selection it drags it; elsewhere it draws a loop (or taps a line). */
  private fun startSelect(e: MotionEvent, i: Int) {
    if (busy) {
      mode = IGNORE
      return
    }
    requestUnbufferedDispatch(e)
    selectPointer = e.getPointerId(i)
    selectTool = e.getToolType(i)
    selectDownX = e.getX(i)
    selectDownY = e.getY(i)
    selectFarthest = 0f
    val x = camera.toWorldX(selectDownX)
    val y = camera.toWorldY(selectDownY)
    stats.activity = InkStats.WRITING
    if (page.hasSelection() && startResize(page.handleAt(selectDownX, selectDownY))) return
    if (page.hasSelection() && page.onSelection(x, y)) {
      dragFromX = x
      dragFromY = y
      mode = DRAG
      return
    }
    loopSize = 0
    page.lasso.reset()
    page.lasso.moveTo(selectDownX, selectDownY)
    page.lassoOn = true
    addLoopPoint(x, y)
    mode = LASSO
    page.invalidate()
  }

  private fun loopTo(screenX: Float, screenY: Float) {
    noteFarthest(screenX, screenY)
    page.lasso.lineTo(screenX, screenY)
    addLoopPoint(camera.toWorldX(screenX), camera.toWorldY(screenY))
  }

  private fun addLoopPoint(x: Float, y: Float) {
    if (loopSize + 2 > loop.size) loop = loop.copyOf(loop.size * 2)
    loop[loopSize++] = x
    loop[loopSize++] = y
  }

  private fun noteFarthest(screenX: Float, screenY: Float) {
    selectFarthest = max(selectFarthest, hypot(screenX - selectDownX, screenY - selectDownY))
  }

  /** The touch lifted: selects what the loop went round (or the line tapped), or ends the drag. */
  private fun endSelect(e: MotionEvent) {
    val tapped = selectFarthest < TAP_SLOP * resources.displayMetrics.density
    if (mode == DRAG) {
      val dx = page.selectionDx
      val dy = page.selectionDy
      if (tapped || (abs(dx) < 0.01f && abs(dy) < 0.01f)) {
        page.selectionDx = 0f
        page.selectionDy = 0f
        page.invalidate()
      } else {
        moveSelection(dx, dy)
      }
      return
    }
    page.lassoOn = false
    page.lasso.reset()
    if (tapped) {
      val x = camera.toWorldX(selectDownX)
      val y = camera.toWorldY(selectDownY)
      // Texts are drawn over the lines, so a tap picks a text first.
      val text = textAt(x, y)
      if (text != null) {
        select(emptyList(), listOf(text))
      } else {
        select(lineAt(x, y)?.let { listOf(it) } ?: emptyList())
      }
    } else {
      select(linesInLoop(), textsInLoop())
    }
  }

  /** A second finger came, or the touch was taken away: no selection change, no move. */
  private fun cancelSelectGesture() {
    page.lassoOn = false
    page.lasso.reset()
    page.selectionDx = 0f
    page.selectionDy = 0f
    page.selectionScaleX = 1f
    page.selectionScaleY = 1f
    page.invalidate()
  }

  // --- Resizing the selection ------------------------------------------------------------

  /** A touch on corner handle [corner] (0 top left, clockwise; -1: none) starts resizing. */
  private fun startResize(corner: Int): Boolean {
    val b = page.selectionBox ?: return false
    if (corner < 0) return false
    val left = corner == 0 || corner == 3
    val top = corner == 0 || corner == 1
    resizeAnchorX = if (left) b.right else b.left
    resizeAnchorY = if (top) b.bottom else b.top
    resizeCornerX = if (left) b.left else b.right
    resizeCornerY = if (top) b.top else b.bottom
    resizeTouchX = camera.toWorldX(selectDownX)
    resizeTouchY = camera.toWorldY(selectDownY)
    page.selectionPivotX = resizeAnchorX
    page.selectionPivotY = resizeAnchorY
    mode = RESIZE
    stats.activity = InkStats.WRITING
    return true
  }

  /** The handle went to (x, y), page units: the selection is drawn that much bigger or smaller. */
  private fun resizeTo(x: Float, y: Float) {
    var sx = scaleFor(resizeCornerX - resizeAnchorX, resizeCornerX + x - resizeTouchX - resizeAnchorX)
    var sy = scaleFor(resizeCornerY - resizeAnchorY, resizeCornerY + y - resizeTouchY - resizeAnchorY)
    // Only texts: they keep their shape.
    if (page.selection.isEmpty()) {
      val k = max(sx, sy)
      sx = k
      sy = k
    }
    page.selectionScaleX = sx
    page.selectionScaleY = sy
    page.invalidate()
  }

  /** How many times as big a side from the anchor becomes: never turned over, nor smaller than a little. */
  private fun scaleFor(was: Float, now: Float): Float {
    // A flat side (a straight line along it) isn't stretched across.
    if (abs(was) < 1f) return 1f
    return max(now / was, MIN_SIDE / abs(was)).coerceAtMost(MAX_SCALE)
  }

  /** The handle lifted: the selection is made its new size (one step to undo). */
  private fun endResize() {
    val sx = page.selectionScaleX
    val sy = page.selectionScaleY
    if (abs(sx - 1f) < 0.005f && abs(sy - 1f) < 0.005f) {
      cancelSelectGesture()
      return
    }
    resizeSelection(page.selectionPivotX, page.selectionPivotY, sx, sy)
  }

  /** Makes the selection [sx] and [sy] times as big from ([ox], [oy]); its lines keep their place in the drawing order. */
  private fun resizeSelection(ox: Float, oy: Float, sx: Float, sy: Float) {
    val items = page.selection
    val texts = page.selectionTexts
    busy = true
    inBackground {
      try {
        // A shape is drawn again at its new size, so its corners stay round and its arrowhead its size.
        val resized = items.map { item ->
          val info = item.shape?.scaled(ox, oy, sx, sy)
          val stroke = info?.let { shapeStroke(it, item.stroke) } ?: InkBridge.scaled(item.stroke, ox, oy, sx, sy)
          item.with(stroke, info)
        }
        val resizedTexts = texts.map { it.scaled(ox, oy, sx, sy) }
        post {
          busy = false
          doc.swap(items, resized, texts, resizedTexts)
          if (page.selection === items && page.selectionTexts === texts) {
            page.select(resized, resizedTexts)
          } else {
            page.removed(items)
            page.added(resized)
            page.removedTexts(texts)
            page.addedTexts(resizedTexts)
          }
          changed(resized.size + resizedTexts.size, items.size + texts.size, "resize")
        }
      } catch (t: Throwable) {
        post {
          busy = false
          cancelSelectGesture()
          failed("resize", t)
        }
      }
    }
  }

  /** The lines with at least half their points inside the loop, as on today's page (strokesInLasso). */
  private fun linesInLoop(): List<InkItem> {
    if (loopSize < 6) return emptyList()
    var minX = Float.MAX_VALUE
    var minY = Float.MAX_VALUE
    var maxX = -Float.MAX_VALUE
    var maxY = -Float.MAX_VALUE
    for (k in 0 until loopSize step 2) {
      minX = min(minX, loop[k])
      maxX = max(maxX, loop[k])
      minY = min(minY, loop[k + 1])
      maxY = max(maxY, loop[k + 1])
    }
    val input = androidx.ink.strokes.StrokeInput()
    val picked = ArrayList<InkItem>()
    for (item in doc.items) {
      if (!item.overlaps(minX, minY, maxX, maxY)) continue
      val inputs = item.stroke.inputs
      val n = inputs.size
      if (n == 0) continue
      var inside = 0
      for (i in 0 until n) {
        inputs.populate(i, input)
        if (insideLoop(input.x, input.y)) inside++
      }
      if (inside > 0 && inside * 2 >= n) picked.add(item)
    }
    return picked
  }

  /** The texts whose middle is inside the loop, as on today's page (textsInLasso). */
  private fun textsInLoop(): List<TextItem> {
    if (loopSize < 6) return emptyList()
    return doc.texts.filter { insideLoop((it.x + it.right) / 2f, (it.y + it.bottom) / 2f) }
  }

  /** Whether (x, y) is inside the loop (closed by itself): even-odd crossings. */
  private fun insideLoop(x: Float, y: Float): Boolean {
    var inside = false
    val n = loopSize / 2
    var j = n - 1
    for (i in 0 until n) {
      val xi = loop[2 * i]
      val yi = loop[2 * i + 1]
      val xj = loop[2 * j]
      val yj = loop[2 * j + 1]
      if ((yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside
      j = i
    }
    return inside
  }

  /**
   * The line under a tap (page units), or the filled shape it is inside: as they are drawn, the
   * newest on top, ink over highlighter. With [shapesOnly], only lines drawn with the shape tool.
   */
  private fun lineAt(x: Float, y: Float, shapesOnly: Boolean = false): InkItem? {
    val r = TAP_REACH * resources.displayMetrics.density / camera.scale
    val area = ImmutableParallelogram.fromSegmentAndPadding(ImmutableSegment(ImmutableVec(x, y), ImmutableVec(x + 0.01f, y)), r)
    for (highlighter in listOf(false, true)) {
      for (k in doc.items.indices.reversed()) {
        val item = doc.items[k]
        if (item.highlighter != highlighter || (shapesOnly && item.shape == null) || !item.overlaps(x - r, y - r, x + r, y + r)) continue
        if (item.stroke.shape.intersects(area, AffineTransform.IDENTITY) || item.insideFill(x, y)) return item
      }
    }
    return null
  }

  /**
   * Makes [items] and [texts] the selection: they come off the page's pictures and are drawn over
   * it. A shape is selected whole (an arrow's head with its shaft).
   */
  private fun select(items: List<InkItem>, texts: List<TextItem> = emptyList()) {
    deselect(tell = false)
    val all = withWholeShapes(items)
    if (all.isNotEmpty() || texts.isNotEmpty()) {
      page.removed(all)
      page.removedTexts(texts)
      page.select(all, texts)
    }
    styleSession = Any()
    tellSelection()
  }

  /** [items] and the other lines of the shapes among them. */
  private fun withWholeShapes(items: List<InkItem>): List<InkItem> {
    val groups = items.mapNotNullTo(HashSet()) { it.shape?.group }
    if (groups.isEmpty()) return items
    val have = items.mapTo(HashSet()) { it.id }
    val more = doc.items.filter { it.shape?.group in groups && it.id !in have }
    return if (more.isEmpty()) items else items + more
  }

  /** Tells the app what is selected now (see [InkSurfaceListener.selectionChanged]). */
  private fun tellSelection() {
    val items = page.selection
    val texts = page.selectionTexts
    val groups = HashSet<Long>()
    var lines = 0
    var fillable: ShapeInfo? = null
    var fillables = 0
    var cornered: ShapeInfo? = null
    var corners = 0
    for (item in items) {
      val s = item.shape
      if (s == null) {
        lines++
        continue
      }
      groups.add(s.group)
      if (s.fillable) {
        fillables++
        if (fillable == null) fillable = s
      }
      if (s.cornered) {
        corners++
        if (cornered == null) cornered = s
      }
    }
    val fill = fillable?.fill
    val color = items.firstOrNull()?.stroke?.brush?.colorIntArgb ?: texts.firstOrNull()?.color
    listener?.selectionChanged(
      mapOf(
        // What the person sees: a shape is one thing, however many lines it has.
        "count" to lines + groups.size + texts.size,
        "color" to (color?.let { TextItem.hex(it) } ?: ""),
        "shapes" to groups.size,
        "fillable" to fillables,
        "cornered" to corners,
        "fill" to (fill?.let { TextItem.hex(it) } ?: ""),
        "fillOpacity" to (if (fill != null) Color.alpha(fill) / 255.0 else 0.0),
        "corner" to (cornered?.corner?.toDouble() ?: 0.0),
      ),
    )
  }

  /** The selected lines go back onto the page, unchanged. */
  fun deselect() = deselect(tell = true)

  private fun deselect(tell: Boolean) {
    if (!page.hasSelection()) return
    val back = page.selection
    val backTexts = page.selectionTexts
    page.select(emptyList())
    page.added(back)
    page.addedTexts(backTexts)
    if (tell) tellSelection()
  }

  /** Moves the selection (one step to undo); its lines keep their place in the drawing order. */
  private fun moveSelection(dx: Float, dy: Float) {
    val items = page.selection
    val texts = page.selectionTexts
    busy = true
    inBackground {
      try {
        val moved = items.map { it.with(InkBridge.moved(it.stroke, dx, dy), it.shape?.moved(dx, dy)) }
        val movedTexts = texts.map { it.moved(dx, dy) }
        post {
          busy = false
          doc.swap(items, moved, texts, movedTexts)
          if (page.selection === items && page.selectionTexts === texts) {
            page.select(moved, movedTexts)
          } else {
            // The selection was put back meanwhile (another tool): the moved lines go on the page.
            page.removed(items)
            page.added(moved)
            page.removedTexts(texts)
            page.addedTexts(movedTexts)
          }
          changed(moved.size + movedTexts.size, items.size + texts.size, "move")
        }
      } catch (t: Throwable) {
        post {
          busy = false
          cancelSelectGesture()
          failed("move", t)
        }
      }
    }
  }

  /** Takes the selected lines off the page (one step to undo). */
  fun deleteSelection() {
    if (busy) return
    val items = page.selection
    val texts = page.selectionTexts
    if (items.isEmpty() && texts.isEmpty()) return
    page.select(emptyList())
    doc.takeOff(items)
    doc.takeOffTexts(texts)
    doc.rememberRemoved(items, texts)
    changed(0, items.size + texts.size, "delete")
    tellSelection()
  }

  /** Copies the selected lines a little below and to the right; the copies become the selection. */
  fun duplicateSelection() {
    if (busy) return
    val items = page.selection.sortedBy { it.id }
    val texts = page.selectionTexts
    if (items.isEmpty() && texts.isEmpty()) return
    if (doc.texts.size + texts.size > TextItem.MAX_TEXTS) return
    busy = true
    inBackground {
      try {
        val strokes = items.map { InkBridge.moved(it.stroke, DUPLICATE_OFFSET, DUPLICATE_OFFSET) }
        post {
          busy = false
          // Each copied shape is a shape of its own: its lines get a group of their own.
          val groups = HashMap<Long, Long>()
          val copies = items.mapIndexed { k, it ->
            val id = doc.newId()
            val info = it.shape?.let { s -> s.moved(DUPLICATE_OFFSET, DUPLICATE_OFFSET).copy(group = groups.getOrPut(s.group) { id }) }
            it.with(strokes[k], info, id)
          }
          val textCopies = texts.map { it.moved(DUPLICATE_OFFSET, DUPLICATE_OFFSET, doc.newId()) }
          doc.add(copies, textCopies)
          if (page.hasSelection()) {
            // The originals go back onto the page; the copies become the selection.
            deselect(tell = false)
            page.select(copies, textCopies)
            styleSession = Any()
            tellSelection()
          } else {
            page.added(copies)
            page.addedTexts(textCopies)
          }
          changed(copies.size + textCopies.size, 0, "duplicate")
        }
      } catch (t: Throwable) {
        post { failed("duplicate", t) }
      }
    }
  }

  // --- Shapes ----------------------------------------------------------------------------

  /** A touch with the shape tool: drags out the shape from here; it becomes lines when it lifts. */
  private fun startShape(e: MotionEvent, i: Int) {
    if (busy) {
      mode = IGNORE
      return
    }
    requestUnbufferedDispatch(e)
    if (page.hasSelection()) {
      // The shape just drawn is selected: a corner handle resizes it, inside its box drags it, and
      // a touch elsewhere lets it go and draws the next shape.
      selectPointer = e.getPointerId(i)
      selectTool = e.getToolType(i)
      selectDownX = e.getX(i)
      selectDownY = e.getY(i)
      selectFarthest = 0f
      if (startResize(page.handleAt(selectDownX, selectDownY))) return
      val x = camera.toWorldX(selectDownX)
      val y = camera.toWorldY(selectDownY)
      if (page.onSelection(x, y)) {
        dragFromX = x
        dragFromY = y
        mode = DRAG
        stats.activity = InkStats.WRITING
        return
      }
      deselect()
    }
    shapePointer = e.getPointerId(i)
    shapeTool = e.getToolType(i)
    shapeDownX = e.getX(i)
    shapeDownY = e.getY(i)
    shapeLastX = shapeDownX
    shapeLastY = shapeDownY
    shapeStart = e.eventTime
    shapeFarthest = 0f
    evenPointer = -1
    shapeX0 = camera.toWorldX(shapeDownX)
    shapeY0 = camera.toWorldY(shapeDownY)
    shapeX1 = shapeX0
    shapeY1 = shapeY0
    mode = SHAPE
    stats.activity = InkStats.WRITING
  }

  /**
   * The drag went on to (screenX, screenY): the preview follows. While a second finger is down,
   * the shape comes out even (a square, a circle, a line at a multiple of 15°...).
   */
  private fun shapeTo(screenX: Float, screenY: Float) {
    shapeLastX = screenX
    shapeLastY = screenY
    shapeFarthest = max(shapeFarthest, hypot(screenX - shapeDownX, screenY - shapeDownY))
    shapeX1 = camera.toWorldX(screenX)
    shapeY1 = camera.toWorldY(screenY)
    if (evenPointer >= 0) {
      val even = InkShapes.even(shape, shapeX0, shapeY0, shapeX1, shapeY1)
      shapeX1 = even[0]
      shapeY1 = even[1]
    }
    val kind = brushKind
    val width = brushes.lineSize(kind, size, stockBrushes)
    val path = page.shape
    path.reset()
    val s = camera.scale
    for (outline in InkShapes.outlines(shape, shapeX0, shapeY0, shapeX1, shapeY1, width)) {
      for (k in 0 until outline.size - 1 step 2) {
        val x = outline[k] * s - camera.scrollX
        val y = outline[k + 1] * s - camera.scrollY
        if (k == 0) path.moveTo(x, y) else path.lineTo(x, y)
      }
    }
    page.shapePaint.color = brushes.lineColor(kind, color, opacity)
    page.shapePaint.strokeWidth = max(1f, width * s)
    val fill = shapeFillNow()
    page.shapeFillOn = fill != null
    if (fill != null) page.shapeFillPaint.color = fill
    page.shapeOn = true
    page.invalidate()
  }

  /**
   * The touch lifted: the shape becomes lines with the pen, colour, width and opacity chosen (one
   * step to undo), and is selected. A tap draws nothing: it selects the shape tapped, if any.
   */
  private fun endShape(e: MotionEvent) {
    val i = e.findPointerIndex(shapePointer)
    if (i >= 0) shapeTo(e.getX(i), e.getY(i))
    cancelShape()
    if (isPen(shapeTool)) lastPenUp = e.eventTime
    if (shapeFarthest < TAP_SLOP * resources.displayMetrics.density) {
      lineAt(shapeX0, shapeY0, shapesOnly = true)?.let { select(listOf(it)) }
      return
    }
    val kind = brushKind
    val width = brushes.lineSize(kind, size, stockBrushes)
    try {
      val brush = brushes.brush(kind, brushes.lineColor(kind, color, opacity), width, stockBrushes)
      val name = brushes.savedName(kind, stockBrushes)
      val cm = cmPerUnit()
      val corner = InkShapes.defaultCorner(shape)
      val fill = shapeFillNow()
      val outlines = InkShapes.outlines(shape, shapeX0, shapeY0, shapeX1, shapeY1, width, corner)
      val ids = outlines.map { doc.newId() }
      // The shape's lines share the first one's id as their group; the fill goes with the outline.
      val items = outlines.mapIndexed { part, outline ->
        val info = ShapeInfo(ids[0], part, shape, shapeX0, shapeY0, shapeX1, shapeY1, corner, if (part == 0) fill else null)
        InkItem(ids[part], shapeLine(outline, brush, cm), kind, name, kind == InkBrushes.HIGHLIGHTER, info)
      }
      doc.add(items)
      page.added(items)
      changed(items.size, 0, "shape")
      // Selected, to move, resize, fill or delete it straight away.
      select(items)
    } catch (t: Throwable) {
      failed("shape", t)
    }
  }

  private fun cancelShape() {
    evenPointer = -1
    if (!page.shapeOn) return
    page.shapeOn = false
    page.shape.reset()
    page.invalidate()
  }

  /** A shape's outline as a line with [brush]: points as close as a hand's, taken slowly so no pen thins it. */
  private fun shapeLine(outline: FloatArray, brush: androidx.ink.brush.Brush, cm: Float): Stroke =
    InkBridge.line(InkShapes.densify(outline, max(1f, brush.size * 0.75f)), brush, cm)

  /** The line of shape [info] drawn again with the pen of [was] (its colour, width and opacity). */
  private fun shapeStroke(info: ShapeInfo, was: Stroke): Stroke? {
    val outline = info.outline(was.brush.size) ?: return null
    return shapeLine(outline, was.brush, was.inputs.getStrokeUnitLengthCm())
  }

  /**
   * Changes the look of the selection: [fields] may have "color" ("#rrggbb") for its lines, shapes
   * and texts (each line keeps how see-through it is: a highlighter stays one), "fill" (a colour
   * as "#aarrggbb" or "#rrggbb"; "" for none) for the shapes that can be filled, and "corner" (0
   * to 1) for those with corners. Changes to one selection, one after another, are one step to
   * undo (a slider or the colour wheel dragged). The new fill is also what the next shapes get, as
   * the app keeps it ([shapeFill]).
   */
  fun styleSelection(fields: Map<String, Any?>) {
    if (busy || (page.selection.isEmpty() && page.selectionTexts.isEmpty())) return
    val fillField = fields["fill"] as? String
    val setFill = fillField != null
    val fill = if (fillField.isNullOrEmpty()) null else parseColorOrNull(fillField)
    if (setFill && !fillField.isNullOrEmpty() && fill == null) return
    val colorField = fields["color"] as? String
    val color = colorField?.let { parseColorOrNull(it) }
    if (colorField != null && color == null) return
    val corner = (fields["corner"] as? Number)?.toFloat()?.coerceIn(0f, 1f)
    val gone = ArrayList<InkItem>()
    val came = ArrayList<InkItem>()
    val next = page.selection.map { item ->
      var stroke = item.stroke
      if (color != null) {
        val was = stroke.brush.colorIntArgb
        val now = (color and 0x00FFFFFF) or (was and 0xFF000000.toInt())
        // Only the colour changes: the line keeps its shape (worked out once, when it was drawn).
        if (now != was) stroke = stroke.copy(stroke.brush.copyWithColorIntArgb(now))
      }
      val s = item.shape
      var info = s
      if (s != null) {
        var restyled: ShapeInfo = s
        if (setFill && s.fillable) restyled = restyled.copy(fill = fill)
        if (corner != null && s.cornered) restyled = restyled.copy(corner = corner)
        if (restyled.corner != s.corner) stroke = shapeStroke(restyled, stroke) ?: stroke
        info = restyled
      }
      if (info == s && stroke === item.stroke) return@map item
      val styled = item.with(stroke, info)
      gone.add(item)
      came.add(styled)
      styled
    }
    val goneTexts = ArrayList<TextItem>()
    val cameTexts = ArrayList<TextItem>()
    val nextTexts = page.selectionTexts.map { text ->
      val recolored = if (color != null) text.recolored(color) else text
      if (recolored !== text) {
        goneTexts.add(text)
        cameTexts.add(recolored)
      }
      recolored
    }
    if (came.isEmpty() && cameTexts.isEmpty()) return
    doc.swap(gone, came, goneTexts, cameTexts, mergeKey = styleSession)
    page.select(next, nextTexts)
    changed(came.size + cameTexts.size, gone.size + goneTexts.size, "style")
    tellSelection()
  }

  private fun parseColorOrNull(value: String): Int? = try {
    Color.parseColor(value)
  } catch (_: IllegalArgumentException) {
    null
  }

  // --- The eyedropper ---------------------------------------------------------------------

  /** A touch with the eyedropper: the colour under it shows above the finger; lifting picks it. */
  private fun startPick(e: MotionEvent, i: Int) {
    pickPointer = e.getPointerId(i)
    mode = PICK
    pickAt(e.getX(i), e.getY(i))
  }

  private fun pickAt(screenX: Float, screenY: Float) {
    page.pickX = screenX
    page.pickY = screenY
    page.pickColor = colorAt(camera.toWorldX(screenX), camera.toWorldY(screenY)) or 0xFF000000.toInt()
    page.pickOn = true
    page.invalidate()
  }

  /** The eyedropper lifted at [at] (screen pixels; null: taken away, nothing picked). */
  private fun endPick(at: Pair<Float, Float>?) {
    if (page.pickOn) {
      page.pickOn = false
      page.invalidate()
    }
    pickPointer = -1
    if (at == null) return
    val c = colorAt(camera.toWorldX(at.first), camera.toWorldY(at.second))
    listener?.colorPicked(mapOf("color" to TextItem.hex(c), "opacity" to Color.alpha(c) / 255.0))
  }

  /**
   * The colour of what is drawn at (x, y), page units, as it was chosen: a typed text's, a line's
   * (a highlighter's as it was picked, before it was made see-through), a filled shape's inside,
   * or the paper's. Texts are on top, then the newest lines.
   */
  private fun colorAt(x: Float, y: Float): Int {
    textAt(x, y)?.let { return it.color }
    val item = lineAt(x, y) ?: return page.paperColor(x, y)
    val r = TAP_REACH * resources.displayMetrics.density / camera.scale
    val area = ImmutableParallelogram.fromSegmentAndPadding(ImmutableSegment(ImmutableVec(x, y), ImmutableVec(x + 0.01f, y)), r)
    val fill = item.shape?.fill
    if (fill != null && !item.stroke.shape.intersects(area, AffineTransform.IDENTITY)) return fill
    val argb = item.stroke.brush.colorIntArgb
    // A highlighter is drawn see-through: what was picked for it is the colour itself.
    return if (item.highlighter) argb or 0xFF000000.toInt() else argb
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
    textTap = false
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
    tellCamera()
  }

  // --- Typed text -------------------------------------------------------------------------

  private fun startTextTouch(e: MotionEvent, i: Int) {
    startPan(e, i)
    textTap = true
    textDownX = e.getX(i)
    textDownY = e.getY(i)
    textDownTime = e.eventTime
    textFarthest = 0f
  }

  /** A text tool touch lifted: if it was a tap, the app hears of it. */
  private fun endTextTouch(e: MotionEvent) {
    if (!textTap) return
    textTap = false
    if (textFarthest >= TAP_SLOP * resources.displayMetrics.density || e.eventTime - textDownTime > TEXT_TAP_MS) return
    val x = camera.toWorldX(textDownX)
    val y = camera.toWorldY(textDownY)
    val hit = textAt(x, y)
    if (!textEditing) {
      // Where the keyboard won't cover it (and below the toolbar), as the Skia page does.
      val h = height.toFloat()
      val top = if (hit != null) hit.y * camera.scale - camera.scrollY else textDownY
      if (h > 0f && (top < h * 0.15f || top > h * 0.4f)) {
        camera.panBy(0f, h * 0.25f - top)
        page.invalidate()
      }
    }
    val tap = HashMap<String, Any>()
    tap["x"] = x.toDouble()
    tap["y"] = y.toDouble()
    hit?.let { tap["text"] = it.toMap() }
    tap["texts"] = doc.texts.size
    tap["camera"] = cameraMap()
    listener?.textTapped(tap)
  }

  /** The text under (x, y), page units: the newest first, as it is drawn on top. */
  private fun textAt(x: Float, y: Float): TextItem? {
    val reach = TEXT_REACH
    for (k in doc.texts.indices.reversed()) {
      val t = doc.texts[k]
      if (t.hit(x, y, reach)) return t
    }
    return null
  }

  /** Where the page is on screen, in the app's units (dp): what a page unit is, and the scroll. */
  fun cameraMap(): Map<String, Any> {
    val d = resources.displayMetrics.density
    return mapOf(
      "scale" to (camera.scale / d).toDouble(),
      "scrollX" to (camera.scrollX / d).toDouble(),
      "scrollY" to (camera.scrollY / d).toDouble(),
      "pageWidth" to camera.pageWidth.toDouble(),
      "pageHeight" to camera.pageHeight.toDouble(),
    )
  }

  private fun tellCamera() {
    if (textEditing) listener?.cameraChanged(cameraMap())
  }

  /**
   * The app's typing box asks for the page to move up by [dy] (dp; less than 0, down) so the box
   * shows above the keyboard. [room] (dp) is how much of the view the keyboard and its toolbar
   * cover: the page may go that much further up than usual while typing.
   */
  fun scrollPage(dy: Float, room: Float) {
    if (!textEditing) return
    val d = resources.displayMetrics.density
    camera.extraBottom = room * d
    camera.panBy(0f, -dy * d)
    page.invalidate()
    tellCamera()
  }

  /** The app opened its typing box on the text [id] (0 for a new one): the page stops drawing it. */
  fun beginTextEdit(id: Long) {
    deselect()
    textEditing = true
    page.hiddenText = max(0L, id)
    tellCamera()
  }

  /**
   * Typing is done: [fields] are the text as typed ({x, y, w, s, c, t, l}) for the text [id], or a
   * new one if 0. Empty, it deletes the text. One step to undo; nothing if it didn't change.
   */
  fun finishTextEdit(id: Long, fields: Map<String, Any?>) {
    textEditing = false
    page.hiddenText = 0L
    if (camera.extraBottom > 0f) {
      camera.extraBottom = 0f
      page.invalidate()
    }
    if (busy) return
    val old = if (id > 0) doc.texts.firstOrNull { it.id == id } else null
    if (old == null) {
      if (doc.texts.size >= TextItem.MAX_TEXTS) return
      val text = TextItem.from(doc.newId(), fields) ?: return
      doc.add(emptyList(), listOf(text))
      page.addedTexts(listOf(text))
      changed(1, 0, "text")
      return
    }
    val text = TextItem.from(old.id, fields)
    if (text == null) {
      doc.takeOffTexts(listOf(old))
      doc.rememberRemoved(emptyList(), listOf(old))
      page.removedTexts(listOf(old))
      changed(0, 1, "text")
      return
    }
    if (text.sameAs(old)) return
    doc.swap(emptyList(), emptyList(), listOf(old), listOf(text))
    page.removedTexts(listOf(old))
    page.addedTexts(listOf(text))
    changed(1, 1, "text")
  }

  // --- Commands from the app --------------------------------------------------------------

  fun undo() {
    if (busy) return
    deselect()
    val change = doc.undo() ?: return
    show(change)
    changed(change.added.size, change.removed.size, "undo")
  }

  fun redo() {
    if (busy) return
    deselect()
    val change = doc.redo() ?: return
    show(change)
    changed(change.added.size, change.removed.size, "redo")
  }

  fun clear() {
    if (busy) return
    deselect()
    val change = doc.clear()
    if (change.removed.isEmpty() && change.removedTexts.isEmpty()) return
    page.clearAll()
    changed(0, change.removed.size + change.removedTexts.size, "clear")
  }

  private fun show(change: PageChange) {
    if (change.removed.isNotEmpty()) page.removed(change.removed)
    if (change.added.isNotEmpty()) page.added(change.added)
    page.removedTexts(change.removedTexts)
    page.addedTexts(change.addedTexts)
  }

  private fun changed(added: Int, removed: Int, reason: String) {
    listener?.strokesChanged(doc.items.size, added, removed, reason)
    // A page just opened is what the note already has.
    if (reason != REASON_LOAD) reportPage()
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
    deselect()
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

  // --- A note's page ---------------------------------------------------------------------

  /** Pages asked for with [loadPage], counted: only the newest one goes on the page. */
  private var loadSeq = 0

  /** The number the app gave the page last opened (see [loadPage]). */
  private var pageSeq = 0

  /** Reports of the page asked for, counted: only the newest one is sent. */
  private var reportSeq = 0
  private val reportSoon = Runnable { sendPage() }

  /**
   * Opens a note's page, in the app's format (see [InkV1]): what was on the page goes, and so does
   * its undo. Its lines are worked out off the main thread; the page reports "load" when they show,
   * and doesn't send the page back for it. [number] comes back with each page sent after it.
   */
  fun loadPage(json: String, number: Int) {
    val seq = ++loadSeq
    pageSeq = number
    reportSeq++
    removeCallbacks(reportSoon)
    cancelLine()
    deselect()
    busy = true
    val stock = stockBrushes
    val cm = cmPerUnit()
    inBackground {
      try {
        val draft = InkV1.decode(json, brushes)
        val built = buildStrokes(draft.strokes, stock, cm)
        post {
          if (seq != loadSeq) return@post
          val (items, texts) = itemsOf(draft.strokes, built, draft.texts)
          filledHeight = 0f
          applyPageHeight()
          doc.replaceAll(items, texts)
          page.clearAll()
          page.added(items)
          page.addedTexts(texts)
          page.invalidate()
          busy = false
          changed(items.size, 0, REASON_LOAD)
        }
      } catch (t: Throwable) {
        post { if (seq == loadSeq) failed(REASON_LOAD, t) }
      }
    }
  }

  /** Sends the page to the app a moment after the last of a few quick changes. */
  private fun reportPage() {
    if (!pageEvents) return
    reportSeq++
    removeCallbacks(reportSoon)
    postDelayed(reportSoon, REPORT_DELAY_MS)
  }

  /** The page as it is now, in the app's format, worked out off the main thread. */
  private fun sendPage() {
    val seq = reportSeq
    val number = pageSeq
    val items = ArrayList(doc.items)
    val texts = doc.texts.map { DraftText(it.x, it.y, it.w, it.size, TextItem.hex(it.color), it.text, it.lines, it.richSource) }
    val paper = page.paper
    val height = pageHeightProp
    inBackground {
      try {
        val drafts = items.map { InkBridge.toDraft(it) }
        val json = InkV1.encode(DraftPage(camera.pageWidth, height, paper, drafts, texts), items.map { it.kind }, brushes)
        post { if (seq == reportSeq) listener?.pageChanged(json, number) }
      } catch (t: Throwable) {
        post { failed("page", t) }
      }
    }
  }

  /** Writes the page in the draft v3 format (kept here, not saved) and reports sizes and times. */
  fun exportDraft() {
    if (busy) return
    busy = true
    val items = ArrayList(doc.items)
    val texts = doc.texts.map { DraftText(it.x, it.y, it.w, it.size, TextItem.hex(it.color), it.text, it.lines, it.richSource) }
    val paper = page.paper
    val width = camera.pageWidth
    val height = camera.pageHeight
    inBackground {
      try {
        val t0 = SystemClock.elapsedRealtimeNanos()
        val drafts = items.map { InkBridge.toDraft(it) }
        val t1 = SystemClock.elapsedRealtimeNanos()
        val json = DraftV3.encode(DraftPage(width, height, paper, drafts, texts))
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
    deselect()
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
          show("reload", draft.strokes, built, start, mapOf("parseMs" to ms(t1 - t0), "shapeMs" to ms(t2 - t1)), replace = true, draft.texts)
        }
      } catch (t: Throwable) {
        post { failed("reload", t) }
      }
    }
  }

  /** Puts built lines on the page and reports, once the first frame with them is drawn. */
  private fun show(
    kind: String,
    drafts: List<DraftStroke>,
    built: List<Stroke>,
    start: Long,
    times: Map<String, Any>,
    replace: Boolean,
    draftTexts: List<DraftText> = emptyList(),
  ) {
    val t0 = SystemClock.elapsedRealtimeNanos()
    val (items, texts) = itemsOf(drafts, built, draftTexts)
    if (replace) {
      cancelLine()
      deselect()
      doc.replaceAll(items, texts)
      page.clearAll()
    } else {
      doc.add(items)
    }
    page.added(items)
    page.addedTexts(texts)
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

  /** Saved lines (built) and texts as the page's own, with new ids. */
  private fun itemsOf(drafts: List<DraftStroke>, built: List<Stroke>, draftTexts: List<DraftText>): Pair<List<InkItem>, List<TextItem>> {
    // A saved shape's lines get new ids here, and a new group: the new id of its first line.
    val groups = HashMap<String, Long>()
    val items = built.mapIndexed { i, stroke ->
      val d = drafts[i]
      val k = brushes.kindOf(d.brush)
      val id = doc.newId()
      val info = d.shape?.let { s ->
        ShapeInfo(groups.getOrPut(s.group) { id }, s.part, s.kind, s.x0, s.y0, s.x1, s.y1, s.corner, s.fill)
      }
      InkItem(id, stroke, k, d.brush, k == InkBrushes.HIGHLIGHTER, info)
    }
    val texts = draftTexts.mapNotNull {
      TextItem.from(
        doc.newId(),
        mapOf("x" to it.x, "y" to it.y, "w" to it.w, "s" to it.size, "c" to it.color, "t" to it.text, "l" to it.lines, "r" to it.rich),
      )
    }
    return items to texts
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
    const val TOOL_SELECT = "select"
    const val TOOL_SHAPE = "shape"
    const val TOOL_TEXT = "text"

    /** The eyedropper: a touch picks the colour under it (see [InkSurfaceListener.colorPicked]). */
    const val TOOL_PICK = "pick"

    private const val IDLE = 0
    private const val DRAW = 1
    private const val ERASE = 2
    private const val PAN = 3
    private const val PINCH = 4

    /** The rest of a touch is ignored (a palm, or fingers left after the line ended). */
    private const val IGNORE = 5

    /** The lasso: drawing a loop, or dragging the selection. */
    private const val LASSO = 6
    private const val DRAG = 7

    /** The shape tool: dragging out a shape. */
    private const val SHAPE = 8

    /** A corner handle of the selection being dragged (the lasso or the shape tool). */
    private const val RESIZE = 9

    /** The eyedropper looking for a colour. */
    private const val PICK = 10

    /** The smallest a resized selection's side gets (page units), and the most it grows at once. */
    private const val MIN_SIDE = 12f
    private const val MAX_SCALE = 20f

    /** A lasso touch that stays within this (dp) is a tap: it selects the line under it. */
    private const val TAP_SLOP = 8f

    /** How far from a tap (dp) a line still counts as under it. */
    private const val TAP_REACH = 12f

    /** A text tool touch quicker than this (ms) and within [TAP_SLOP] is a tap. */
    private const val TEXT_TAP_MS = 500L

    /** How far from a text (page units) a tap still opens it, as TEXT_REACH on the Skia page. */
    private const val TEXT_REACH = 6f

    /** Where a duplicate goes, from the original (page units, right and down). */
    private const val DUPLICATE_OFFSET = 20f

    /** As in mobile/src/components/notes/ink-input.ts. */
    private const val AFTER_PEN_MS = 300L

    /** A finger line this young is dropped when a second finger comes (it was a pinch). */
    private const val PINCH_GRACE_MS = 250L

    private const val MIN_SPAN = 10f

    /** What a page opened from a note reports (see [loadPage]). */
    private const val REASON_LOAD = "load"

    /** How long after a change (ms) the page is sent to the app, so a few quick ones go together. */
    private const val REPORT_DELAY_MS = 60L

    /** As MAX_INK_LENGTH in mobile/src/lib/ink.ts: the most one page may hold today. */
    private const val MAX_INK_LENGTH = 400_000

    private val THREADS = max(1, min(4, Runtime.getRuntime().availableProcessors() - 1))
  }
}
