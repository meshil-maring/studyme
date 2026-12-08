import sharp from 'sharp';

import { MAX_IMAGE_SIDE } from '../files/images.ts';

// Getting a photo of a handwritten page ready for the AI to read: upright, cut to the sheet of
// paper when the photo clearly shows a desk around it, contrast evened out, and small enough to
// send (the model sees at most about 2000 pixels anyway).

/** The longest side of the picture the AI reads. */
export const READ_SIDE = 2000;
/** The size of the small grey copy the sheet is looked for in. */
const SAMPLE_SIDE = 256;

const input = (bytes: Uint8Array) =>
  sharp(bytes, { autoOrient: true, failOn: 'error', limitInputPixels: MAX_IMAGE_SIDE * MAX_IMAGE_SIDE });

export type PageBox = { left: number; top: number; width: number; height: number };

/** The grey level that best splits the pixels into dark and light (Otsu's method). */
export function otsuThreshold(pixels: Uint8Array): number {
  const histogram = new Array<number>(256).fill(0);
  for (const value of pixels) histogram[value]++;
  const total = pixels.length;
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * histogram[i];
  let sumDark = 0;
  let countDark = 0;
  let best = 0;
  let threshold = 127;
  for (let t = 0; t < 256; t++) {
    countDark += histogram[t];
    if (countDark === 0) continue;
    const countLight = total - countDark;
    if (countLight === 0) break;
    sumDark += t * histogram[t];
    const meanDark = sumDark / countDark;
    const meanLight = (sumAll - sumDark) / countLight;
    const between = countDark * countLight * (meanDark - meanLight) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

/**
 * Where the sheet of paper is in a photo, from a small grey copy of it (one byte per pixel, row by
 * row): the light area that stands out from a darker background, like a page on a desk. Null when
 * there is no clear sheet to cut to: a scan, a page that fills the photo, a dark page or a
 * whiteboard. Writing at the sheet's edge is kept: the box has a small margin.
 */
export function findPageBox(pixels: Uint8Array, width: number, height: number): PageBox | null {
  if (width < 16 || height < 16 || pixels.length < width * height) return null;
  const threshold = otsuThreshold(pixels.subarray(0, width * height));
  const rows = new Float64Array(height);
  const cols = new Float64Array(width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[y * width + x] > threshold) {
        rows[y]++;
        cols[x]++;
      }
    }
  }
  // A row or column crosses the sheet when at least half as much of it is light as the lightest one.
  const edge = (counts: Float64Array) => {
    const most = Math.max(...counts);
    if (most === 0) return null;
    let first = -1;
    let last = -1;
    counts.forEach((n, i) => {
      if (n >= most * 0.5) {
        if (first < 0) first = i;
        last = i;
      }
    });
    return first < 0 ? null : { first, last };
  };
  const ys = edge(rows);
  const xs = edge(cols);
  if (!ys || !xs) return null;
  const box = { left: xs.first, top: ys.first, width: xs.last - xs.first + 1, height: ys.last - ys.first + 1 };

  const share = (box.width * box.height) / (width * height);
  // Too small to be the page, or the page already fills the photo: leave it as it is.
  if (share < 0.3 || share > 0.9) return null;

  // The sheet must be clearly lighter than what is around it.
  let inside = 0;
  let insideCount = 0;
  let outside = 0;
  let outsideCount = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = pixels[y * width + x];
      if (x >= box.left && x < box.left + box.width && y >= box.top && y < box.top + box.height) {
        inside += value;
        insideCount++;
      } else {
        outside += value;
        outsideCount++;
      }
    }
  }
  if (outsideCount === 0 || inside / insideCount - outside / outsideCount < 40) return null;

  const marginX = Math.ceil(width * 0.02);
  const marginY = Math.ceil(height * 0.02);
  const left = Math.max(0, box.left - marginX);
  const top = Math.max(0, box.top - marginY);
  return {
    left,
    top,
    width: Math.min(width, box.left + box.width + marginX) - left,
    height: Math.min(height, box.top + box.height + marginY) - top,
  };
}

export type PreparedPhoto = { bytes: Uint8Array; width: number; height: number; cropped: boolean };

/**
 * A photo of a page, ready for the AI: turned the right way up (from the camera's orientation tag),
 * cut to the sheet when the photo clearly shows one on a darker background, its contrast stretched
 * so faint pencil reads better, at most READ_SIDE pixels, as a JPEG. The colours are kept: students
 * write in coloured pens and highlight things.
 */
export async function preparePhoto(bytes: Uint8Array): Promise<PreparedPhoto> {
  const meta = await input(bytes).metadata();
  const fullWidth = meta.autoOrient?.width ?? meta.width;
  const fullHeight = meta.autoOrient?.height ?? meta.height;
  if (!fullWidth || !fullHeight) throw new Error('The photo has no size.');

  const sample = await input(bytes)
    .resize(SAMPLE_SIDE, SAMPLE_SIDE, { fit: 'inside' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const box = findPageBox(new Uint8Array(sample.data), sample.info.width, sample.info.height);

  let pipeline = input(bytes);
  if (box) {
    const scaleX = fullWidth / sample.info.width;
    const scaleY = fullHeight / sample.info.height;
    const left = Math.min(fullWidth - 1, Math.floor(box.left * scaleX));
    const top = Math.min(fullHeight - 1, Math.floor(box.top * scaleY));
    pipeline = pipeline.extract({
      left,
      top,
      width: Math.max(1, Math.min(fullWidth - left, Math.ceil(box.width * scaleX))),
      height: Math.max(1, Math.min(fullHeight - top, Math.ceil(box.height * scaleY))),
    });
  }
  const { data, info } = await pipeline
    .resize(READ_SIDE, READ_SIDE, { fit: 'inside', withoutEnlargement: true })
    .normalise({ lower: 1, upper: 99 })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 85 })
    .toBuffer({ resolveWithObject: true });
  return { bytes: new Uint8Array(data), width: info.width, height: info.height, cropped: box !== null };
}

/**
 * Part of a prepared page (a diagram the AI found), given as a box on a 0–1000 scale of the
 * picture's width and height, with a margin so its edges and labels aren't cut. Null when the box
 * is too small or too big to be one drawing.
 */
export async function cutOut(
  page: Uint8Array,
  box: [number, number, number, number],
  size: { width: number; height: number },
): Promise<Uint8Array | null> {
  const [x0, y0, x1, y1] = box;
  const share = ((x1 - x0) * (y1 - y0)) / 1_000_000;
  if (!(x1 > x0 && y1 > y0) || share < 0.01 || share > 0.95) return null;
  const margin = 40; // of 1000
  const left = Math.floor((Math.max(0, x0 - margin) / 1000) * size.width);
  const top = Math.floor((Math.max(0, y0 - margin) / 1000) * size.height);
  const right = Math.ceil((Math.min(1000, x1 + margin) / 1000) * size.width);
  const bottom = Math.ceil((Math.min(1000, y1 + margin) / 1000) * size.height);
  if (right - left < 32 || bottom - top < 32) return null;
  const data = await sharp(page, { failOn: 'error' })
    .extract({ left, top, width: Math.min(size.width - left, right - left), height: Math.min(size.height - top, bottom - top) })
    .jpeg({ quality: 88 })
    .toBuffer();
  return new Uint8Array(data);
}
