package expo.modules.inkcanvas.core

import android.os.Build
import android.os.Debug
import android.os.Handler
import android.os.HandlerThread
import android.view.FrameMetrics
import android.view.Window
import kotlin.math.max

/**
 * What the proof of concept measures: pen samples kept, frame times while writing and while
 * moving the page, drawing and recording times, and memory. Frame times come from the window's
 * FrameMetrics, on a thread of their own.
 */
internal class InkStats {
  // Pen input.
  var strokes = 0
  var cancelled = 0
  var events = 0L
  var samples = 0L
  var kept = 0L
  var lastEvents = 0
  var lastSamples = 0
  var lastKept = 0
  var stylusSeen = false

  // Drawing on this side.
  var linesDrawn = 0
  private var draws = 0
  private var drawTotalMs = 0.0
  private var drawWorstMs = 0.0
  private var records = 0
  private var recordTotalMs = 0.0
  private var recordWorstMs = 0.0
  private var recordWorstLines = 0

  /** What the user is doing, so each frame counts for writing, moving the page or neither. */
  @Volatile var activity = IDLE

  private val frames = IntArray(3)
  private val janky = IntArray(3)
  private val worst = DoubleArray(3)
  private val lock = Any()
  private var thread: HandlerThread? = null
  private var window: Window? = null
  private var listener: Any? = null

  fun strokeEnded(events: Int, samples: Int, kept: Int) {
    strokes++
    this.events += events
    this.samples += samples
    this.kept += kept
    lastEvents = events
    lastSamples = samples
    lastKept = kept
  }

  fun drawMs(ms: Double) {
    draws++
    drawTotalMs += ms
    drawWorstMs = max(drawWorstMs, ms)
  }

  fun recordMs(ms: Double, lines: Int) {
    records++
    recordTotalMs += ms
    if (ms > recordWorstMs) {
      recordWorstMs = ms
      recordWorstLines = lines
    }
  }

  fun reset() {
    strokes = 0
    cancelled = 0
    events = 0
    samples = 0
    kept = 0
    draws = 0
    drawTotalMs = 0.0
    drawWorstMs = 0.0
    records = 0
    recordTotalMs = 0.0
    recordWorstMs = 0.0
    recordWorstLines = 0
    synchronized(lock) {
      frames.fill(0)
      janky.fill(0)
      worst.fill(0.0)
    }
  }

  fun attach(window: Window) {
    if (this.window === window) return
    detach()
    val t = HandlerThread("ink-frame-stats").also { it.start() }
    val l = Window.OnFrameMetricsAvailableListener { _, metrics, _ -> frame(metrics) }
    try {
      window.addOnFrameMetricsAvailableListener(l, Handler(t.looper))
      this.window = window
      thread = t
      listener = l
    } catch (e: Throwable) {
      t.quitSafely()
    }
  }

  fun detach() {
    val w = window
    val l = listener as? Window.OnFrameMetricsAvailableListener
    if (w != null && l != null) {
      try {
        w.removeOnFrameMetricsAvailableListener(l)
      } catch (_: Throwable) {
      }
    }
    thread?.quitSafely()
    thread = null
    window = null
    listener = null
  }

  private fun frame(metrics: FrameMetrics) {
    val totalMs = metrics.getMetric(FrameMetrics.TOTAL_DURATION) / 1e6
    val deadlineMs = if (Build.VERSION.SDK_INT >= 31) metrics.getMetric(FrameMetrics.DEADLINE) / 1e6 else 1000.0 / 60.0
    val bucket = activity
    synchronized(lock) {
      frames[bucket]++
      if (totalMs > deadlineMs) janky[bucket]++
      worst[bucket] = max(worst[bucket], totalMs)
    }
  }

  fun toMap(lines: Int, points: Long, chunks: Int, pageHeight: Float, zoom: Float): Map<String, Any> {
    val frameStats = synchronized(lock) {
      mapOf(
        "writingFrames" to frames[WRITING],
        "writingJanky" to janky[WRITING],
        "writingWorstMs" to round(worst[WRITING]),
        "movingFrames" to frames[MOVING],
        "movingJanky" to janky[MOVING],
        "movingWorstMs" to round(worst[MOVING]),
        "otherFrames" to frames[IDLE],
        "otherJanky" to janky[IDLE],
        "otherWorstMs" to round(worst[IDLE]),
      )
    }
    return frameStats + mapOf(
      "kind" to "stats",
      "lines" to lines,
      "points" to points.toDouble(),
      "strokes" to strokes,
      "cancelled" to cancelled,
      "events" to events.toDouble(),
      "samples" to samples.toDouble(),
      "kept" to kept.toDouble(),
      "lastEvents" to lastEvents,
      "lastSamples" to lastSamples,
      "lastKept" to lastKept,
      "stylusSeen" to stylusSeen,
      "draws" to draws,
      "drawAvgMs" to round(if (draws > 0) drawTotalMs / draws else 0.0),
      "drawWorstMs" to round(drawWorstMs),
      "linesDrawn" to linesDrawn,
      "records" to records,
      "recordAvgMs" to round(if (records > 0) recordTotalMs / records else 0.0),
      "recordWorstMs" to round(recordWorstMs),
      "recordWorstLines" to recordWorstLines,
      "chunks" to chunks,
      "nativeHeapMb" to round(Debug.getNativeHeapAllocatedSize() / 1048576.0),
      "javaHeapMb" to round((Runtime.getRuntime().totalMemory() - Runtime.getRuntime().freeMemory()) / 1048576.0),
      "pageHeight" to pageHeight.toDouble(),
      "zoom" to round(zoom.toDouble()),
      "frameStats" to (window != null),
      "sdk" to Build.VERSION.SDK_INT,
      "device" to "${Build.MANUFACTURER} ${Build.MODEL}",
    )
  }

  companion object {
    const val IDLE = 0
    const val WRITING = 1
    const val MOVING = 2

    fun round(v: Double): Double = Math.round(v * 100.0) / 100.0
  }
}
