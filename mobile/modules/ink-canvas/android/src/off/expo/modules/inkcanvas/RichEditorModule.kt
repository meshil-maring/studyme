package expo.modules.inkcanvas

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Production builds leave the formatted text box out (see android/build.gradle), as the ink page:
 * the module has another name, so the app keeps its own text boxes.
 */
class RichEditorModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RichEditorOff")
  }
}
