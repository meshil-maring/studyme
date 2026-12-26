// Proof of concept: a handwriting page drawn natively on Android with AndroidX Ink.
// See docs/handwriting/NATIVE_INK_ASSESSMENT.md. Only the test screen (src/app/dev/ink-poc.tsx) uses the page.
export { InkCanvasView, inkCanvasAvailable } from './src/InkCanvasView';
export type * from './src/InkCanvas.types';
// A text box that shows a note formatted as it is typed (src/components/notes/editor/rich-editor.tsx).
export { blurRichEditor, RichEditorNativeView, richEditorAvailable } from './src/RichEditorView';
export type * from './src/RichEditor.types';
