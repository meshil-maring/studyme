import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType, Ref } from 'react';
import { Platform } from 'react-native';

import type { RichEditorHandle, RichEditorProps } from './RichEditor.types';

type RichEditorModule = { blurFocused(): Promise<void>; tableGaps?: number };

const native = Platform.OS === 'android' ? requireOptionalNativeModule<RichEditorModule>('RichEditor') : null;

/**
 * True when this build has the formatted text box: an Android build with this module (development,
 * preview and local builds; production builds get an empty module of another name).
 */
export const richEditorAvailable = native != null;

/** Whether this build's box can keep room for tables drawn over it (`tableGaps`); older builds draw them themselves. */
export const tablesAvailable = (native?.tableGaps ?? 0) >= 1;

/** The text box that shows a note formatted as it is typed, or null when this build doesn't have it. */
export const RichEditorNativeView: ComponentType<RichEditorProps & { ref?: Ref<RichEditorHandle> }> | null = native
  ? requireNativeView<RichEditorProps>('RichEditor')
  : null;

/** Takes the cursor out of the formatted text box that has it (Keyboard.dismiss() doesn't know it). */
export function blurRichEditor() {
  void native?.blurFocused();
}
