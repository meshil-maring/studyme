// The circle crop for profile photos: the photo is shown behind a square frame with a circle in it,
// zoomed so its shorter side fills the frame, and can be zoomed in and dragged. It always covers the
// whole frame, so the circle never shows an empty edge. What is inside the frame is sent to the server
// as fractions of the photo (services/account-api.ts CropFractions), which crops the real file.

/** How the photo sits in the frame. `offsetX/Y`: where the photo's top-left corner is, from the frame's (≤ 0). */
export type CropView = {
  width: number;
  height: number;
  frame: number;
  zoom: number;
  offsetX: number;
  offsetY: number;
};

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;
export const ZOOM_STEP = 0.25;

/** The scale at zoom 1: the photo's shorter side is as long as the frame. */
const baseScale = (v: Pick<CropView, 'width' | 'height' | 'frame'>) => v.frame / Math.min(v.width, v.height);

/** The photo's size on screen. */
export function shownSize(v: CropView): { width: number; height: number } {
  const scale = baseScale(v) * v.zoom;
  return { width: v.width * scale, height: v.height * scale };
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** Keeps the photo covering the frame. */
export function clampView(v: CropView): CropView {
  const zoom = clamp(v.zoom, MIN_ZOOM, MAX_ZOOM);
  const { width, height } = shownSize({ ...v, zoom });
  return { ...v, zoom, offsetX: clamp(v.offsetX, v.frame - width, 0), offsetY: clamp(v.offsetY, v.frame - height, 0) };
}

/** The photo centred in the frame, shorter side filling it. */
export function initialView(width: number, height: number, frame: number): CropView {
  const v = { width, height, frame, zoom: 1, offsetX: 0, offsetY: 0 };
  const shown = shownSize(v);
  return clampView({ ...v, offsetX: (frame - shown.width) / 2, offsetY: (frame - shown.height) / 2 });
}

/** Zooms around the frame's centre, so what is in the middle stays there. */
export function zoomTo(v: CropView, zoom: number): CropView {
  const next = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  const centre = v.frame / 2;
  const ratio = next / v.zoom;
  return clampView({ ...v, zoom: next, offsetX: centre - (centre - v.offsetX) * ratio, offsetY: centre - (centre - v.offsetY) * ratio });
}

/** Moves the photo by a drag of (dx, dy) on screen. */
export function panBy(v: CropView, dx: number, dy: number): CropView {
  return clampView({ ...v, offsetX: v.offsetX + dx, offsetY: v.offsetY + dy });
}

/** What the frame shows, as fractions of the photo: top-left corner (of width and height) and side (of the shorter side). */
export function cropFractions(v: CropView): { x: number; y: number; size: number } {
  const scale = baseScale(v) * v.zoom;
  const round = (n: number) => Math.round(clamp(n, 0, 1) * 1e6) / 1e6;
  return {
    x: round(-v.offsetX / scale / v.width),
    y: round(-v.offsetY / scale / v.height),
    size: round(1 / v.zoom),
  };
}

// --- checks before uploading ------------------------------------------------------------------

const TYPES: Record<string, string> = { 'image/jpeg': 'image/jpeg', 'image/jpg': 'image/jpeg', 'image/png': 'image/png', 'image/webp': 'image/webp' };

/** The photo's type for the upload, from what the picker said or the file name; null if we don't take it. */
export function photoType(mimeType: string | null | undefined, fileName?: string | null): string | null {
  const fromMime = mimeType ? TYPES[mimeType.toLowerCase()] : undefined;
  if (fromMime) return fromMime;
  const ext = /\.(jpe?g|png|webp)$/i.exec(fileName ?? '')?.[1]?.toLowerCase();
  if (!ext) return null;
  return ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
}

/** Why a picked photo can't be used, before uploading it; null if it can. The server checks again. */
export function photoProblem(
  photo: { width: number; height: number; fileSize?: number | null; type: string | null },
  limits: { avatarMaxBytes: number; avatarMinSide: number },
): string | null {
  if (!photo.type) return 'Choose a JPG, PNG or WebP photo.';
  if (photo.fileSize && photo.fileSize > limits.avatarMaxBytes) {
    return `Photos can be up to ${Math.round((limits.avatarMaxBytes / (1024 * 1024)) * 10) / 10} MB.`;
  }
  if (photo.width > 0 && Math.min(photo.width, photo.height) < limits.avatarMinSide) {
    return `Photos need to be at least ${limits.avatarMinSide} × ${limits.avatarMinSide} pixels.`;
  }
  return null;
}

/** Initials for the default avatar: "Asha Mehta" → "AM", "李小龍" → "李". */
export function initials(name: string, email = ''): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  const text = letters.map((w) => [...w][0] ?? '').join('').toUpperCase();
  return text || ([...email][0] ?? '?').toUpperCase();
}

/** The quick checks on a display name the server makes too (it also refuses look-alikes of StudyMeAI). */
export function nameProblem(name: string, max = 50): string | null {
  const tidy = name.replace(/\s+/g, ' ').trim();
  if (!tidy) return 'Enter a name.';
  if ([...tidy].length < 2) return 'Use at least 2 characters.';
  if ([...tidy].length > max) return `Use at most ${max} characters.`;
  return null;
}
