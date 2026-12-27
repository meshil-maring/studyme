package expo.modules.inkcanvas.brushes

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.Color
import androidx.ink.brush.Brush
import androidx.ink.brush.BrushBehavior
import androidx.ink.brush.BrushFamily
import androidx.ink.brush.BrushPaint
import androidx.ink.brush.BrushTip
import androidx.ink.brush.ExperimentalInkCustomBrushApi
import androidx.ink.brush.InputToolType
import androidx.ink.brush.SelfOverlap
import androidx.ink.brush.StockBrushes
import androidx.ink.brush.TextureBitmapStore
import androidx.ink.storage.decode
import androidx.ink.storage.encode
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.Random
import kotlin.math.roundToInt

/**
 * The pens of the native page.
 *
 * Three are our own (fountain pen, ballpoint, pencil); the highlighter and, for comparison, the
 * marker and pressure pen are AndroidX Ink's stock brushes. Our own brushes are built in code and
 * then written out and read back as data, as a saved brush would be: that is the way custom brushes
 * should come into the app later (AndroidX Ink 1.0 marks the classes that build them in code as
 * experimental and internal).
 */
@OptIn(ExperimentalInkCustomBrushApi::class)
@SuppressLint("RestrictedApi")
internal class InkBrushes {
  /** The pencil's paper grain, the only texture. */
  private val grain: Bitmap = makeGrain()

  val textures = TextureBitmapStore { id -> if (id == GRAIN_ID) grain else null }

  private val stockMarker by lazy { StockBrushes.marker() }
  private val stockPen by lazy { StockBrushes.pressurePen() }
  private val stockHighlighter by lazy { StockBrushes.highlighter(SelfOverlap.DISCARD) }

  /** Our own brushes after the round trip through saved data. */
  private val custom = LinkedHashMap<String, BrushFamily>()

  /** Saved size of each of our brushes, in bytes. */
  val savedSizes = LinkedHashMap<String, Int>()

  /** Why a brush could not be read back from saved data, if it could not (the coded one is used). */
  var savedError: String? = null
    private set

  init {
    for (kind in listOf(FOUNTAIN, BALLPOINT, PENCIL)) {
      // A brush that can't be built or read back must not stop the page opening: the stock brush
      // nearest to it stands in (or the coded one), and the stats say what went wrong.
      val family = try {
        when (kind) {
          FOUNTAIN -> fountain()
          BALLPOINT -> ballpoint()
          else -> pencil()
        }
      } catch (e: Throwable) {
        savedError = "$kind: ${e.message ?: e.javaClass.simpleName}"
        if (kind == BALLPOINT) stockMarker else stockPen
      }
      custom[kind] = if (family === stockMarker || family === stockPen) {
        family
      } else {
        try {
          val out = ByteArrayOutputStream()
          family.encode(out, textures)
          val bytes = out.toByteArray()
          savedSizes[kind] = bytes.size
          BrushFamily.decode(ByteArrayInputStream(bytes)) { id, _ -> id }
        } catch (e: Throwable) {
          savedError = "$kind (saved): ${e.message ?: e.javaClass.simpleName}"
          family
        }
      }
    }
  }

  /**
   * The colour a new line of [kind] gets: [color] (its own alpha kept) made as see-through as the
   * pen is (a highlighter shows the writing under it) and as [opacity] asks.
   */
  fun lineColor(kind: String, color: Int, opacity: Float): Int {
    val base = when (kind) {
      HIGHLIGHTER -> HIGHLIGHTER_ALPHA
      PENCIL -> PENCIL_ALPHA
      else -> 1f
    }
    val alpha = (Color.alpha(color) / 255f * base * opacity.coerceIn(0.05f, 1f) * 255f).roundToInt().coerceIn(1, 255)
    return (color and 0x00FFFFFF) or (alpha shl 24)
  }

  /**
   * How wide a new line of [kind] is when the toolbar asks for [size]: a fountain pen's nib is
   * broader than a ballpoint's, so the same toolbar size shows each pen's own line.
   */
  fun lineSize(kind: String, size: Float, stock: Boolean): Float = when {
    // The stock brushes being compared keep the toolbar's size.
    stock -> size
    kind == FOUNTAIN -> size * FOUNTAIN_SCALE
    kind == BALLPOINT -> size * BALLPOINT_SCALE
    else -> size
  }

  /** The toolbar size a line of [kind] [size] page units wide was drawn at: [lineSize] the other way. */
  fun toolbarSize(kind: String, size: Float): Float = when (kind) {
    FOUNTAIN -> size / FOUNTAIN_SCALE
    BALLPOINT -> size / BALLPOINT_SCALE
    else -> size
  }

  /** How solid a line of [kind] in [argb] was asked to be (0 to 1): [lineColor] the other way. */
  fun opacityOf(kind: String, argb: Int): Float {
    val base = when (kind) {
      HIGHLIGHTER -> HIGHLIGHTER_ALPHA
      PENCIL -> PENCIL_ALPHA
      else -> 1f
    }
    return (Color.alpha(argb) / 255f / base).coerceIn(0f, 1f)
  }

  /** The brush for a line of [kind] in [argb] exactly (see [lineColor]), [size] page units wide (see [lineSize]). */
  fun brush(kind: String, argb: Int, size: Float, stock: Boolean): Brush =
    Brush.createWithColorIntArgb(family(kind, stock), argb, size.coerceIn(0.5f, 200f), EPSILON)

  /** The pen a saved brush name (see [savedName]) stands for. */
  fun kindOf(savedName: String): String = when (savedName.substringBefore('/')) {
    "highlighter" -> HIGHLIGHTER
    "ink.marker" -> MARKER
    "ink.pressure-pen" -> PRESSURE_PEN
    BALLPOINT -> BALLPOINT
    PENCIL -> PENCIL
    else -> FOUNTAIN
  }

  /** The brush family for [kind]; with [stock], the stock family closest to it, for comparison. */
  fun family(kind: String, stock: Boolean): BrushFamily = when {
    kind == HIGHLIGHTER -> stockHighlighter
    kind == MARKER -> stockMarker
    kind == PRESSURE_PEN -> stockPen
    stock && kind == FOUNTAIN -> stockPen
    stock && kind == BALLPOINT -> stockMarker
    else -> custom[kind] ?: custom.getValue(FOUNTAIN)
  }

  /** The name and version a stroke of [kind] keeps in the draft format. */
  fun savedName(kind: String, stock: Boolean): String = when {
    kind == HIGHLIGHTER -> "highlighter/1"
    kind == MARKER || (stock && kind == BALLPOINT) -> "ink.marker/1"
    kind == PRESSURE_PEN || (stock && kind == FOUNTAIN) -> "ink.pressure-pen/1"
    else -> "$kind/$VERSION"
  }

  // The three pens must look different at the toolbar's sizes (a 3.5-unit line is about 4 pixels
  // on a phone) and with a finger too, which gives no pressure. So two of them also answer to how
  // fast the line is drawn, in brush widths a second, so that a saved line looks the same on any
  // screen. With the page as wide as a phone, writing with a finger runs at about 60 to 200 of
  // those, a slow careful line under 40. Size effects multiply together (Ink keeps each line
  // under twice its width), so the tapers are mild enough that a dot still shows.

  /**
   * A fountain pen: a flat nib held at 40°, rising to the right as a right-handed writer holds
   * it, so lines along the nib are hairlines and lines across it are over three times as wide.
   * Fast lines are thinner, both ends taper a little, and with a pen, pressure makes the line much
   * wider.
   */
  private fun fountain() = BrushFamily(
    tip = BrushTip(
      scaleX = 1f,
      scaleY = 0.3f,
      cornerRounding = 0.5f,
      // From the x axis towards the y axis, and the page's y goes down: so this is up and right.
      rotationDegrees = -40f,
      behaviors = listOf(
        BrushBehavior(
          source = BrushBehavior.Source.NORMALIZED_PRESSURE,
          target = BrushBehavior.Target.SIZE_MULTIPLIER,
          sourceValueRangeStart = 0f,
          sourceValueRangeEnd = 1f,
          targetModifierRangeStart = 0.45f,
          targetModifierRangeEnd = 1.5f,
          responseTimeMillis = 25L,
          enabledToolTypes = setOf(InputToolType.STYLUS),
        ),
        BrushBehavior(
          source = BrushBehavior.Source.SPEED_IN_MULTIPLES_OF_BRUSH_SIZE_PER_SECOND,
          target = BrushBehavior.Target.SIZE_MULTIPLIER,
          sourceValueRangeStart = 30f,
          sourceValueRangeEnd = 250f,
          targetModifierRangeStart = 1f,
          targetModifierRangeEnd = 0.55f,
          responseTimeMillis = 40L,
        ),
        BrushBehavior(
          source = BrushBehavior.Source.DISTANCE_TRAVELED_IN_MULTIPLES_OF_BRUSH_SIZE,
          target = BrushBehavior.Target.SIZE_MULTIPLIER,
          sourceValueRangeStart = 0f,
          sourceValueRangeEnd = 1f,
          targetModifierRangeStart = 0.7f,
          targetModifierRangeEnd = 1f,
        ),
        BrushBehavior(
          source = BrushBehavior.Source.DISTANCE_REMAINING_IN_MULTIPLES_OF_BRUSH_SIZE,
          target = BrushBehavior.Target.SIZE_MULTIPLIER,
          sourceValueRangeStart = 0f,
          sourceValueRangeEnd = 2f,
          targetModifierRangeStart = 0.55f,
          targetModifierRangeEnd = 1f,
        ),
      ),
    ),
    paint = BrushPaint(),
    clientBrushFamilyId = "studyme/fountain/$VERSION",
  )

  /**
   * A ballpoint: a fine, round, even line, the same at any speed and in any direction. A pen's
   * pressure only makes it a little wider and darker. It is the plain one to compare the others
   * with.
   */
  private fun ballpoint() = BrushFamily(
    tip = BrushTip(
      behaviors = listOf(
        BrushBehavior(
          source = BrushBehavior.Source.NORMALIZED_PRESSURE,
          target = BrushBehavior.Target.SIZE_MULTIPLIER,
          sourceValueRangeStart = 0f,
          sourceValueRangeEnd = 1f,
          targetModifierRangeStart = 0.9f,
          targetModifierRangeEnd = 1.08f,
          responseTimeMillis = 20L,
          enabledToolTypes = setOf(InputToolType.STYLUS),
        ),
        BrushBehavior(
          source = BrushBehavior.Source.NORMALIZED_PRESSURE,
          target = BrushBehavior.Target.OPACITY_MULTIPLIER,
          sourceValueRangeStart = 0f,
          sourceValueRangeEnd = 0.6f,
          targetModifierRangeStart = 0.85f,
          targetModifierRangeEnd = 1f,
          responseTimeMillis = 20L,
          enabledToolTypes = setOf(InputToolType.STYLUS),
        ),
      ),
    ),
    paint = BrushPaint(),
    clientBrushFamilyId = "studyme/ballpoint/$VERSION",
  )

  /**
   * A pencil: grey and grainy, with the paper showing through in specks. Fast lines are lighter,
   * and with a pen, a light touch gives a light, thin line.
   */
  private fun pencil() = BrushFamily(
    tip = BrushTip(
      behaviors = listOf(
        BrushBehavior(
          source = BrushBehavior.Source.NORMALIZED_PRESSURE,
          target = BrushBehavior.Target.OPACITY_MULTIPLIER,
          sourceValueRangeStart = 0f,
          sourceValueRangeEnd = 1f,
          targetModifierRangeStart = 0.3f,
          targetModifierRangeEnd = 1f,
          responseTimeMillis = 30L,
          enabledToolTypes = setOf(InputToolType.STYLUS),
        ),
        BrushBehavior(
          source = BrushBehavior.Source.NORMALIZED_PRESSURE,
          target = BrushBehavior.Target.SIZE_MULTIPLIER,
          sourceValueRangeStart = 0f,
          sourceValueRangeEnd = 1f,
          targetModifierRangeStart = 0.8f,
          targetModifierRangeEnd = 1.15f,
          responseTimeMillis = 30L,
          enabledToolTypes = setOf(InputToolType.STYLUS),
        ),
        BrushBehavior(
          source = BrushBehavior.Source.SPEED_IN_MULTIPLES_OF_BRUSH_SIZE_PER_SECOND,
          target = BrushBehavior.Target.OPACITY_MULTIPLIER,
          sourceValueRangeStart = 40f,
          sourceValueRangeEnd = 320f,
          targetModifierRangeStart = 1f,
          targetModifierRangeEnd = 0.55f,
          responseTimeMillis = 40L,
        ),
      ),
    ),
    paint = BrushPaint(
      textureLayers = listOf(
        BrushPaint.TextureLayer(
          clientTextureId = GRAIN_ID,
          sizeX = GRAIN_SIZE,
          sizeY = GRAIN_SIZE,
        ),
      ),
    ),
    clientBrushFamilyId = "studyme/pencil/$VERSION",
  )

  companion object {
    const val FOUNTAIN = "fountain"
    const val BALLPOINT = "ballpoint"
    const val PENCIL = "pencil"
    const val HIGHLIGHTER = "highlighter"

    const val MARKER = "marker"
    const val PRESSURE_PEN = "pressure-pen"

    /** As in mobile/src/lib/ink.ts. */
    const val HIGHLIGHTER_ALPHA = 0.35f

    /** The pencil's own, before its grain, which makes it lighter still (about 0.6 in all). */
    const val PENCIL_ALPHA = 0.9f

    /** How close two points can be and still count as different, in page units. */
    const val EPSILON = 0.08f

    /**
     * The version kept with each line of our own pens (see [savedName]). 2 since 2026-12-24, when
     * the pens were made to look different without pressure; nothing with version 1 was saved.
     */
    private const val VERSION = 2

    /** A fountain pen's line is this much wider than the toolbar size (see [lineSize]) ... */
    private const val FOUNTAIN_SCALE = 1.3f

    /** ... and a ballpoint's this much narrower. */
    private const val BALLPOINT_SCALE = 0.8f

    private const val GRAIN_ID = "studyme/pencil-grain"
    private const val GRAIN_PIXELS = 256

    /**
     * One tile of grain covers this much of the page (page units). On a phone at zoom 1, a grain
     * pixel is then about two screen pixels, big enough for the specks to show on a thin line.
     */
    private const val GRAIN_SIZE = 440f

    /**
     * White grain whose alpha varies: about one pixel in seven is clear, where the paper shows
     * through, nearly half are solid, and the rest are in between (0.66 on average). It tiles, so
     * its edges meet.
     */
    private fun makeGrain(): Bitmap {
      val n = GRAIN_PIXELS
      val random = Random(7)
      val fine = FloatArray(n * n) { random.nextFloat() }
      // A coarser grain: random values every 8 pixels, blended between.
      val step = 8
      val cells = n / step
      val coarse = FloatArray(cells * cells) { random.nextFloat() }
      val pixels = IntArray(n * n)
      for (y in 0 until n) {
        for (x in 0 until n) {
          val cx = x / step
          val cy = y / step
          val fx = (x % step) / step.toFloat()
          val fy = (y % step) / step.toFloat()
          val a = coarse[cy * cells + cx]
          val b = coarse[cy * cells + (cx + 1) % cells]
          val c = coarse[((cy + 1) % cells) * cells + cx]
          val d = coarse[((cy + 1) % cells) * cells + (cx + 1) % cells]
          val smooth = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy
          val m = 0.65f * fine[y * n + x] + 0.35f * smooth
          val v = ((m - 0.27f) / 0.25f).coerceIn(0f, 1f)
          val alpha = (v * 255f).roundToInt().coerceIn(0, 255)
          pixels[y * n + x] = (alpha shl 24) or 0xFFFFFF
        }
      }
      return Bitmap.createBitmap(pixels, n, n, Bitmap.Config.ARGB_8888)
    }
  }
}
