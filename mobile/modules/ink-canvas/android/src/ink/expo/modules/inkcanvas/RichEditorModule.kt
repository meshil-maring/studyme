package expo.modules.inkcanvas

import expo.modules.inkcanvas.editor.RichEditorView
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * A text box that shows a note formatted as it is typed (marks hidden, bullets, checkboxes, boxes,
 * tables drawn): see editor/RichEditText.kt. Production builds leave it out, like the ink page.
 */
class RichEditorModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RichEditor")

    // The box can keep room for tables drawn over it, and be a table's cell (older builds can't).
    Constant("tableGaps") { 1 }

    // Keyboard.dismiss() only knows React Native's own text boxes.
    AsyncFunction("blurFocused") { RichEditorView.blurFocused() }.runOnQueue(Queues.MAIN)

    View(RichEditorView::class) {
      // Not "onFocus"/"onBlur": React Native has those for every Android view already, as events
      // that bubble, and a view's own event can't have the name of one (the screen stops).
      Events("onChangeText", "onSelectionChange", "onFocusChange", "onContentSize", "onTableGaps", "onTableEnter")

      Prop("value") { view: RichEditorView, value: String? ->
        view.value = value ?: ""
      }
      Prop("eventCount") { view: RichEditorView, count: Int? ->
        view.valueCount = count ?: 0
      }
      Prop("selection") { view: RichEditorView, selection: Map<String, Double>? ->
        val start = selection?.get("start")?.toInt()
        val end = selection?.get("end")?.toInt()
        view.selection = if (start != null && end != null) intArrayOf(start, end) else null
      }
      Prop("colors") { view: RichEditorView, colors: Map<String, Double>? ->
        view.setTheme(colors)
      }
      Prop("fontSize") { view: RichEditorView, size: Float? ->
        view.fontSize = size ?: 18f
        view.lookChanged()
      }
      Prop("fontScaling") { view: RichEditorView, on: Boolean? ->
        view.fontScaling = on ?: true
        view.lookChanged()
      }
      Prop("lineHeight") { view: RichEditorView, ratio: Float? ->
        view.lineRatio = ratio?.takeIf { it > 0f }
        view.lookChanged()
      }
      Prop("fontFamily") { view: RichEditorView, family: String? ->
        view.fontFamily = family
        view.lookChanged()
      }
      Prop("placeholder") { view: RichEditorView, text: String? ->
        view.editor.hint = text
      }
      Prop("placeholderColor") { view: RichEditorView, color: Double? ->
        if (color != null) view.editor.setHintTextColor(color.toLong().toInt())
      }
      Prop("editable") { view: RichEditorView, on: Boolean? ->
        val editable = on ?: true
        view.editor.isEnabled = editable
        view.editor.isFocusableInTouchMode = editable
      }
      Prop("maxLength") { view: RichEditorView, max: Int? ->
        view.editor.setMaxLength(max)
      }
      Prop("autoFocus") { view: RichEditorView, on: Boolean? ->
        view.autoFocus = on ?: false
      }
      Prop("cellAlign") { view: RichEditorView, align: Int? ->
        view.setCell(align, view.editor.styler.cellBold)
      }
      Prop("cellBold") { view: RichEditorView, bold: Boolean? ->
        view.setCell(view.editor.styler.cellAlign, bold ?: false)
      }
      Prop("tableGaps") { view: RichEditorView, heights: List<Float>? ->
        view.setTableGaps(heights)
      }

      OnViewDidUpdateProps { view: RichEditorView ->
        view.applyProps()
      }

      AsyncFunction("focus") { view: RichEditorView -> view.post { view.focus() } }
      AsyncFunction("blur") { view: RichEditorView -> view.post { view.blur() } }
    }
  }
}
