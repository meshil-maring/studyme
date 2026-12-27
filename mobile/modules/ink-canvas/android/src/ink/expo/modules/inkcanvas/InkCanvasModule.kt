package expo.modules.inkcanvas

import android.graphics.Color
import expo.modules.inkcanvas.core.InkSurface
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * A handwriting page drawn natively with AndroidX Ink (see docs/handwriting/NATIVE_INK_ASSESSMENT.md):
 * handwritten notes' pages in builds that have it, and the development test screen.
 */
class InkCanvasModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("InkCanvas")

    // 1: the page opens and saves notes' pages (loadPage, pageEvents). Builds before it don't have
    // it, so the app knows to leave notes on its own page there.
    Constant("notePages") { 1 }

    View(InkCanvasView::class) {
      Events("onStrokesChanged", "onHistory", "onStats", "onSelection", "onTextTap", "onCamera", "onColorPick", "onPageChanged")

      Prop("tool") { view: InkCanvasView, value: String? ->
        view.surface.tool = value ?: InkSurface.TOOL_DRAW
      }
      Prop("brush") { view: InkCanvasView, value: String? ->
        view.surface.brushKind = value ?: "fountain"
      }
      Prop("shape") { view: InkCanvasView, value: String? ->
        view.surface.shape = value ?: "rectangle"
      }
      // The colour new closed shapes are filled with, "#aarrggbb" or "#rrggbb"; empty: not filled.
      Prop("shapeFill") { view: InkCanvasView, value: String? ->
        view.surface.shapeFill = if (value.isNullOrEmpty()) null else parseColorOrNull(value)
      }
      Prop("color") { view: InkCanvasView, value: String? ->
        view.surface.color = parseColor(value)
      }
      Prop("size") { view: InkCanvasView, value: Float? ->
        view.surface.size = value ?: 3f
      }
      Prop("opacity") { view: InkCanvasView, value: Float? ->
        view.surface.opacity = value ?: 1f
      }
      Prop("eraserSize") { view: InkCanvasView, value: Float? ->
        view.surface.eraserSize = value ?: 12f
      }
      Prop("paper") { view: InkCanvasView, value: String? ->
        view.surface.setPaper(value ?: "lined")
      }
      Prop("pageHeight") { view: InkCanvasView, value: Float? ->
        view.surface.setPageHeight(value ?: 1414f)
      }
      Prop("penOnly") { view: InkCanvasView, value: Boolean? ->
        view.surface.penOnly = value ?: false
      }
      Prop("stockBrushes") { view: InkCanvasView, value: Boolean? ->
        view.surface.stockBrushes = value ?: false
      }
      Prop("cache") { view: InkCanvasView, value: Boolean? ->
        view.surface.setCache(value ?: true)
      }
      Prop("prediction") { view: InkCanvasView, value: Boolean? ->
        view.surface.prediction = value ?: true
      }
      Prop("pageEvents") { view: InkCanvasView, value: Boolean? ->
        view.surface.pageEvents = value ?: false
      }

      // Results come back as onStats events, so these only start the work (on the main thread).
      AsyncFunction("undo") { view: InkCanvasView -> onMain(view) { undo() } }
      AsyncFunction("redo") { view: InkCanvasView -> onMain(view) { redo() } }
      AsyncFunction("clear") { view: InkCanvasView -> onMain(view) { clear() } }
      AsyncFunction("fill") { view: InkCanvasView, count: Int -> onMain(view) { fill(count) } }
      AsyncFunction("exportDraft") { view: InkCanvasView -> onMain(view) { exportDraft() } }
      AsyncFunction("reloadDraft") { view: InkCanvasView -> onMain(view) { reloadDraft() } }
      AsyncFunction("deleteSelection") { view: InkCanvasView -> onMain(view) { deleteSelection() } }
      AsyncFunction("duplicateSelection") { view: InkCanvasView -> onMain(view) { duplicateSelection() } }
      AsyncFunction("deselect") { view: InkCanvasView -> onMain(view) { deselect() } }
      // The selected shapes' fill ("fill": "#aarrggbb", "" for none) and corners ("corner": 0 to 1).
      AsyncFunction("styleSelection") { view: InkCanvasView, fields: Map<String, Any?> ->
        onMain(view) { styleSelection(fields) }
      }
      // The typing box over the page: it opens on a text (0: a new one), then gives the text back.
      AsyncFunction("beginTextEdit") { view: InkCanvasView, id: Double -> onMain(view) { beginTextEdit(id.toLong()) } }
      AsyncFunction("finishTextEdit") { view: InkCanvasView, id: Double, fields: Map<String, Any?> ->
        onMain(view) { finishTextEdit(id.toLong(), fields) }
      }
      AsyncFunction("scrollPage") { view: InkCanvasView, dy: Double, room: Double ->
        onMain(view) { scrollPage(dy.toFloat(), room.toFloat()) }
      }
      // A note's page, in the app's format (see InkV1): it replaces what is on the page, and its undo.
      AsyncFunction("loadPage") { view: InkCanvasView, json: String, seq: Int -> onMain(view) { loadPage(json, seq) } }
      AsyncFunction("requestStats") { view: InkCanvasView -> onMain(view) { requestStats() } }
      AsyncFunction("resetStats") { view: InkCanvasView -> onMain(view) { resetStats() } }

      OnViewDestroys { view: InkCanvasView ->
        view.surface.release()
      }
    }
  }

  private fun onMain(view: InkCanvasView, block: InkSurface.() -> Unit) {
    view.surface.post { view.surface.block() }
  }

  private fun parseColor(value: String?): Int = if (value.isNullOrEmpty()) Color.BLACK else parseColorOrNull(value) ?: Color.BLACK

  private fun parseColorOrNull(value: String): Int? = try {
    Color.parseColor(value)
  } catch (_: IllegalArgumentException) {
    null
  }
}
