import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType, Ref } from 'react';
import { Platform } from 'react-native';

import type { InkCanvasHandle, InkCanvasProps } from './InkCanvas.types';

/**
 * True when this build has the native page: an Android development or preview build made after
 * the module was added (production builds get an empty module of another name).
 */
export const inkCanvasAvailable = Platform.OS === 'android' && requireOptionalNativeModule('InkCanvas') != null;

/**
 * True when the native page can also open and save notes' pages (loadPage, pageEvents): builds
 * made before it have only the test screen.
 */
export const inkNotePagesAvailable =
  inkCanvasAvailable && (requireOptionalNativeModule<{ notePages?: number }>('InkCanvas')?.notePages ?? 0) >= 1;

/** The native handwriting page, or null when this build doesn't have it. */
export const InkCanvasView: ComponentType<InkCanvasProps & { ref?: Ref<InkCanvasHandle> }> | null = inkCanvasAvailable
  ? requireNativeView<InkCanvasProps>('InkCanvas')
  : null;
