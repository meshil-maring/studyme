package expo.modules.inkcanvas.editor

import android.content.Context
import android.graphics.Typeface
import android.util.TypedValue
import com.facebook.react.common.assets.ReactFontManager
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.lang.ref.WeakReference
import kotlin.math.roundToInt

/**
 * The React Native view of the rich text box (RichEditText). Its text is the app's: the app sends
 * it with the count of the box's changes it has seen, and text sent before the box's latest change
 * is left (the student typed on meanwhile), as React Native's own text boxes do.
 */
class RichEditorView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true

  internal val editor = RichEditText(context)

  private val onChangeText by EventDispatcher()
  private val onSelectionChange by EventDispatcher()
  private val onFocusChange by EventDispatcher()
  private val onContentSize by EventDispatcher()
  private val onTableGaps by EventDispatcher()
  private val onTableEnter by EventDispatcher()

  /** How many changes the student made here. */
  private var changes = 0

  // Props are kept until they have all come, then put on together (the text before the cursor).
  internal var value: String? = null
  internal var valueCount = 0
  internal var selection: IntArray? = null
  private var lookChanged = false
  private var tablesChanged = false
  internal var fontSize = 18f
  internal var fontScaling = true
  internal var lineRatio: Float? = null
  internal var fontFamily: String? = null
  internal var autoFocus = false
  private var focusedOnce = false

  private val density = resources.displayMetrics.density

  init {
    editor.listener = object : RichEditText.Listener {
      override fun textChanged(text: String) {
        changes++
        onChangeText(mapOf("text" to text, "eventCount" to changes))
      }

      override fun selectionChanged(start: Int, end: Int) {
        onSelectionChange(mapOf("start" to start, "end" to end))
      }

      override fun focusChanged(focused: Boolean) {
        if (focused) {
          focusedView = WeakReference(this@RichEditorView)
        } else if (focusedView?.get() === this@RichEditorView) {
          focusedView = null
        }
        onFocusChange(mapOf("focused" to focused))
      }

      override fun sizeChanged(height: Int, width: Int) {
        onContentSize(mapOf("height" to height / density, "width" to width / density))
      }

      override fun gapsMoved(places: List<Pair<Int, Int>>) {
        onTableGaps(mapOf("places" to places.map { (top, left) -> mapOf("top" to top / density, "left" to left / density) }))
      }

      override fun tableEntered(table: Int) {
        onTableEnter(mapOf("table" to table))
      }
    }
    editor.keepsFocusToItself = true
    addView(editor, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  internal fun setTheme(colors: Map<String, Double>?) {
    val c = colors ?: emptyMap()
    fun color(name: String, fallback: Int) = c[name]?.toLong()?.toInt() ?: fallback
    val d = EditorTheme()
    editor.styler.theme = EditorTheme(
      text = color("text", d.text),
      accent = color("accent", d.accent),
      secondary = color("secondary", d.secondary),
      faint = color("faint", d.faint),
      link = color("link", d.link),
      highlight = color("highlight", d.highlight),
      code = color("code", d.code),
      line = color("line", d.line),
      chipFill = color("chipFill", d.chipFill),
      chipInk = color("chipInk", d.chipInk),
      tick = color("tick", d.tick),
      goodFill = color("goodFill", d.goodFill),
      goodBar = color("goodBar", d.goodBar),
      badFill = color("badFill", d.badFill),
      badBar = color("badBar", d.badBar),
      noteFill = color("noteFill", d.noteFill),
      noteBar = color("noteBar", d.noteBar),
    )
    val theme = editor.styler.theme
    editor.setTextColor(theme.text)
    editor.setCursorColor(color("cursor", theme.accent))
    lookChanged = true
  }

  internal fun lookChanged() {
    lookChanged = true
  }

  /** The box is a table's cell (`align` null: it isn't). */
  internal fun setCell(align: Int?, bold: Boolean) {
    val styler = editor.styler
    if (styler.cellAlign == align && styler.cellBold == bold) return
    styler.cellAlign = align
    styler.cellBold = bold
    tablesChanged = true
  }

  /** The room to keep for each table of the text (dp); null: the box draws them itself. */
  internal fun setTableGaps(heights: List<Float>?) {
    val gaps = heights?.map { (it * density).roundToInt() }
    if (editor.styler.gaps == gaps) return
    editor.styler.gaps = gaps
    tablesChanged = true
  }

  /** All the props have come: the look first, then the text, then the cursor. */
  internal fun applyProps() {
    if (tablesChanged && !lookChanged) {
      editor.restyle(false)
      editor.reportHeight()
    }
    tablesChanged = false
    if (lookChanged) {
      lookChanged = false
      val unit = if (fontScaling) TypedValue.COMPLEX_UNIT_SP else TypedValue.COMPLEX_UNIT_DIP
      editor.setTextSize(unit, fontSize)
      editor.typeface = fontFamily?.let {
        try {
          ReactFontManager.getInstance().getTypeface(it, Typeface.NORMAL, context.assets)
        } catch (_: RuntimeException) {
          null
        }
      } ?: Typeface.DEFAULT
      editor.styler.textSize = editor.textSize
      editor.styler.lineRatio = lineRatio
      editor.restyle(true)
      editor.reportHeight()
    }
    value?.let { text ->
      value = null
      // Sent before the student's latest change: it would undo what was typed since.
      if (valueCount < changes) {
        selection = null
        return@let
      }
      editor.setTextFromApp(text)
    }
    selection?.let { (start, end) ->
      selection = null
      editor.setSelectionFromApp(start, end)
    }
    if (autoFocus && !focusedOnce) {
      focusedOnce = true
      post {
        // The cursor at the end of what is there.
        val length = editor.text?.length ?: 0
        if (editor.selectionStart <= 0) editor.setSelection(length)
        editor.focusFromApp()
      }
    }
  }

  fun focus() = editor.focusFromApp()

  fun blur() = editor.blurFromApp()

  companion object {
    /** The box that has the cursor, for the app's "keyboard down" (Keyboard.dismiss() doesn't know it). */
    private var focusedView: WeakReference<RichEditorView>? = null

    fun blurFocused() {
      focusedView?.get()?.blur()
    }
  }
}
