/**
 * Where the floating study pill sits (components/study/study-pill.tsx): stuck to the left or
 * right edge, at a height saved as a fraction of the space it can move in, so it lands in the
 * same place after the phone turns or on a different screen size.
 */
export type PillSide = 'left' | 'right';
export type PillPosition = { side: PillSide; y: number };

/** Low on the right, above the tab bar: where a thumb reaches and little content sits. */
export const DEFAULT_PILL_POSITION: PillPosition = { side: 'right', y: 0.78 };

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export function parsePillPosition(raw: string | null | undefined): PillPosition {
  if (!raw) return DEFAULT_PILL_POSITION;
  try {
    const value = JSON.parse(raw) as Partial<PillPosition>;
    const side = value.side === 'left' || value.side === 'right' ? value.side : DEFAULT_PILL_POSITION.side;
    const y = typeof value.y === 'number' && Number.isFinite(value.y) ? clamp01(value.y) : DEFAULT_PILL_POSITION.y;
    return { side, y };
  } catch {
    return DEFAULT_PILL_POSITION;
  }
}

/**
 * Where a drag let go: the nearer edge, and the height as a fraction of the room between
 * `top` and `bottom` (the pill's top edge can be anywhere in there).
 */
export function snapPill(
  centerX: number,
  pillTop: number,
  bounds: { width: number; top: number; bottom: number },
): PillPosition {
  const side: PillSide = centerX < bounds.width / 2 ? 'left' : 'right';
  const room = bounds.bottom - bounds.top;
  const y = room > 0 ? clamp01((pillTop - bounds.top) / room) : DEFAULT_PILL_POSITION.y;
  return { side, y };
}

/** The pill's top edge in points, for a saved position. */
export function pillTop(position: PillPosition, bounds: { top: number; bottom: number }): number {
  return bounds.top + clamp01(position.y) * Math.max(0, bounds.bottom - bounds.top);
}
