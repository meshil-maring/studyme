import { getStroke } from 'perfect-freehand';

import { freehandOutline, freehandShape, penOutline } from '@/lib/freehand';
import { penShape, type PenKind } from '@/lib/ink';

// The copy must shape lines exactly as the library does: a line written on Android (shaped by the
// copy) and the same line shown anywhere else (shaped by the library) must look the same.

/** A small seeded random number generator, so a failure can be run again. */
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** A line like a hand writes: wandering, sometimes doubling back, sometimes standing still. */
function line(next: () => number, count: number): { p: number[]; f: number[] } {
  const p: number[] = [];
  const f: number[] = [];
  let x = 100 + next() * 800;
  let y = 100 + next() * 800;
  let angle = next() * Math.PI * 2;
  for (let i = 0; i < count; i++) {
    p.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10);
    f.push(1 + Math.round(next() * 99));
    const kind = next();
    if (kind < 0.1) continue; // standing still: the same point again
    if (kind < 0.2) angle += Math.PI * (0.6 + next() * 0.8); // a sharp turn
    else angle += (next() - 0.5) * 0.8;
    const step = 0.5 + next() * 12;
    x += Math.cos(angle) * step;
    y += Math.sin(angle) * step;
  }
  return { p, f };
}

const PEN_SIZES = [2, 3.5, 5, 8, 14, 42];
const COUNTS = [1, 2, 3, 4, 5, 8, 13, 40, 150];

/** lib/ink.ts's options for perfect-freehand. */
function libraryOutline(p: number[], f: number[] | null, w: number, last: boolean, kind: PenKind = 'fountain') {
  const points: number[][] = [];
  for (let i = 0; i + 1 < p.length; i += 2) points.push([p[i], p[i + 1], f ? f[i / 2] / 100 : 0.5]);
  return getStroke(points, {
    size: w,
    ...penShape(kind, !!f),
    simulatePressure: !f,
    last,
    start: { cap: true },
    end: { cap: true },
  });
}

describe('penOutline', () => {
  it('gives exactly what perfect-freehand gives, for many lines', () => {
    const next = random(20261221);
    let compared = 0;
    for (const count of COUNTS) {
      for (const size of PEN_SIZES) {
        for (let round = 0; round < 6; round++) {
          const { p, f } = line(next, count);
          for (const pressure of [f, null]) {
            for (const last of [true, false]) {
              expect(penOutline(p, pressure, size, last)).toEqual(libraryOutline(p, pressure, size, last));
              compared++;
            }
          }
        }
      }
    }
    expect(compared).toBe(COUNTS.length * PEN_SIZES.length * 6 * 4);
  });

  it('shapes the ballpoint and the pencil as lib/ink.ts does', () => {
    const next = random(20261224);
    for (const kind of ['fountain', 'ball', 'pencil'] as const) {
      for (const pressured of [true, false]) expect(freehandShape(kind, pressured)).toEqual(penShape(kind, pressured));
      for (const count of [1, 5, 40]) {
        const { p, f } = line(next, count);
        for (const pressure of [f, null]) {
          expect(penOutline(p, pressure, 5, true, kind)).toEqual(libraryOutline(p, pressure, 5, true, kind));
        }
      }
    }
  });

  it('draws a dot for a single point, and a short line for two', () => {
    expect(penOutline([50, 50], null, 5, true)).toEqual(libraryOutline([50, 50], null, 5, true));
    expect(penOutline([50, 50, 51, 50], [40, 60], 5, false)).toEqual(libraryOutline([50, 50, 51, 50], [40, 60], 5, false));
    expect(penOutline([50, 50], null, 5, true).length).toBeGreaterThan(8);
  });

  it('gives nothing for no points', () => {
    expect(penOutline([], null, 5, true)).toEqual([]);
    expect(freehandOutline([], { size: 5, thinning: 0.5, smoothing: 0.5, streamline: 0.5, simulatePressure: true, last: true })).toEqual([]);
  });
});
