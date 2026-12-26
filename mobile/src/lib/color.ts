// Colour maths for the colour panel (components/notes/color-picker.tsx): HSV, RGB and hex. The
// functions marked 'worklet' also run on the UI thread, where the panel's gestures move its
// markers and preview without waiting for JavaScript.

import { parseHexColor } from '@/lib/ink';

/** Hue 0–360 (0 red, clockwise round the ring), strength (saturation) and brightness (value) 0–1. */
export type Hsv = { h: number; s: number; v: number };

export type Rgb = { r: number; g: number; b: number };

/** HSV → red, green and blue 0–255. */
export function hsvToRgb(h: number, s: number, v: number): Rgb {
  'worklet';
  const hue = ((h % 360) + 360) % 360;
  const f = (n: number) => {
    const k = (n + hue / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return { r: f(5), g: f(3), b: f(1) };
}

/** Red, green and blue 0–255 → "#rrggbb". */
export function rgbToHex(r: number, g: number, b: number): string {
  'worklet';
  const two = (c: number) => {
    const n = Math.max(0, Math.min(255, Math.round(c)));
    return (n < 16 ? '0' : '') + n.toString(16);
  };
  return `#${two(r)}${two(g)}${two(b)}`;
}

/** HSV → "#rrggbb". */
export function hsvToHex(h: number, s: number, v: number): string {
  'worklet';
  const { r, g, b } = hsvToRgb(h, s, v);
  return rgbToHex(r, g, b);
}

/** "#rrggbb" (or "#rgb") → red, green and blue; null if it isn't a colour. */
export function hexToRgb(hex: string): Rgb | null {
  const parsed = parseHexColor(hex);
  if (!parsed) return null;
  const n = parseInt(parsed.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** Red, green and blue 0–255 → HSV. A grey has no hue: it gets `hue` (0 unless given). */
export function rgbToHsv(r: number, g: number, b: number, hue = 0): Hsv {
  const rr = r / 255;
  const gg = g / 255;
  const bb = b / 255;
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const d = max - min;
  let h = hue;
  if (d > 0) {
    h = max === rr ? ((gg - bb) / d) % 6 : max === gg ? (bb - rr) / d + 2 : (rr - gg) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

/**
 * "#rrggbb" → HSV. `was` is the colour shown before: a grey or black keeps its hue (and black its
 * strength), so the ring doesn't jump to red when brightness is turned down to nothing.
 */
export function hexToHsv(hex: string, was?: Hsv): Hsv {
  const rgb = hexToRgb(hex) ?? { r: 0, g: 0, b: 0 };
  const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b, was?.h ?? 0);
  if (was && hsv.v === 0) return { h: was.h, s: was.s, v: 0 };
  return hsv;
}

/** "#rrggbb" with an opacity 0–1 → "rgba(…)", for styles. */
export function rgba(hex: string, alpha: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return 'transparent';
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.max(0, Math.min(1, alpha))})`;
}

/** "#rrggbb" with an opacity 0–1 → "#aarrggbb", as the native page reads colours. */
export function argbHex(hex: string, alpha: number): string {
  const parsed = parseHexColor(hex);
  if (!parsed) return '';
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255);
  return `#${(a < 16 ? '0' : '') + a.toString(16)}${parsed.slice(1)}`;
}

/** How light a colour looks, 0 (black) to 1 (white): for drawing a mark that shows on it. */
export function luminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  return (0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b) / 255;
}
