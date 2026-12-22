// Resampling part of an image into a model's input: a CHW float32 tensor (B, G, R planes, 0..1), as OpenCV does it.
import type { Raster } from './image.ts';

/** A rectangle of the source image. */
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where a resample goes: the top left of an `outW` x `outH` image starting at `base` in `out` (one image of a batch). */
interface Target {
  out: Float32Array;
  outW: number;
  outH: number;
  base?: number;
  /** The size the source rectangle is scaled to. */
  w: number;
  h: number;
}

/**
 * Bilinear resample of a source rectangle into a CHW float32 tensor (B, G, R planes, 0..1), the way OpenCV's INTER_LINEAR does.
 * A gray raster puts the same value in all three planes.
 */
export function resizeInto(img: Raster, src: Rect, to: Target): void {
  const { width: sw, height: sh, data, channels: n } = img;
  const { x: rx, y: ry, w: rw, h: rh } = src;
  const { out, outW, outH, base = 0, w: dw, h: dh } = to;
  const plane = outW * outH;
  for (let y = 0; y < dh; y++) {
    const fy = Math.min(sh - 1, Math.max(0, ry + ((y + 0.5) * rh) / dh - 0.5));
    const y0 = Math.floor(fy),
      y1 = Math.min(sh - 1, y0 + 1),
      wy = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = Math.min(
        sw - 1,
        Math.max(0, rx + ((x + 0.5) * rw) / dw - 0.5),
      );
      const x0 = Math.floor(fx),
        x1 = Math.min(sw - 1, x0 + 1),
        wx = fx - x0;
      const i00 = (y0 * sw + x0) * n,
        i01 = (y0 * sw + x1) * n,
        i10 = (y1 * sw + x0) * n,
        i11 = (y1 * sw + x1) * n;
      const o = base + y * outW + x;
      if (n === 1) {
        const top = (data[i00] ?? 0) * (1 - wx) + (data[i01] ?? 0) * wx;
        const bottom = (data[i10] ?? 0) * (1 - wx) + (data[i11] ?? 0) * wx;
        out[o] =
          out[o + plane] =
          out[o + 2 * plane] =
            (top * (1 - wy) + bottom * wy) / 255;
        continue;
      }
      for (let c = 0; c < 3; c++) {
        const ch = 2 - c;
        const top =
          (data[i00 + ch] ?? 0) * (1 - wx) + (data[i01 + ch] ?? 0) * wx;
        const bottom =
          (data[i10 + ch] ?? 0) * (1 - wx) + (data[i11 + ch] ?? 0) * wx;
        out[o + c * plane] = (top * (1 - wy) + bottom * wy) / 255;
      }
    }
  }
}

/** OpenCV's bicubic kernel (A = -0.75): the weights of the samples at floor(f) - 1 .. floor(f) + 2, where t = f - floor(f). */
function cubicWeights(t: number): [number, number, number, number] {
  const A = -0.75,
    u = t + 1,
    v = 1 - t;
  const w0 = ((A * u - 5 * A) * u + 8 * A) * u - 4 * A;
  const w1 = ((A + 2) * t - (A + 3)) * t * t + 1;
  const w2 = ((A + 2) * v - (A + 3)) * v * v + 1;
  return [w0, w1, w2, 1 - w0 - w1 - w2];
}

/**
 * Bicubic resample of a source rectangle into a CHW float32 tensor, like OpenCV's INTER_CUBIC on the cropped rectangle (its
 * edges repeat, and values are rounded to 0..255 as an 8-bit image's are). Used to enlarge recognizer pieces: small text keeps
 * sharper strokes than with bilinear (meikiocr benchmark, synth-v2: line CER 0.191 -> 0.183, small text 0.270 -> 0.257).
 */
export function resizeCubicInto(img: Raster, src: Rect, to: Target): void {
  const { width: sw, data, channels: n } = img;
  const { x: rx, y: ry, w: rw, h: rh } = src;
  const { out, outW, outH, base = 0, w: dw, h: dh } = to;
  const plane = outW * outH,
    nc = n === 1 ? 1 : 3;
  // The 4 source indices (inside the rectangle) and weights of each output column or row.
  const taps = (size: number, r: number): [Int32Array, Float64Array] => {
    const idx = new Int32Array(size * 4),
      wt = new Float64Array(size * 4);
    for (let d = 0; d < size; d++) {
      const f = ((d + 0.5) * r) / size - 0.5,
        i = Math.floor(f),
        w = cubicWeights(f - i);
      for (let k = 0; k < 4; k++) {
        idx[d * 4 + k] = Math.min(r - 1, Math.max(0, i - 1 + k));
        wt[d * 4 + k] = w[k] ?? 0;
      }
    }
    return [idx, wt];
  };
  const [xi, xw] = taps(dw, rw),
    [yi, yw] = taps(dh, rh);
  // Pass 1: each source row of the rectangle resampled across (B, G, R; an enlarged piece has few source rows).
  const mid = new Float64Array(rh * dw * nc);
  for (let y = 0; y < rh; y++) {
    const row = (ry + y) * sw + rx;
    for (let x = 0; x < dw; x++) {
      const t = x * 4;
      const p0 = (row + (xi[t] ?? 0)) * n,
        p1 = (row + (xi[t + 1] ?? 0)) * n,
        p2 = (row + (xi[t + 2] ?? 0)) * n,
        p3 = (row + (xi[t + 3] ?? 0)) * n;
      const w0 = xw[t] ?? 0,
        w1 = xw[t + 1] ?? 0,
        w2 = xw[t + 2] ?? 0,
        w3 = xw[t + 3] ?? 0;
      for (let c = 0; c < nc; c++) {
        const ch = n === 1 ? 0 : 2 - c;
        mid[(y * dw + x) * nc + c] =
          (data[p0 + ch] ?? 0) * w0 +
          (data[p1 + ch] ?? 0) * w1 +
          (data[p2 + ch] ?? 0) * w2 +
          (data[p3 + ch] ?? 0) * w3;
      }
    }
  }
  // Pass 2: down, rounded to 0..255 as an 8-bit image is.
  for (let y = 0; y < dh; y++) {
    const t = y * 4;
    const r0 = (yi[t] ?? 0) * dw,
      r1 = (yi[t + 1] ?? 0) * dw,
      r2 = (yi[t + 2] ?? 0) * dw,
      r3 = (yi[t + 3] ?? 0) * dw;
    const w0 = yw[t] ?? 0,
      w1 = yw[t + 1] ?? 0,
      w2 = yw[t + 2] ?? 0,
      w3 = yw[t + 3] ?? 0;
    for (let x = 0; x < dw; x++) {
      const o = base + y * outW + x;
      for (let c = 0; c < nc; c++) {
        const v =
          (mid[(r0 + x) * nc + c] ?? 0) * w0 +
          (mid[(r1 + x) * nc + c] ?? 0) * w1 +
          (mid[(r2 + x) * nc + c] ?? 0) * w2 +
          (mid[(r3 + x) * nc + c] ?? 0) * w3;
        const q = Math.min(255, Math.max(0, Math.round(v))) / 255;
        if (nc === 1) out[o] = out[o + plane] = out[o + 2 * plane] = q;
        else out[o + c * plane] = q;
      }
    }
  }
}

/**
 * Area-average downscale of a source rectangle into a CHW float32 tensor, like OpenCV's INTER_AREA: each output pixel is the
 * mean of the source pixels it covers (partly covered ones by their share). For the segmentation detector's input, where
 * bilinear would alias the thin strokes of small text.
 */
export function resizeAreaInto(img: Raster, src: Rect, to: Target): void {
  const { width: sw, data, channels: n } = img;
  const { x: rx, y: ry, w: rw, h: rh } = src;
  const { out, outW, outH, base = 0, w: dw, h: dh } = to;
  const plane = outW * outH,
    nc = n === 1 ? 1 : 3;
  // the source cells each output column or row covers, and their shares
  const spans = (size: number, r: number): [number, number][][] =>
    Array.from({ length: size }, (_, d) => {
      const a = (d * r) / size,
        b = ((d + 1) * r) / size,
        cells: [number, number][] = [];
      for (let k = Math.floor(a); k < Math.min(r, Math.ceil(b)); k++)
        cells.push([k, (Math.min(b, k + 1) - Math.max(a, k)) / (b - a)]);
      return cells;
    });
  const xs = spans(dw, rw),
    ys = spans(dh, rh);
  const row = new Float64Array(dw * nc);
  for (let y = 0; y < dh; y++) {
    row.fill(0);
    for (const [sy, wy] of ys[y] ?? []) {
      const line = (ry + sy) * sw + rx;
      for (let x = 0; x < dw; x++)
        for (const [sx, wx] of xs[x] ?? []) {
          const p = (line + sx) * n,
            w = wx * wy;
          for (let c = 0; c < nc; c++)
            row[x * nc + c] =
              (row[x * nc + c] ?? 0) +
              (data[p + (n === 1 ? 0 : 2 - c)] ?? 0) * w;
        }
    }
    for (let x = 0; x < dw; x++) {
      const o = base + y * outW + x;
      for (let c = 0; c < nc; c++) {
        const q = (row[x * nc + c] ?? 0) / 255;
        if (nc === 1) out[o] = out[o + plane] = out[o + 2 * plane] = q;
        else out[o + c * plane] = q;
      }
    }
  }
}
