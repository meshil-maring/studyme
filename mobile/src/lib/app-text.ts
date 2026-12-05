import { Uniwind } from 'uniwind';

import type { AppTextSize } from '@/data/settings';

/**
 * Settings → App text size: how much the whole app's text is scaled from its designed size
 * (src/global.css, after the tablet boost of lib/device-scale.ts). Only text grows; spacing and
 * icons stay, so screens keep their layout.
 */
export const APP_TEXT_SCALES: Record<AppTextSize, number> = {
  sm: 0.9,
  base: 1,
  lg: 1.15,
  xl: 1.3,
};

// The text size variables in src/global.css behind text-xs … text-4xl.
const TEXT_VARIABLES = [
  '--text-xs',
  '--text-sm',
  '--text-base',
  '--text-lg',
  '--text-xl',
  '--text-2xl',
  '--text-3xl',
  '--text-4xl',
];

/** The sizes before any scaling, read the first time the scale changes. */
let designed: (string | number | undefined)[] | null = null;
let current = 1;

/** A size times the scale: numbers on native (px); "0.75rem" or "12px" on the web. */
function scaleValue(value: string | number | undefined, scale: number): string | number | undefined {
  if (typeof value === 'number') return value * scale;
  if (typeof value !== 'string') return undefined;
  const match = /^\s*(-?\d*\.?\d+)(px|rem)\s*$/.exec(value);
  return match ? `${Number(match[1]) * scale}${match[2]}` : undefined;
}

/** Sets the whole app's text to `scale` times its designed size; every screen updates at once. */
export function applyAppTextScale(scale: number) {
  if (scale === current) return;
  if (!designed) {
    const values = Uniwind.getCSSVariable(TEXT_VARIABLES) as unknown;
    designed = Array.isArray(values) ? (values as (string | number | undefined)[]) : [];
  }
  const variables: Record<string, string | number> = {};
  TEXT_VARIABLES.forEach((name, i) => {
    const value = scaleValue(designed?.[i], scale);
    if (value !== undefined) variables[name] = value;
  });
  current = scale;
  if (Object.keys(variables).length === 0) return;
  for (const theme of Uniwind.themes) Uniwind.updateCSSVariables(theme, variables);
}
