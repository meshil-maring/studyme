import { Platform, type ViewProps } from 'react-native';

/**
 * For a toolbar or menu over a text being written. In a browser, pressing a button takes the cursor
 * out of the text (and puts a phone's keyboard down); with these props on the view around the
 * buttons it stays. Apps don't need it: their buttons leave the cursor alone.
 */
export const KEEPS_FOCUS = (Platform.OS === 'web' ? { onMouseDown: (e: { preventDefault: () => void }) => e.preventDefault() } : {}) as ViewProps;
