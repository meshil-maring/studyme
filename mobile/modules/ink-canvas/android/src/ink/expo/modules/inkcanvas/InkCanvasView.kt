package expo.modules.inkcanvas

import android.content.Context
import expo.modules.inkcanvas.core.InkSurface
import expo.modules.inkcanvas.core.InkSurfaceListener
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/** The React Native view: holds the native page and passes its news on as events. */
class InkCanvasView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  // The page adds views of its own while running (for low-latency drawing), which must be laid out.
  override val shouldUseAndroidLayout = true

  internal val surface = InkSurface(context)

  private val onStrokesChanged by EventDispatcher()
  private val onHistory by EventDispatcher()
  private val onStats by EventDispatcher()
  private val onSelection by EventDispatcher()
  private val onTextTap by EventDispatcher()
  private val onCamera by EventDispatcher()
  private val onColorPick by EventDispatcher()
  private val onPageChanged by EventDispatcher()

  init {
    surface.listener = object : InkSurfaceListener {
      override fun strokesChanged(count: Int, added: Int, removed: Int, reason: String) {
        onStrokesChanged(mapOf("count" to count, "added" to added, "removed" to removed, "reason" to reason))
      }

      override fun historyChanged(canUndo: Boolean, canRedo: Boolean) {
        onHistory(mapOf("canUndo" to canUndo, "canRedo" to canRedo))
      }

      override fun statsReady(stats: Map<String, Any>) {
        onStats(stats)
      }

      override fun selectionChanged(info: Map<String, Any>) {
        onSelection(info)
      }

      override fun colorPicked(pick: Map<String, Any>) {
        onColorPick(pick)
      }

      override fun textTapped(tap: Map<String, Any>) {
        onTextTap(tap)
      }

      override fun cameraChanged(camera: Map<String, Any>) {
        onCamera(camera)
      }

      override fun pageChanged(json: String, seq: Int) {
        onPageChanged(mapOf("page" to json, "seq" to seq))
      }
    }
    addView(surface, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    appContext.currentActivity?.window?.let { surface.attachFrameStats(it) }
  }
}
