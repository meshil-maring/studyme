package expo.modules.inkcanvas

import android.graphics.Color
import expo.modules.inkcanvas.core.InkSurface
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Proof of concept: a handwriting page drawn natively with AndroidX Ink (see
 * docs/handwriting/NATIVE_INK_ASSESSMENT.md). Only a development screen uses it.
 */
class InkCanvasModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("InkCanvas")

    View(InkCanvasView::class) {
      Events("onStrokesChanged", "onHistory", "onStats", "onSelection", "onTextTap", "onCamera")

      Prop("tool") { view: InkCanvasView, value: String? ->
        view.surface.tool = value ?: InkSurface.TOOL_DRAW
      }
      Prop("brush") { view: InkCanvasView, value: String? ->
        view.surface.brushKind = value ?: "fountain"
      }
      Prop("shape") { view: InkCanvasView, value: String? ->
        view.surface.shape = value ?: "rectangle"
      }
      Prop("shapeFill") { view: InkCanvasView, value: Boolean? ->
        view.surface.shapeFill = value ?: false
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
      // The typing box over the page: it opens on a text (0: a new one), then gives the text back.
      AsyncFunction("beginTextEdit") { view: InkCanvasView, id: Double -> onMain(view) { beginTextEdit(id.toLong()) } }
      AsyncFunction("finishTextEdit") { view: InkCanvasView, id: Double, fields: Map<String, Any?> ->
        onMain(view) { finishTextEdit(id.toLong(), fields) }
      }
      AsyncFunction("scrollPage") { view: InkCanvasView, dy: Double, room: Double ->
        onMain(view) { scrollPage(dy.toFloat(), room.toFloat()) }
      }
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

  private fun parseColor(value: String?): Int = try {
    if (value.isNullOrEmpty()) Color.BLACK else Color.parseColor(value)
  } catch (_: IllegalArgumentException) {
    Color.BLACK
  }
}
