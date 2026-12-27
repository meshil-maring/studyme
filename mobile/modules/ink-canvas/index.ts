// A handwriting page drawn natively on Android with AndroidX Ink (docs/handwriting/NATIVE_INK_ASSESSMENT.md):
// handwritten notes' pages where the build has it (src/components/notes/native-ink-canvas.tsx), and the
// test screen (src/app/dev/ink-poc.tsx).
export { InkCanvasView, inkCanvasAvailable, inkNotePagesAvailable } from './src/InkCanvasView';
export type * from './src/InkCanvas.types';
// A text box that shows a note formatted as it is typed (src/components/notes/editor/rich-editor.tsx).
export { blurRichEditor, RichEditorNativeView, richEditorAvailable, tablesAvailable } from './src/RichEditorView';
export type * from './src/RichEditor.types';
