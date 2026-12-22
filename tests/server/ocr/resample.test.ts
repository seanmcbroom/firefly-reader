import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { grayRaster, type Raster } from '../../../src/server/ocr/image.ts';
import {
  resizeAreaInto,
  resizeCubicInto,
  resizeInto,
} from '../../../src/server/ocr/resample.ts';

type Resize = typeof resizeInto;

const gray = (w: number, h: number, data: number[]): Raster =>
  grayRaster(w, h, Uint8Array.from(data));

/** The whole image resampled to w x h: each plane's values as 0..255, rounded to 2 decimals. */
function resized(fn: Resize, img: Raster, w: number, h: number): number[][] {
  const out = new Float32Array(3 * w * h);
  const all = { x: 0, y: 0, w: img.width, h: img.height };
  fn(img, all, { out, outW: w, outH: h, w, h });
  const v = [...out].map(x => Math.round(x * 25500) / 100);
  return [0, 1, 2].map(p => v.slice(p * w * h, (p + 1) * w * h));
}

for (const [name, fn] of [
  ['resizeInto', resizeInto],
  ['resizeCubicInto', resizeCubicInto],
  ['resizeAreaInto', resizeAreaInto],
] as const)
  describe(name, () => {
    it('copies an image at its own size, gray in all three planes', () => {
      const px = [0, 50, 100, 150, 200, 250];
      assert.deepEqual(resized(fn, gray(3, 2, px), 3, 2), [px, px, px]);
    });

    it('gives the planes in B, G, R order', () => {
      const img: Raster = {
        width: 1,
        height: 1,
        channels: 4,
        data: Uint8Array.from([10, 20, 30, 255]),
      };
      assert.deepEqual(resized(fn, img, 1, 1), [[30], [20], [10]]);
    });

    it('keeps a flat image flat', () => {
      const flat = gray(4, 4, Array<number>(16).fill(120));
      for (const [w, h] of [
        [8, 8],
        [2, 2],
      ] as const)
        assert.ok(resized(fn, flat, w, h)[0]?.every(v => v === 120));
    });

    it('reads only its rectangle and writes only its image of the batch', () => {
      const img = gray(4, 1, [10, 20, 30, 40]);
      const out = new Float32Array(2 * 3 * 3).fill(-1); // two 3x1 images
      const to = { out, outW: 3, outH: 1, base: 9, w: 2, h: 1 };
      fn(img, { x: 1, y: 0, w: 2, h: 1 }, to);
      const px = [...out].map(v => (v < 0 ? -1 : Math.round(v * 255)));
      assert.deepEqual(px.slice(0, 9), Array(9).fill(-1));
      assert.deepEqual(px.slice(9), [20, 30, -1, 20, 30, -1, 20, 30, -1]);
    });
  });

describe('enlarging', () => {
  const edge = gray(2, 1, [0, 200]);

  it('resizeInto blends between pixel centres', () => {
    assert.deepEqual(resized(resizeInto, edge, 4, 1)[0], [0, 50, 150, 200]);
  });

  it('resizeCubicInto is sharper, and stays within 0..255', () => {
    const [a = 0, b = 0, c = 0, d = 0] =
      resized(resizeCubicInto, edge, 4, 1)[0] ?? [];
    assert.ok(b < 50 && c > 150, `${b}, ${c}`);
    assert.ok(a >= 0 && d <= 255);
  });
});

describe('resizeAreaInto', () => {
  it('averages each axis by the share of the pixels it covers, at any small shrink', () => {
    const w = 23,
      h = 17,
      data = Uint8Array.from({ length: w * h * 4 }, (_, i) => (i * 97) % 251);
    for (const [dw, dh] of [
      [23, 17],
      [19, 11],
      [12, 9],
    ] as const) {
      const out = new Float32Array(3 * dw * dh);
      resizeAreaInto(
        { width: w, height: h, channels: 4, data } as Raster,
        { x: 0, y: 0, w, h },
        { out, outW: dw, outH: dh, w: dw, h: dh },
      );
      for (let y = 0; y < dh; y++)
        for (let x = 0; x < dw; x++)
          for (let c = 0; c < 3; c++) {
            let sum = 0,
              area = 0;
            for (let sy = 0; sy < h; sy++)
              for (let sx = 0; sx < w; sx++) {
                const part =
                  Math.max(
                    0,
                    Math.min(((x + 1) * w) / dw, sx + 1) -
                      Math.max((x * w) / dw, sx),
                  ) *
                  Math.max(
                    0,
                    Math.min(((y + 1) * h) / dh, sy + 1) -
                      Math.max((y * h) / dh, sy),
                  );
                sum += part * (data[(sy * w + sx) * 4 + 2 - c] ?? 0);
                area += part;
              }
            const got = out[c * dw * dh + y * dw + x] ?? NaN;
            assert.ok(Math.abs(got - sum / area / 255) < 1e-6);
          }
    }
  });

  it('averages the pixels each output pixel covers, by their share', () => {
    const img = gray(4, 2, [0, 100, 200, 200, 0, 100, 0, 0]);
    assert.deepEqual(resized(resizeAreaInto, img, 2, 1)[0], [50, 100]);
    // 3 pixels into 2: the middle one counts half for each
    const third = gray(3, 1, [0, 90, 240]);
    assert.deepEqual(resized(resizeAreaInto, third, 2, 1)[0], [30, 190]);
  });
});
