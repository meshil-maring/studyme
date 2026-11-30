import { Dimensions, Platform } from 'react-native';
import { Uniwind } from 'uniwind';

/**
 * How big the app is drawn.
 *
 * Phones use the sizes in src/global.css as they are; icons use BASE_SCALE of their design size
 * (keep it in step with --spacing there: 0.18rem = 72% of Tailwind's 0.25rem).
 *
 * Tablets are held further from the eyes and have far more room, so, like most apps, they get
 * everything a bit larger. A tablet is a device whose short side is at least 600dp — Android's
 * standard tablet breakpoint (sw600dp); every iPad (even the mini, 744pt) is above it. It's
 * decided from the screen, not the window, so iPad Split View doesn't change sizes mid-use.
 * The web keeps the phone sizes (browsers have their own zoom).
 */
export const BASE_SCALE = 0.72;
export const TABLET_BOOST = 1.15;

const screen = Dimensions.get('screen');
export const IS_TABLET =
  Platform.OS !== 'web' && ((Platform.OS === 'ios' && Platform.isPad) || Math.min(screen.width, screen.height) >= 600);

/** Multiplier for everything on this device: 1 on phones and the web, TABLET_BOOST on tablets. */
export const DEVICE_SCALE = IS_TABLET ? TABLET_BOOST : 1;

// The size variables in src/global.css that make up the app's size.
const SIZE_VARIABLES = [
  '--spacing',
  '--text-xs',
  '--text-sm',
  '--text-base',
  '--text-lg',
  '--text-xl',
  '--text-2xl',
  '--text-3xl',
  '--text-4xl',
  '--radius-lg',
  '--radius-xl',
  '--radius-2xl',
  '--radius-3xl',
];

let applied = false;

/**
 * Enlarges the global.css sizes on tablets. Call once, after global.css is imported and before
 * the first render (src/app/_layout.tsx).
 */
export function applyDeviceScale() {
  if (applied || DEVICE_SCALE === 1) return;
  applied = true;
  const values = Uniwind.getCSSVariable(SIZE_VARIABLES);
  const scaledVars: Record<string, number> = {};
  SIZE_VARIABLES.forEach((name, i) => {
    const value = values[i];
    // On native the rem sizes are already numbers (px).
    if (typeof value === 'number') scaledVars[name] = value * DEVICE_SCALE;
  });
  for (const theme of Uniwind.themes) Uniwind.updateCSSVariables(theme, scaledVars);
}
