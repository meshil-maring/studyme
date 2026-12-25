// The outline of a pen line, worked out exactly as perfect-freehand's getStroke does (MIT licence,
// © Stephen Ruiz) with the options lib/ink.ts uses: no taper, round ends, no easing. It is a copy
// because each function here is a worklet: on Android the line being written is shaped on the UI
// thread, under the pen, without waiting for JavaScript (components/notes/skia-ink-canvas). The
// same functions shape finished lines there, so a line looks the same before and after the pen
// lifts. __tests__/freehand.test.ts checks the outline matches the library's, point for point.

type Vec = [number, number];

/** One point of a line as perfect-freehand works with it. */
type StrokePoint = { point: Vec; pressure: number; vector: Vec; distance: number; runningLength: number };

export type FreehandOptions = {
  size: number;
  thinning: number;
  smoothing: number;
  streamline: number;
  simulatePressure: boolean;
  /** The line is finished: its last point is where the pen lifted. */
  last: boolean;
};

const RATE_OF_PRESSURE_CHANGE = 0.275;
const FIXED_PI = Math.PI + 0.0001;
const START_CAP_SEGMENTS = 13;
const END_CAP_SEGMENTS = 29;
const CORNER_CAP_SEGMENTS = 13;
const END_NOISE_THRESHOLD = 3;
const MIN_STREAMLINE_T = 0.15;
const STREAMLINE_T_RANGE = 0.85;
const MIN_RADIUS = 0.01;
const DEFAULT_FIRST_PRESSURE = 0.25;
const DEFAULT_PRESSURE = 0.5;

function add(a: Vec, b: Vec): Vec {
  'worklet';
  return [a[0] + b[0], a[1] + b[1]];
}

function sub(a: Vec, b: Vec): Vec {
  'worklet';
  return [a[0] - b[0], a[1] - b[1]];
}

function mul(a: Vec, n: number): Vec {
  'worklet';
  return [a[0] * n, a[1] * n];
}

function per(a: Vec): Vec {
  'worklet';
  return [a[1], -a[0]];
}

function dpr(a: Vec, b: Vec): number {
  'worklet';
  return a[0] * b[0] + a[1] * b[1];
}

function uni(a: Vec): Vec {
  'worklet';
  const length = Math.hypot(a[0], a[1]);
  return [a[0] / length, a[1] / length];
}

function dist(a: Vec, b: Vec): number {
  'worklet';
  return Math.hypot(a[1] - b[1], a[0] - b[0]);
}

function dist2(a: Vec, b: Vec): number {
  'worklet';
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  return dx * dx + dy * dy;
}

function lrp(a: Vec, b: Vec, t: number): Vec {
  'worklet';
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function rotAround(a: Vec, c: Vec, r: number): Vec {
  'worklet';
  const s = Math.sin(r);
  const co = Math.cos(r);
  const px = a[0] - c[0];
  const py = a[1] - c[1];
  return [px * co - py * s + c[0], px * s + py * co + c[1]];
}

function simulatePressure(previous: number, distance: number, size: number): number {
  'worklet';
  const sp = Math.min(1, distance / size);
  const rp = Math.min(1, 1 - sp);
  return Math.min(1, previous + (rp - previous) * (sp * RATE_OF_PRESSURE_CHANGE));
}

const validPressure = (pressure: number | undefined): pressure is number => {
  'worklet';
  return pressure != null && pressure >= 0;
};

/** perfect-freehand's getStrokePoints: the line smoothed (streamline), with each step's length and direction. */
function strokePoints(input: number[][], options: FreehandOptions): StrokePoint[] {
  'worklet';
  if (input.length === 0) return [];
  const t = MIN_STREAMLINE_T + (1 - options.streamline) * STREAMLINE_T_RANGE;
  let pts = input;
  // Two points: more in between, so the line isn't drawn as a dash.
  if (pts.length === 2) {
    const last = pts[1];
    pts = pts.slice(0, -1);
    for (let i = 1; i < 5; i++) pts.push(lrp(pts[0] as Vec, last as Vec, i / 4));
  }
  // One point: a second one just beside it.
  if (pts.length === 1) pts = [...pts, [pts[0][0] + 1, pts[0][1] + 1, ...pts[0].slice(2)]];

  const out: StrokePoint[] = [
    {
      point: [pts[0][0], pts[0][1]],
      pressure: validPressure(pts[0][2]) ? pts[0][2] : DEFAULT_FIRST_PRESSURE,
      vector: [1, 1],
      distance: 0,
      runningLength: 0,
    },
  ];
  let reachedMinimumLength = false;
  let runningLength = 0;
  let prev = out[0];
  const max = pts.length - 1;
  for (let i = 1; i < pts.length; i++) {
    const point: Vec = options.last && i === max ? [pts[i][0], pts[i][1]] : lrp(prev.point, pts[i] as Vec, t);
    if (prev.point[0] === point[0] && prev.point[1] === point[1]) continue;
    const distance = dist(point, prev.point);
    runningLength += distance;
    // At the start, wait until the line is a little way from where it began (noise).
    if (i < max && !reachedMinimumLength) {
      if (runningLength < options.size) continue;
      reachedMinimumLength = true;
    }
    prev = {
      point,
      pressure: validPressure(pts[i][2]) ? pts[i][2] : DEFAULT_PRESSURE,
      vector: uni(sub(prev.point, point)),
      distance,
      runningLength,
    };
    out.push(prev);
  }
  out[0].vector = out[1]?.vector || [0, 0];
  return out;
}

/** perfect-freehand's getStrokeOutlinePoints, with no taper and round ends. */
function outlinePoints(points: StrokePoint[], options: FreehandOptions): Vec[] {
  'worklet';
  const { size, smoothing, thinning, simulatePressure: simulate } = options;
  if (points.length === 0 || size <= 0) return [];
  const totalLength = points[points.length - 1].runningLength;
  const minDistance = Math.pow(size * smoothing, 2);
  const leftPts: Vec[] = [];
  const rightPts: Vec[] = [];

  // The first few points' pressure, averaged, so the line doesn't start fat.
  let prevPressure = points[0].pressure;
  for (const p of points.slice(0, 10)) {
    const pressure = simulate ? simulatePressure(prevPressure, p.distance, size) : p.pressure;
    prevPressure = (prevPressure + pressure) / 2;
  }

  let radius = size * (0.5 - thinning * (0.5 - points[points.length - 1].pressure));
  let firstRadius: number | undefined;
  let prevVector = points[0].vector;
  let prevLeftPoint = points[0].point;
  let prevRightPoint = prevLeftPoint;
  let tempLeftPoint: Vec = prevLeftPoint;
  let tempRightPoint: Vec = prevRightPoint;
  let prevSharpCorner = false;

  for (let i = 0; i < points.length; i++) {
    let { pressure } = points[i];
    const { point, vector, distance, runningLength } = points[i];
    const isLast = i === points.length - 1;
    if (!isLast && totalLength - runningLength < END_NOISE_THRESHOLD) continue;

    if (thinning) {
      if (simulate) pressure = simulatePressure(prevPressure, distance, size);
      radius = size * (0.5 - thinning * (0.5 - pressure));
    } else {
      radius = size / 2;
    }
    if (firstRadius === undefined) firstRadius = radius;
    radius = Math.max(MIN_RADIUS, radius * 1);

    const nextVector = (!isLast ? points[i + 1] : points[i]).vector;
    const nextDpr = !isLast ? dpr(vector, nextVector) : 1.0;
    const prevDpr = dpr(vector, prevVector);
    const sharpCorner = prevDpr < 0 && !prevSharpCorner;
    const nextSharpCorner = nextDpr < 0;

    if (sharpCorner || nextSharpCorner) {
      // A sharp corner: a round cap round the point.
      const offset = mul(per(prevVector), radius);
      const step = 1 / CORNER_CAP_SEGMENTS;
      for (let t = 0; t <= 1; t += step) {
        tempLeftPoint = rotAround(sub(point, offset), point, FIXED_PI * t);
        leftPts.push(tempLeftPoint);
        tempRightPoint = rotAround(add(point, offset), point, FIXED_PI * -t);
        rightPts.push(tempRightPoint);
      }
      prevLeftPoint = tempLeftPoint;
      prevRightPoint = tempRightPoint;
      if (nextSharpCorner) prevSharpCorner = true;
      continue;
    }
    prevSharpCorner = false;

    if (isLast) {
      const offset = mul(per(vector), radius);
      leftPts.push(sub(point, offset));
      rightPts.push(add(point, offset));
      continue;
    }

    const offset = mul(per(lrp(nextVector, vector, nextDpr)), radius);
    tempLeftPoint = sub(point, offset);
    if (i <= 1 || dist2(prevLeftPoint, tempLeftPoint) > minDistance) {
      leftPts.push(tempLeftPoint);
      prevLeftPoint = tempLeftPoint;
    }
    tempRightPoint = add(point, offset);
    if (i <= 1 || dist2(prevRightPoint, tempRightPoint) > minDistance) {
      rightPts.push(tempRightPoint);
      prevRightPoint = tempRightPoint;
    }
    prevPressure = pressure;
    prevVector = vector;
  }

  const firstPoint: Vec = [points[0].point[0], points[0].point[1]];
  const lastPoint: Vec =
    points.length > 1
      ? [points[points.length - 1].point[0], points[points.length - 1].point[1]]
      : add(points[0].point, [1, 1]);

  if (points.length === 1) {
    // A dot.
    const dotRadius = firstRadius || radius;
    const start = add(firstPoint, mul(uni(per(sub(firstPoint, add(firstPoint, [1, 1])))), -dotRadius));
    const dot: Vec[] = [];
    const step = 1 / START_CAP_SEGMENTS;
    for (let t = step; t <= 1; t += step) dot.push(rotAround(start, firstPoint, FIXED_PI * 2 * t));
    return dot;
  }

  const startCap: Vec[] = [];
  const startStep = 1 / START_CAP_SEGMENTS;
  for (let t = startStep; t <= 1; t += startStep) startCap.push(rotAround(rightPts[0], firstPoint, FIXED_PI * t));

  const endCap: Vec[] = [];
  const direction = per(mul(points[points.length - 1].vector, -1));
  const endStart = add(lastPoint, mul(direction, radius));
  const endStep = 1 / END_CAP_SEGMENTS;
  for (let t = endStep; t < 1; t += endStep) endCap.push(rotAround(endStart, lastPoint, FIXED_PI * 3 * t));

  return leftPts.concat(endCap, rightPts.reverse(), startCap);
}

/** perfect-freehand's getStroke, for the options above: the outline round a line, as [x, y] points. */
export function freehandOutline(points: number[][], options: FreehandOptions): Vec[] {
  'worklet';
  return outlinePoints(strokePoints(points, options), options);
}

/**
 * The outline of a pen line, as lib/ink.ts shapes it: `p` is x, y, x, y, …; `f` the pen's
 * pressure at each point (1–100), or null to thicken and thin with speed instead.
 */
/**
 * How each pen's outline is shaped: the same numbers as penShape in lib/ink.ts (a test checks).
 * `kind` is 'fountain', 'ball' or 'pencil'.
 */
export function freehandShape(kind: string, pressured: boolean): { thinning: number; smoothing: number; streamline: number } {
  'worklet';
  if (kind === 'ball') return { thinning: 0.05, smoothing: 0.5, streamline: 0.45 };
  if (kind === 'pencil') return { thinning: pressured ? 0.35 : 0.1, smoothing: 0.35, streamline: 0.3 };
  return { thinning: pressured ? 0.5 : 0.2, smoothing: 0.6, streamline: 0.4 };
}

export function penOutline(
  p: number[],
  f: number[] | null | undefined,
  w: number,
  last: boolean,
  kind: string = 'fountain',
): Vec[] {
  'worklet';
  const points: number[][] = [];
  for (let i = 0; i + 1 < p.length; i += 2) points.push([p[i], p[i + 1], f ? f[i / 2] / 100 : 0.5]);
  const shape = freehandShape(kind, !!f);
  return freehandOutline(points, {
    size: w,
    thinning: shape.thinning,
    smoothing: shape.smoothing,
    streamline: shape.streamline,
    simulatePressure: !f,
    last,
  });
}
