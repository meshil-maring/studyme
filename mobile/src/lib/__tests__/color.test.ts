import { argbHex, hexToHsv, hexToRgb, hsvToHex, hsvToRgb, luminance, rgba, rgbToHex, rgbToHsv } from '@/lib/color';

describe('colour maths', () => {
  it('turns HSV into RGB and hex round the ring', () => {
    expect(hsvToHex(0, 1, 1)).toBe('#ff0000');
    expect(hsvToHex(60, 1, 1)).toBe('#ffff00');
    expect(hsvToHex(120, 1, 1)).toBe('#00ff00');
    expect(hsvToHex(240, 1, 1)).toBe('#0000ff');
    expect(hsvToHex(360, 1, 1)).toBe('#ff0000');
    expect(hsvToHex(200, 0, 1)).toBe('#ffffff');
    expect(hsvToHex(200, 1, 0)).toBe('#000000');
    expect(hsvToRgb(215, 0.865, 0.898)).toEqual({ r: 31, g: 113, b: 229 });
  });

  it('reads hex back to RGB and HSV', () => {
    expect(hexToRgb('#1f6fe5')).toEqual({ r: 31, g: 111, b: 229 });
    expect(hexToRgb('#abc')).toEqual({ r: 170, g: 187, b: 204 });
    expect(hexToRgb('nope')).toBeNull();
    const hsv = hexToHsv('#1f6fe5');
    expect(hsvToHex(hsv.h, hsv.s, hsv.v)).toBe('#1f6fe5');
    expect(rgbToHex(31, 111, 229)).toBe('#1f6fe5');
    expect(rgbToHex(-4, 300, 9.6)).toBe('#00ff0a');
  });

  it('keeps the hue of a grey, and black keeps its strength too, so the ring doesn’t jump', () => {
    expect(rgbToHsv(128, 128, 128, 210)).toEqual({ h: 210, s: 0, v: 128 / 255 });
    expect(hexToHsv('#000000', { h: 120, s: 0.7, v: 0.4 })).toEqual({ h: 120, s: 0.7, v: 0 });
    expect(hexToHsv('#808080', { h: 45, s: 0.2, v: 0.6 }).h).toBe(45);
  });

  it('writes colours for styles and for the native page', () => {
    expect(rgba('#1f6fe5', 0.3)).toBe('rgba(31, 111, 229, 0.3)');
    expect(rgba('nope', 1)).toBe('transparent');
    expect(argbHex('#1f6fe5', 0.3)).toBe('#4d1f6fe5');
    expect(argbHex('#1f6fe5', 1)).toBe('#ff1f6fe5');
    expect(argbHex('#1f6fe5', 0.02)).toBe('#051f6fe5');
    expect(argbHex('nope', 1)).toBe('');
    expect(luminance('#ffffff')).toBeCloseTo(1);
    expect(luminance('#000000')).toBe(0);
  });
});
