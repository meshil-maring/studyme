// How touches on the handwriting page are read: shared by the picture page (handwriting.tsx)
// and Android's Skia page (skia-ink-canvas.android.tsx).

/** Points closer together than this (page units) are skipped, which keeps notes small. */
export const MIN_STEP = 1.5;
/**
 * A second finger soon after the first (it has moved less than this, on screen) starts a
 * pinch; later it is more likely a palm, and only ends the line.
 */
export const PINCH_SLOP = 24;
/** Holding the pen still this long (ms) at the end of a nearly straight line straightens it. */
export const HOLD_TO_STRAIGHTEN = 550;
/** Touches that land this soon (ms) after the pen lifts are taken for the hand that held it. */
export const AFTER_PEN = 300;
/** A finger has to move this far (on screen) before it scrolls, so a resting hand doesn't. */
export const FINGER_SLOP = 10;
/** A tap with two or three fingers is quicker than this (ms). */
export const TAP_TIME = 300;
