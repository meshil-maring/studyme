package expo.modules.inkcanvas.model

import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/**
 * A draft of the v3 handwriting format, for the proof of concept only: nothing saves it yet. It is
 * here to measure how big pages get when every pen sample is kept, and how long they take to open.
 *
 * Plain Kotlin with no Android types, so the same format can be written in TypeScript and Swift.
 *
 * A page:   {"v":3,"w":1000,"h":1414,"paper":"lined","strokes":[stroke, ...],"texts":[text, ...]}
 * A text:   {"x":108,"y":120,"w":310,"s":42,"c":"#1f2933","t":"as typed","l":["lines as shown"]},
 *           as in today's format (InkText in mobile/src/lib/ink.ts); "texts" is left out when none.
 *           One written with the note's formatting also has "r": its lines with their headings,
 *           lists and styles (InkRichLine[] from mobile/src/lib/ink-rich-text.ts, as JSON text).
 * A stroke: {"id":"k3j2h1","b":"fountain/1","c":"ff1d1d1f","s":2.5,"tool":3,"n":64,"m":7,"p":"..."}
 *
 * - b: the brush and its version, so a brush can change its look without changing old notes.
 * - c: colour as ARGB hex. s: brush size in page units (a page is 1000 wide).
 * - tool: 0 unknown, 1 mouse, 2 finger, 3 pen.
 * - n: how many points. m: which optional channels are kept (1 pressure, 2 tilt, 4 orientation).
 * - p: the points, base64url without padding. For each point, as zigzag varints, each one the
 *   change from the point before: x and y in 1/20 page unit, time in ms, then (if kept) pressure in
 *   1/1000, tilt and orientation in 1/1000 radian.
 * - sh: only for a line drawn with the shape tool, what shape it is part of, so its fill and corners
 *   can still be changed: {"k":"rectangle","g":"1z","p":0,"b":[x0,y0,x1,y1],"r":0.36,"f":"4d1f6fe5"}.
 *   k: the kind; g: the shape's id (its lines share it); p: which of its outlines (an arrow: 0 the
 *   shaft, 1 the head); b: the box dragged out (a line's ends); r: how round its corners are, a
 *   share of the most they can be; f: its inside's colour as ARGB hex, left out when not filled.
 */
object DraftV3 {
  const val VERSION = 3
  const val PRESSURE = 1
  const val TILT = 2
  const val ORIENTATION = 4

  const val TOOL_UNKNOWN = 0
  const val TOOL_MOUSE = 1
  const val TOOL_TOUCH = 2
  const val TOOL_STYLUS = 3

  private const val XY_STEPS = 20f
  private const val FINE_STEPS = 1000f

  fun encode(page: DraftPage): String {
    val sb = StringBuilder(64 + page.strokes.size * 160)
    sb.append("{\"v\":").append(VERSION)
      .append(",\"w\":").append(number(page.width))
      .append(",\"h\":").append(number(page.height))
      .append(",\"paper\":").append(Json.quote(page.paper))
      .append(",\"strokes\":[")
    page.strokes.forEachIndexed { i, stroke ->
      if (i > 0) sb.append(',')
      encodeStroke(sb, stroke)
    }
    sb.append(']')
    if (page.texts.isNotEmpty()) {
      sb.append(",\"texts\":[")
      page.texts.forEachIndexed { i, t ->
        if (i > 0) sb.append(',')
        sb.append("{\"x\":").append(number(t.x))
          .append(",\"y\":").append(number(t.y))
          .append(",\"w\":").append(number(t.w))
          .append(",\"s\":").append(number(t.size))
          .append(",\"c\":").append(Json.quote(t.color))
          .append(",\"t\":").append(Json.quote(t.text))
          .append(",\"l\":[")
        t.lines.forEachIndexed { k, line ->
          if (k > 0) sb.append(',')
          sb.append(Json.quote(line))
        }
        sb.append(']')
        t.rich?.let { sb.append(",\"r\":").append(Json.quote(it)) }
        sb.append('}')
      }
      sb.append(']')
    }
    sb.append('}')
    return sb.toString()
  }

  fun decode(text: String): DraftPage {
    val root = Json.parse(text) as? Map<*, *> ?: throw IllegalArgumentException("Not a page")
    val version = (root["v"] as? Number)?.toInt()
    require(version == VERSION) { "Not a v3 page (v=$version)" }
    val strokes = (root["strokes"] as? List<*>).orEmpty().map { decodeStroke(it as Map<*, *>) }
    val texts = (root["texts"] as? List<*>).orEmpty().mapNotNull { decodeText(it as? Map<*, *> ?: return@mapNotNull null) }
    return DraftPage(
      width = (root["w"] as? Number)?.toFloat() ?: 1000f,
      height = (root["h"] as? Number)?.toFloat() ?: 1414f,
      paper = root["paper"] as? String ?: "lined",
      strokes = strokes,
      texts = texts,
    )
  }

  private fun decodeText(map: Map<*, *>): DraftText? {
    val text = map["t"] as? String ?: return null
    return DraftText(
      x = (map["x"] as? Number)?.toFloat() ?: 0f,
      y = (map["y"] as? Number)?.toFloat() ?: 0f,
      w = (map["w"] as? Number)?.toFloat() ?: 0f,
      size = (map["s"] as? Number)?.toFloat() ?: 42f,
      color = map["c"] as? String ?: "#1f2933",
      text = text,
      lines = (map["l"] as? List<*>)?.filterIsInstance<String>() ?: text.split('\n'),
      rich = map["r"] as? String,
    )
  }

  private fun encodeStroke(sb: StringBuilder, s: DraftStroke) {
    sb.append("{\"id\":").append(Json.quote(s.id))
      .append(",\"b\":").append(Json.quote(s.brush))
      .append(",\"c\":\"").append(hex8(s.color)).append('"')
      .append(",\"s\":").append(number(s.size))
      .append(",\"tool\":").append(s.tool)
      .append(",\"n\":").append(s.x.size)
      .append(",\"m\":").append(s.channels)
      .append(",\"p\":\"").append(Base64Url.encode(packPoints(s))).append('"')
    s.shape?.let { sh ->
      sb.append(",\"sh\":{\"k\":").append(Json.quote(sh.kind))
        .append(",\"g\":").append(Json.quote(sh.group))
        .append(",\"p\":").append(sh.part)
        .append(",\"b\":[").append(number(sh.x0)).append(',').append(number(sh.y0)).append(',')
        .append(number(sh.x1)).append(',').append(number(sh.y1)).append(']')
        .append(",\"r\":").append(number(sh.corner))
      sh.fill?.let { sb.append(",\"f\":\"").append(hex8(it)).append('"') }
      sb.append('}')
    }
    sb.append('}')
  }

  private fun decodeShape(map: Map<*, *>?): DraftShape? {
    if (map == null) return null
    val box = (map["b"] as? List<*>)?.map { (it as? Number)?.toFloat() ?: 0f } ?: return null
    if (box.size != 4) return null
    return DraftShape(
      kind = map["k"] as? String ?: return null,
      group = map["g"] as? String ?: "",
      part = (map["p"] as? Number)?.toInt() ?: 0,
      x0 = box[0],
      y0 = box[1],
      x1 = box[2],
      y1 = box[3],
      corner = (map["r"] as? Number)?.toFloat() ?: 0f,
      fill = (map["f"] as? String)?.let { parseHex8(it) },
    )
  }

  private fun decodeStroke(map: Map<*, *>): DraftStroke {
    val n = (map["n"] as Number).toInt()
    val channels = (map["m"] as? Number)?.toInt() ?: 0
    val bytes = Base64Url.decode(map["p"] as String)
    val r = ByteReader(bytes)
    val x = FloatArray(n)
    val y = FloatArray(n)
    val t = LongArray(n)
    val pressure = if (channels and PRESSURE != 0) FloatArray(n) else null
    val tilt = if (channels and TILT != 0) FloatArray(n) else null
    val orientation = if (channels and ORIENTATION != 0) FloatArray(n) else null
    var qx = 0L
    var qy = 0L
    var time = 0L
    var qp = 0L
    var qt = 0L
    var qo = 0L
    for (i in 0 until n) {
      qx += r.zigzag()
      qy += r.zigzag()
      time += r.varint()
      x[i] = qx / XY_STEPS
      y[i] = qy / XY_STEPS
      t[i] = time
      if (pressure != null) {
        qp += r.zigzag()
        pressure[i] = qp / FINE_STEPS
      }
      if (tilt != null) {
        qt += r.zigzag()
        tilt[i] = qt / FINE_STEPS
      }
      if (orientation != null) {
        qo += r.zigzag()
        orientation[i] = qo / FINE_STEPS
      }
    }
    return DraftStroke(
      id = map["id"] as? String ?: "",
      brush = map["b"] as? String ?: "fountain/1",
      color = parseHex8(map["c"] as? String ?: "ff000000"),
      size = (map["s"] as? Number)?.toFloat() ?: 3f,
      tool = (map["tool"] as? Number)?.toInt() ?: TOOL_UNKNOWN,
      x = x,
      y = y,
      t = t,
      pressure = pressure,
      tilt = tilt,
      orientation = orientation,
      shape = decodeShape(map["sh"] as? Map<*, *>),
    )
  }

  /** The points of [s] as bytes (see the class comment). */
  fun packPoints(s: DraftStroke): ByteArray {
    val out = ByteWriter(s.x.size * 7 + 8)
    var px = 0L
    var py = 0L
    var pt = 0L
    var pp = 0L
    var ptl = 0L
    var po = 0L
    for (i in s.x.indices) {
      val qx = (s.x[i] * XY_STEPS).roundToLong()
      val qy = (s.y[i] * XY_STEPS).roundToLong()
      out.zigzag(qx - px)
      out.zigzag(qy - py)
      px = qx
      py = qy
      // Time never goes back.
      val time = max(pt, s.t[i])
      out.varint(time - pt)
      pt = time
      s.pressure?.let {
        val q = (it[i] * FINE_STEPS).roundToLong()
        out.zigzag(q - pp)
        pp = q
      }
      s.tilt?.let {
        val q = (it[i] * FINE_STEPS).roundToLong()
        out.zigzag(q - ptl)
        ptl = q
      }
      s.orientation?.let {
        val q = (it[i] * FINE_STEPS).roundToLong()
        out.zigzag(q - po)
        po = q
      }
    }
    return out.toByteArray()
  }

  /**
   * How long the same strokes are in today's format (v1 in mobile/src/lib/ink.ts): points thinned
   * to one every 1.5 page units, rounded to 0.1, and pressure 1-100 per point.
   */
  fun v1Length(strokes: List<DraftStroke>, highlighter: (DraftStroke) -> Boolean): Int {
    var total = 0
    val sb = StringBuilder(4096)
    for (s in strokes) {
      sb.setLength(0)
      sb.append("{\"c\":\"#").append(hex8(s.color).substring(2)).append("\",\"w\":").append(number(s.size))
      if (highlighter(s)) sb.append(",\"h\":1")
      sb.append(",\"p\":[")
      val keep = thinned(s)
      keep.forEachIndexed { k, i ->
        if (k > 0) sb.append(',')
        sb.append(number(round1(s.x[i]))).append(',').append(number(round1(s.y[i])))
      }
      sb.append(']')
      s.pressure?.let { p ->
        sb.append(",\"f\":[")
        keep.forEachIndexed { k, i ->
          if (k > 0) sb.append(',')
          sb.append((p[i] * 100).roundToInt().coerceIn(1, 100))
        }
        sb.append(']')
      }
      sb.append('}')
      total += sb.length + 1
    }
    return total
  }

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
      if (dx * dx + dy * dy >= 1.5f * 1.5f || i == n - 1) {
        keep.add(i)
        lx = s.x[i]
        ly = s.y[i]
      }
    }
    return keep
  }

  private fun round1(v: Float): Float = (v * 10f).roundToInt() / 10f

  /** A number as short as JSON allows: 3 rather than 3.0. */
  fun number(v: Float): String {
    val r = (v * 1000f).roundToLong()
    if (r % 1000L == 0L) return (r / 1000L).toString()
    return (r / 1000.0).toString()
  }

  fun hex8(argb: Int): String {
    val s = Integer.toHexString(argb)
    return "0".repeat(8 - s.length) + s
  }

  fun parseHex8(s: String): Int = java.lang.Long.parseLong(s, 16).toInt()
}

class DraftPage(
  val width: Float,
  val height: Float,
  val paper: String,
  val strokes: List<DraftStroke>,
  val texts: List<DraftText> = emptyList(),
)

/** Typed text, as InkText in mobile/src/lib/ink.ts. color is "#rrggbb". */
class DraftText(
  val x: Float,
  val y: Float,
  val w: Float,
  val size: Float,
  val color: String,
  val text: String,
  val lines: List<String>,
  /** Written with the note's formatting: its lines to draw, as JSON ("r"); null for plain text. */
  val rich: String? = null,
)

/** One stroke, a channel per array. pressure, tilt and orientation are null when not kept. */
class DraftStroke(
  val id: String,
  val brush: String,
  val color: Int,
  val size: Float,
  val tool: Int,
  val x: FloatArray,
  val y: FloatArray,
  val t: LongArray,
  val pressure: FloatArray?,
  val tilt: FloatArray?,
  val orientation: FloatArray?,
  /** Drawn with the shape tool: what shape it is part of ("sh"); null for writing. */
  val shape: DraftShape? = null,
) {
  val channels: Int
    get() = (if (pressure != null) DraftV3.PRESSURE else 0) or
      (if (tilt != null) DraftV3.TILT else 0) or
      (if (orientation != null) DraftV3.ORIENTATION else 0)
}

/** What shape a line drawn with the shape tool is part of ("sh", see [DraftV3]). fill is ARGB; null when not filled. */
class DraftShape(
  val kind: String,
  val group: String,
  val part: Int,
  val x0: Float,
  val y0: Float,
  val x1: Float,
  val y1: Float,
  val corner: Float,
  val fill: Int?,
)

internal class ByteWriter(capacity: Int) {
  private var bytes = ByteArray(max(16, capacity))
  private var size = 0

  fun varint(value: Long) {
    var v = value
    while (true) {
      if (size + 1 > bytes.size) bytes = bytes.copyOf(bytes.size * 2)
      if (v and 0x7FL.inv() == 0L) {
        bytes[size++] = v.toByte()
        return
      }
      bytes[size++] = ((v and 0x7F) or 0x80).toByte()
      v = v ushr 7
    }
  }

  fun zigzag(value: Long) = varint((value shl 1) xor (value shr 63))

  fun toByteArray(): ByteArray = bytes.copyOf(size)
}

internal class ByteReader(private val bytes: ByteArray) {
  private var at = 0

  fun varint(): Long {
    var shift = 0
    var result = 0L
    while (true) {
      require(at < bytes.size) { "Points end too soon" }
      val b = bytes[at++].toInt() and 0xFF
      result = result or ((b and 0x7F).toLong() shl shift)
      if (b and 0x80 == 0) return result
      shift += 7
      require(shift < 64) { "Bad number in points" }
    }
  }

  fun zigzag(): Long {
    val v = varint()
    return (v ushr 1) xor -(v and 1)
  }
}

/** Base64url without padding (java.util.Base64 needs Android 8, the app starts at Android 7). */
internal object Base64Url {
  private const val ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
  private val VALUES = IntArray(128) { -1 }.also { table ->
    ALPHABET.forEachIndexed { i, c -> table[c.code] = i }
  }

  fun encode(data: ByteArray): String {
    val sb = StringBuilder((data.size * 4 + 2) / 3)
    var i = 0
    while (i + 2 < data.size) {
      val n = ((data[i].toInt() and 0xFF) shl 16) or ((data[i + 1].toInt() and 0xFF) shl 8) or (data[i + 2].toInt() and 0xFF)
      sb.append(ALPHABET[(n shr 18) and 63]).append(ALPHABET[(n shr 12) and 63])
        .append(ALPHABET[(n shr 6) and 63]).append(ALPHABET[n and 63])
      i += 3
    }
    val rest = data.size - i
    if (rest == 1) {
      val n = (data[i].toInt() and 0xFF) shl 16
      sb.append(ALPHABET[(n shr 18) and 63]).append(ALPHABET[(n shr 12) and 63])
    } else if (rest == 2) {
      val n = ((data[i].toInt() and 0xFF) shl 16) or ((data[i + 1].toInt() and 0xFF) shl 8)
      sb.append(ALPHABET[(n shr 18) and 63]).append(ALPHABET[(n shr 12) and 63]).append(ALPHABET[(n shr 6) and 63])
    }
    return sb.toString()
  }

  fun decode(text: String): ByteArray {
    val out = ByteArray(text.length * 3 / 4)
    var size = 0
    var buffer = 0
    var bits = 0
    for (c in text) {
      val v = if (c.code < 128) VALUES[c.code] else -1
      require(v >= 0) { "Bad character in points" }
      buffer = (buffer shl 6) or v
      bits += 6
      if (bits >= 8) {
        bits -= 8
        out[size++] = (buffer shr bits).toByte()
      }
    }
    return if (size == out.size) out else out.copyOf(size)
  }
}

/** Just enough JSON for the draft: objects, arrays, strings, numbers, true, false and null. */
internal object Json {
  fun quote(s: String): String {
    val sb = StringBuilder(s.length + 2)
    sb.append('"')
    for (c in s) {
      when {
        c == '"' -> sb.append("\\\"")
        c == '\\' -> sb.append("\\\\")
        c < ' ' -> sb.append(String.format("\\u%04x", c.code))
        else -> sb.append(c)
      }
    }
    return sb.append('"').toString()
  }

  fun parse(text: String): Any? {
    val p = Parser(text)
    val value = p.value()
    p.space()
    require(p.at == text.length) { "Extra text after JSON" }
    return value
  }

  private class Parser(val s: String) {
    var at = 0

    fun space() {
      while (at < s.length && s[at].isWhitespace()) at++
    }

    fun value(): Any? {
      space()
      require(at < s.length) { "JSON ends too soon" }
      return when (val c = s[at]) {
        '{' -> obj()
        '[' -> array()
        '"' -> string()
        't' -> word("true", true)
        'f' -> word("false", false)
        'n' -> word("null", null)
        else -> if (c == '-' || c.isDigit()) number() else throw IllegalArgumentException("Bad JSON at $at")
      }
    }

    private fun word(w: String, v: Any?): Any? {
      require(s.startsWith(w, at)) { "Bad JSON at $at" }
      at += w.length
      return v
    }

    private fun obj(): Map<String, Any?> {
      val map = LinkedHashMap<String, Any?>()
      at++
      space()
      if (s[at] == '}') {
        at++
        return map
      }
      while (true) {
        space()
        val key = string()
        space()
        require(s[at] == ':') { "Expected : at $at" }
        at++
        map[key] = value()
        space()
        when (s[at++]) {
          ',' -> continue
          '}' -> return map
          else -> throw IllegalArgumentException("Bad JSON object at $at")
        }
      }
    }

    private fun array(): List<Any?> {
      val list = ArrayList<Any?>()
      at++
      space()
      if (s[at] == ']') {
        at++
        return list
      }
      while (true) {
        list.add(value())
        space()
        when (s[at++]) {
          ',' -> continue
          ']' -> return list
          else -> throw IllegalArgumentException("Bad JSON array at $at")
        }
      }
    }

    private fun string(): String {
      require(s[at] == '"') { "Expected a string at $at" }
      at++
      val sb = StringBuilder()
      while (true) {
        val c = s[at++]
        when (c) {
          '"' -> return sb.toString()
          '\\' -> {
            when (val e = s[at++]) {
              '"', '\\', '/' -> sb.append(e)
              'b' -> sb.append('\b')
              'f' -> sb.append('\u000C')
              'n' -> sb.append('\n')
              'r' -> sb.append('\r')
              't' -> sb.append('\t')
              'u' -> {
                sb.append(s.substring(at, at + 4).toInt(16).toChar())
                at += 4
              }
              else -> throw IllegalArgumentException("Bad escape at $at")
            }
          }
          else -> sb.append(c)
        }
      }
    }

    private fun number(): Double {
      val start = at
      while (at < s.length && (s[at].isDigit() || s[at] in "+-.eE")) at++
      return s.substring(start, at).toDouble()
    }
  }
}
