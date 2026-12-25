package expo.modules.inkcanvas

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Production builds leave the proof of concept out (see android/build.gradle): no AndroidX Ink
 * and no view. The module has another name, so the app sees that the native page is missing.
 */
class InkCanvasModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("InkCanvasOff")
  }
}
