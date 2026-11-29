/** Tiles in a row: 2 on a phone, 3 on a tablet or small window, 4 on a wide screen. */
export function gridColumns(width: number): 2 | 3 | 4 {
  if (width >= 1000) return 4;
  return width >= 600 ? 3 : 2;
}
