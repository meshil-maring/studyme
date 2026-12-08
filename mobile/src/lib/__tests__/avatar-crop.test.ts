import { clampView, cropFractions, initialView, initials, MAX_ZOOM, nameProblem, panBy, photoProblem, photoType, shownSize, zoomTo } from '@/lib/avatar-crop';

const limits = { avatarMaxBytes: 10 * 1024 * 1024, avatarMinSide: 128 };

describe('the circle crop', () => {
  it('starts with the photo centred and its shorter side filling the frame', () => {
    const view = initialView(4000, 3000, 300);
    expect(shownSize(view)).toEqual({ width: 400, height: 300 });
    expect(view.offsetX).toBe(-50);
    expect(view.offsetY).toBe(0);
    expect(cropFractions(view)).toEqual({ x: 0.125, y: 0, size: 1 });
  });

  it('never lets the photo leave an empty edge in the frame', () => {
    const view = initialView(4000, 3000, 300);
    expect(panBy(view, 500, 500)).toMatchObject({ offsetX: 0, offsetY: 0 });
    expect(panBy(view, -500, -500)).toMatchObject({ offsetX: -100, offsetY: 0 });
    expect(cropFractions(panBy(view, -500, 0))).toEqual({ x: 0.25, y: 0, size: 1 });
    expect(clampView({ ...view, zoom: 10 }).zoom).toBe(MAX_ZOOM);
    expect(clampView({ ...view, zoom: 0.2 }).zoom).toBe(1);
  });

  it('zooms around the middle of the frame', () => {
    const view = zoomTo(initialView(1000, 1000, 200), 2);
    // Twice as big: the middle half of the photo is in the frame.
    expect(cropFractions(view)).toEqual({ x: 0.25, y: 0.25, size: 0.5 });
    const moved = panBy(view, -100, 0); // dragged left by half the frame = a quarter of the photo
    expect(cropFractions(moved)).toEqual({ x: 0.5, y: 0.25, size: 0.5 });
    expect(cropFractions(zoomTo(moved, 1))).toEqual({ x: 0, y: 0, size: 1 });
  });

  it('crops portrait photos too', () => {
    const view = initialView(1000, 2000, 250);
    expect(cropFractions(view)).toEqual({ x: 0, y: 0.25, size: 1 });
  });
});

describe('checks before uploading', () => {
  it('takes JPG, PNG and WebP, from the type or the file name', () => {
    expect(photoType('image/jpeg')).toBe('image/jpeg');
    expect(photoType('image/JPG')).toBe('image/jpeg');
    expect(photoType(null, 'me.webp')).toBe('image/webp');
    expect(photoType(undefined, 'me.PNG')).toBe('image/png');
    expect(photoType('image/heic', 'IMG_1.HEIC')).toBeNull();
    expect(photoType('image/gif')).toBeNull();
  });

  it('refuses unsupported, oversized and tiny photos', () => {
    expect(photoProblem({ width: 800, height: 800, fileSize: 1000, type: 'image/png' }, limits)).toBeNull();
    expect(photoProblem({ width: 800, height: 800, type: null }, limits)).toMatch(/JPG, PNG or WebP/);
    expect(photoProblem({ width: 800, height: 800, fileSize: 11 * 1024 * 1024, type: 'image/jpeg' }, limits)).toMatch(/up to 10 MB/);
    expect(photoProblem({ width: 100, height: 800, type: 'image/jpeg' }, limits)).toMatch(/at least 128/);
  });

  it('checks display names quickly before asking the server', () => {
    expect(nameProblem('  ')).toBe('Enter a name.');
    expect(nameProblem('A')).toMatch(/at least 2/);
    expect(nameProblem('x'.repeat(51))).toMatch(/at most 50/);
    expect(nameProblem('  Asha   Mehta ')).toBeNull();
  });

  it('makes initials for the default avatar', () => {
    expect(initials('Asha Mehta')).toBe('AM');
    expect(initials('Seán Patrick O’Brien')).toBe('SO');
    expect(initials('李小龍')).toBe('李');
    expect(initials('', 'kim@example.com')).toBe('K');
  });
});
