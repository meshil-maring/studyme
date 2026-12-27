package expo.modules.inkcanvas.core

import expo.modules.inkcanvas.brushes.InkBrushes
import expo.modules.inkcanvas.model.DraftPage
import expo.modules.inkcanvas.model.DraftShape
import expo.modules.inkcanvas.model.DraftStroke
import expo.modules.inkcanvas.model.DraftText
import expo.modules.inkcanvas.model.DraftV3
import expo.modules.inkcanvas.model.Json
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/**
 * A page of a handwritten note in the app's own format (`Ink` in mobile/src/lib/ink.ts, "v1"),
 * which every version of the app, the web and the server read. This page keeps more than that
 * format did, so a few fields were added to it, each left out when not needed (older versions of
 * the app skip them, and keep the lines):
 *
 * - a stroke's "t": when each point was drawn, ms from its first (fountain pen and pencil only,
 *   whose lines thin and fade with speed; without it a line is taken as drawn at a gentle speed);
 * - a stroke's "sh": what shape a line drawn with the shape tool is part of, as in [DraftV3]
 *   ({"k","g","p","b","r"} and "f", its inside's colour as "#aarrggbb");
 * - a text's "m": 1 when it is written with the note's formatting (Markdown in "t"). The app
 *   works out its lines to draw ("r") from "t" before it gives the page here, and "r" isn't saved.
 *
 * Points are kept one every [STEP] page units at least (as the app's other pages keep them),
 * rounded to 0.1; a pen's pressure is 1 to 100.
 */
internal object InkV1 {
  /** How far apart (page units) the points kept are, at least: MIN_STEP in ink-input.ts. */
  private const val STEP = 1.5f

  /** As DEFAULT in mobile/src/lib/ink.ts: a line's colour when it has none. */
  private const val INK = 0xFF1F2933.toInt()

  /** How fast (brush widths a second) a line saved without times is taken to have been drawn. */
  private const val GENTLE_SPEED = 15f

  /** Closer than this (page units) is the same point: AndroidX Ink refuses two in a row. */
  private const val SAME_POINT = 0.001f

  private val PAPERS = setOf("lined", "grid", "dotted", "plain")

  /** A page in the app's format, as [DraftPage] (whose strokes have this page's brushes, colours and sizes). */
  fun decode(json: String, brushes: InkBrushes): DraftPage {
    val root = Json.parse(json) as? Map<*, *> ?: throw IllegalArgumentException("Not a page")
    val paper = (root["paper"] as? String)?.takeIf { it in PAPERS } ?: "lined"
    val height = (root["height"] as? Number)?.toFloat()?.takeIf { it > 0f } ?: 1414f
    val strokes = (root["strokes"] as? List<*>).orEmpty().mapIndexedNotNull { i, s -> (s as? Map<*, *>)?.let { stroke(it, i, brushes) } }
    val texts = (root["texts"] as? List<*>).orEmpty().mapNotNull { (it as? Map<*, *>)?.let(::text) }
    return DraftPage(1000f, height, paper, strokes, texts)
  }

  private fun stroke(map: Map<*, *>, index: Int, brushes: InkBrushes): DraftStroke? {
    val p = (map["p"] as? List<*>)?.map { (it as? Number)?.toFloat() ?: return null } ?: return null
    val n = p.size / 2
    if (n < 1) return null
    val highlighter = (map["h"] as? Number)?.toInt() == 1
    val kind = when {
      highlighter -> InkBrushes.HIGHLIGHTER
      map["k"] == "ball" -> InkBrushes.BALLPOINT
      map["k"] == "pencil" -> InkBrushes.PENCIL
      else -> InkBrushes.FOUNTAIN
    }
    val rgb = parseColor(map["c"] as? String) ?: INK
    val opacity = (map["o"] as? Number)?.toFloat()?.coerceIn(0.05f, 1f) ?: 1f
    val width = (map["w"] as? Number)?.toFloat()?.takeIf { it > 0f } ?: 5f
    val size = brushes.lineSize(kind, width, false)
    val f = (map["f"] as? List<*>)?.takeIf { it.size == n }?.map { ((it as? Number)?.toFloat() ?: 50f) / 100f }
    val t = (map["t"] as? List<*>)?.takeIf { it.size == n }?.map { (it as? Number)?.toLong() ?: 0L }

    // The points, leaving out any that repeat the one before (AndroidX Ink refuses them).
    val xs = FloatArray(n)
    val ys = FloatArray(n)
    val ts = LongArray(n)
    val ps = if (f != null) FloatArray(n) else null
    val perMs = max(0.01f, GENTLE_SPEED * size / 1000f)
    var kept = 0
    var time = 0.0
    var last = 0L
    for (i in 0 until n) {
      val x = p[2 * i]
      val y = p[2 * i + 1]
      if (i > 0) time += hypot(x - p[2 * i - 2], y - p[2 * i - 1]) / perMs
      // Time never goes back.
      val ms = max(last, t?.get(i) ?: time.toLong())
      if (kept > 0 && abs(x - xs[kept - 1]) < SAME_POINT && abs(y - ys[kept - 1]) < SAME_POINT) continue
      xs[kept] = x
      ys[kept] = y
      ts[kept] = ms
      ps?.set(kept, f!![i].coerceIn(0f, 1f))
      last = ms
      kept++
    }
    return DraftStroke(
      id = index.toString(36),
      brush = brushes.savedName(kind, false),
      color = brushes.lineColor(kind, rgb, opacity),
      size = size,
      tool = if (f != null) DraftV3.TOOL_STYLUS else DraftV3.TOOL_TOUCH,
      x = xs.copyOf(kept),
      y = ys.copyOf(kept),
      t = ts.copyOf(kept),
      pressure = ps?.copyOf(kept),
      tilt = null,
      orientation = null,
      shape = shape(map["sh"] as? Map<*, *>),
    )
  }

  private fun shape(map: Map<*, *>?): DraftShape? {
    if (map == null) return null
    val box = (map["b"] as? List<*>)?.map { (it as? Number)?.toFloat() ?: return null } ?: return null
    if (box.size != 4) return null
    return DraftShape(
      kind = map["k"] as? String ?: return null,
      group = (map["g"] as? String) ?: "",
      part = (map["p"] as? Number)?.toInt() ?: 0,
      x0 = box[0],
      y0 = box[1],
      x1 = box[2],
      y1 = box[3],
      corner = (map["r"] as? Number)?.toFloat() ?: 0f,
      fill = (map["f"] as? String)?.let(::parseColor),
    )
  }

  private fun text(map: Map<*, *>): DraftText? {
    val t = map["t"] as? String ?: return null
    return DraftText(
      x = (map["x"] as? Number)?.toFloat() ?: 0f,
      y = (map["y"] as? Number)?.toFloat() ?: 0f,
      w = (map["w"] as? Number)?.toFloat() ?: 0f,
      size = (map["s"] as? Number)?.toFloat() ?: 42f,
      color = map["c"] as? String ?: "#1f2933",
      text = t,
      lines = (map["l"] as? List<*>)?.filterIsInstance<String>() ?: t.split('\n'),
      rich = map["r"] as? String,
    )
  }

  /** The page in the app's format. [kinds] is each stroke's pen (see InkBrushes). */
  fun encode(page: DraftPage, kinds: List<String>, brushes: InkBrushes): String {
    val sb = StringBuilder(64 + page.strokes.size * 200)
    sb.append("{\"v\":1,\"paper\":").append(Json.quote(page.paper))
      .append(",\"height\":").append(DraftV3.number(page.height))
      .append(",\"strokes\":[")
    page.strokes.forEachIndexed { i, s ->
      if (i > 0) sb.append(',')
      encodeStroke(sb, s, kinds[i], brushes)
    }
    sb.append(']')
    if (page.texts.isNotEmpty()) {
      sb.append(",\"texts\":[")
      page.texts.forEachIndexed { i, t ->
        if (i > 0) sb.append(',')
        sb.append("{\"x\":").append(DraftV3.number(round1(t.x)))
          .append(",\"y\":").append(DraftV3.number(round1(t.y)))
          .append(",\"w\":").append(DraftV3.number(round1(t.w)))
          .append(",\"s\":").append(DraftV3.number(t.size))
          .append(",\"c\":").append(Json.quote(t.color))
          .append(",\"t\":").append(Json.quote(t.text))
          .append(",\"l\":[")
        t.lines.forEachIndexed { k, line ->
          if (k > 0) sb.append(',')
          sb.append(Json.quote(line))
        }
        sb.append(']')
        if (t.rich != null) sb.append(",\"m\":1")
        sb.append('}')
      }
      sb.append(']')
    }
    return sb.append('}').toString()
  }

  private fun encodeStroke(sb: StringBuilder, s: DraftStroke, saved: String, brushes: InkBrushes) {
    // The stock brushes being compared are saved as the pens closest to them.
    val kind = when (saved) {
      InkBrushes.MARKER -> InkBrushes.BALLPOINT
      InkBrushes.PRESSURE_PEN -> InkBrushes.FOUNTAIN
      else -> saved
    }
    val keep = thinned(s)
    sb.append("{\"c\":\"#").append(DraftV3.hex8(s.color).substring(2)).append('"')
      .append(",\"w\":").append(DraftV3.number(round2(brushes.toolbarSize(kind, s.size))))
    if (kind == InkBrushes.HIGHLIGHTER) sb.append(",\"h\":1")
    sb.append(",\"p\":[")
    keep.forEachIndexed { k, i ->
      if (k > 0) sb.append(',')
      sb.append(DraftV3.number(round1(s.x[i]))).append(',').append(DraftV3.number(round1(s.y[i])))
    }
    sb.append(']')
    if (kind != InkBrushes.HIGHLIGHTER) {
      s.pressure?.let { p ->
        sb.append(",\"f\":[")
        keep.forEachIndexed { k, i ->
          if (k > 0) sb.append(',')
          sb.append((p[i] * 100).roundToInt().coerceIn(1, 100))
        }
        sb.append(']')
      }
      if (kind == InkBrushes.BALLPOINT) sb.append(",\"k\":\"ball\"")
      if (kind == InkBrushes.PENCIL) sb.append(",\"k\":\"pencil\"")
    }
    val o = (brushes.opacityOf(kind, s.color) * 100f).roundToInt() / 100f
    if (o < 1f) sb.append(",\"o\":").append(DraftV3.number(max(0.1f, o)))
    // Only lines that answer to speed keep their times; a shape's were made up (an even speed).
    if ((kind == InkBrushes.FOUNTAIN || kind == InkBrushes.PENCIL) && s.shape == null && keep.size > 1) {
      val t0 = s.t[keep[0]]
      sb.append(",\"t\":[")
      keep.forEachIndexed { k, i ->
        if (k > 0) sb.append(',')
        sb.append(s.t[i] - t0)
      }
      sb.append(']')
    }
    s.shape?.let { sh ->
      sb.append(",\"sh\":{\"k\":").append(Json.quote(sh.kind))
        .append(",\"g\":").append(Json.quote(sh.group))
        .append(",\"p\":").append(sh.part)
        .append(",\"b\":[").append(DraftV3.number(round1(sh.x0))).append(',').append(DraftV3.number(round1(sh.y0))).append(',')
        .append(DraftV3.number(round1(sh.x1))).append(',').append(DraftV3.number(round1(sh.y1))).append(']')
        .append(",\"r\":").append(DraftV3.number(round2(sh.corner)))
      sh.fill?.let { sb.append(",\"f\":\"#").append(DraftV3.hex8(it)).append('"') }
      sb.append('}')
    }
    sb.append('}')
  }

  /** The points kept: the first, the last, and between them one every [STEP] page units at least. */
  private fun thinned(s: DraftStroke): List<Int> {
    val n = s.x.size
    if (n == 0) return emptyList()
    val keep = ArrayList<Int>(n)
    keep.add(0)
    var lx = s.x[0]
    var ly = s.y[0]
    for (i in 1 until n) {
      val dx = s.x[i] - lx
      val dy = s.y[i] - ly
      if (dx * dx + dy * dy >= STEP * STEP || i == n - 1) {
        keep.add(i)
        lx = s.x[i]
        ly = s.y[i]
      }
    }
    return keep
  }

  private fun round1(v: Float): Float = (v * 10f).roundToLong() / 10f

  private fun round2(v: Float): Float = (v * 100f).roundToLong() / 100f

  /** "#rrggbb" (solid) or "#aarrggbb"; null when it is neither. */
  private fun parseColor(s: String?): Int? {
    if (s == null || !s.startsWith("#")) return null
    val hex = s.substring(1)
    return try {
      when (hex.length) {
        6 -> (0xFF000000L or java.lang.Long.parseLong(hex, 16)).toInt()
        8 -> java.lang.Long.parseLong(hex, 16).toInt()
        else -> null
      }
    } catch (_: NumberFormatException) {
      null
    }
  }
}
