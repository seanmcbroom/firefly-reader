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
  const { w: dw, h: dh } = to;
  const nc = n === 1 ? 1 : 3;
  // the two source samples of each output column, and the second one's weight
  const left = new Int32Array(dw),
    right = new Int32Array(dw),
    wr = new Float64Array(dw);
  for (let x = 0; x < dw; x++) {
    const fx = Math.min(sw - 1, Math.max(0, rx + ((x + 0.5) * rw) / dw - 0.5));
    const x0 = Math.floor(fx);
    left[x] = x0 * n;
    right[x] = Math.min(sw - 1, x0 + 1) * n;
    wr[x] = fx - x0;
  }
  const across = (y: number, row: Float64Array): void => {
    const line = y * sw * n;
    for (let x = 0, o = 0; x < dw; x++) {
      const a = line + (left[x] ?? 0),
        b = line + (right[x] ?? 0),
        w = wr[x] ?? 0;
      if (nc === 1) {
        row[o++] = (data[a] ?? 0) * (1 - w) + (data[b] ?? 0) * w;
        continue;
      }
      row[o++] = (data[a + 2] ?? 0) * (1 - w) + (data[b + 2] ?? 0) * w;
      row[o++] = (data[a + 1] ?? 0) * (1 - w) + (data[b + 1] ?? 0) * w;
      row[o++] = (data[a] ?? 0) * (1 - w) + (data[b] ?? 0) * w;
    }
  };
  // The source rows above and below the output row, resampled across. Enlarging uses the same two for several output rows.
  let top = new Float64Array(dw * nc),
    bottom = new Float64Array(dw * nc),
    topY = -1,
    bottomY = -1;
  const out = new Float64Array(dw * nc);
  for (let y = 0; y < dh; y++) {
    const fy = Math.min(sh - 1, Math.max(0, ry + ((y + 0.5) * rh) / dh - 0.5));
    const y0 = Math.floor(fy),
      y1 = Math.min(sh - 1, y0 + 1),
      wy = fy - y0;
    if (topY !== y0 && bottomY === y0) {
      [top, bottom] = [bottom, top];
      [topY, bottomY] = [bottomY, topY];
    }
    if (topY !== y0) across((topY = y0), top);
    if (bottomY !== y1) across((bottomY = y1), bottom);
    for (let i = 0; i < out.length; i++)
      out[i] = (top[i] ?? 0) * (1 - wy) + (bottom[i] ?? 0) * wy;
    writeRow(out, y, nc, to);
  }
}

/** Put an output row (`nc` values a pixel, 0..255) in the target's planes. */
function writeRow(row: Float64Array, y: number, nc: number, to: Target): void {
  const { out, outW, outH, base = 0, w } = to;
  const plane = outW * outH,
    o = base + y * outW;
  if (nc === 1) {
    for (let x = 0; x < w; x++) out[o + x] = (row[x] ?? 0) / 255;
    out.copyWithin(o + plane, o, o + w);
    out.copyWithin(o + 2 * plane, o, o + w);
    return;
  }
  for (let x = 0, i = 0; x < w; x++) {
    out[o + x] = (row[i++] ?? 0) / 255;
    out[o + x + plane] = (row[i++] ?? 0) / 255;
    out[o + x + 2 * plane] = (row[i++] ?? 0) / 255;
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
  const { w: dw, h: dh } = to;
  const nc = n === 1 ? 1 : 3;
  const xs = spans(dw, rw),
    ys = spans(dh, rh);
  if (
    nc === 3 &&
    rw >= TAPS &&
    rh >= TAPS &&
    xs.most <= TAPS &&
    ys.most <= TAPS
  ) {
    shrinkALittle(img, src, to, taps(xs, dw, rw), taps(ys, dh, rh));
    return;
  }
  // One source row averaged across. The row where two output rows meet serves both.
  const line = new Float64Array(dw * nc),
    row = new Float64Array(dw * nc);
  let lineY = -1;
  const across = (y: number): void => {
    let p = ((ry + y) * sw + rx) * n;
    const start = p;
    for (let x = 0, k = 0, o = 0; x < dw; x++) {
      const end = xs.start[x + 1] ?? 0;
      p = start + (xs.first[x] ?? 0) * n;
      if (nc === 1) {
        let v = 0;
        for (; k < end; k++, p++) v += (data[p] ?? 0) * (xs.share[k] ?? 0);
        line[o++] = v;
        continue;
      }
      let r = 0,
        g = 0,
        b = 0;
      for (; k < end; k++, p += n) {
        const w = xs.share[k] ?? 0;
        r += (data[p] ?? 0) * w;
        g += (data[p + 1] ?? 0) * w;
        b += (data[p + 2] ?? 0) * w;
      }
      line[o++] = b;
      line[o++] = g;
      line[o++] = r;
    }
  };
  for (let y = 0; y < dh; y++) {
    row.fill(0);
    const from = ys.start[y] ?? 0,
      end = ys.start[y + 1] ?? 0;
    for (let k = from; k < end; k++) {
      const sy = (ys.first[y] ?? 0) + k - from,
        w = ys.share[k] ?? 0;
      if (lineY !== sy) across((lineY = sy));
      for (let i = 0; i < row.length; i++)
        row[i] = (row[i] ?? 0) + (line[i] ?? 0) * w;
    }
    writeRow(row, y, nc, to);
  }
}

/** Shrunk to no less than half, an output pixel covers at most this many source pixels each way. */
const TAPS = 3;

/** For each of `size` outputs: its first source cell and the weights of TAPS cells from there (0 for those it doesn't cover). */
interface Taps {
  first: Int32Array;
  w: Float64Array;
}

function taps({ first, start, share }: Spans, size: number, r: number): Taps {
  const from = new Int32Array(size),
    w = new Float64Array(size * TAPS);
  for (let d = 0; d < size; d++) {
    const f = first[d] ?? 0,
      a = Math.min(f, r - TAPS); // no cell past the end
    from[d] = a;
    for (let k = start[d] ?? 0, i = f - a; k < (start[d + 1] ?? 0); k++, i++)
      w[d * TAPS + i] = share[k] ?? 0;
  }
  return { first: from, w };
}

/**
 * resizeAreaInto for color rasters shrunk to no less than half, as a 1080p or 1440p screen is for the detector: the same sums
 * without inner loops, 2-3 times as fast.
 */
function shrinkALittle(
  { width: sw, data, channels: n }: Raster,
  { x: rx, y: ry }: Rect,
  { out, outW, outH, base = 0, w: dw, h: dh }: Target,
  xs: Taps,
  ys: Taps,
): void {
  const plane = outW * outH,
    { first, w: xw } = xs;
  // the last TAPS source rows averaged across, each in its blue, green and red part; row y is in lines[y % TAPS]
  const lines = Array.from({ length: TAPS }, () => new Float64Array(3 * dw)),
    held = new Int32Array(TAPS).fill(-1);
  const across = (y: number): Float64Array => {
    const line = lines[y % TAPS] as Float64Array;
    if (held[y % TAPS] === y) return line;
    held[y % TAPS] = y;
    const start = ((ry + y) * sw + rx) * n;
    for (let x = 0, k = 0; x < dw; x++, k += TAPS) {
      const p = start + (first[x] as number) * n,
        q = p + n,
        s = q + n;
      const a = xw[k] as number,
        b = xw[k + 1] as number,
        c = xw[k + 2] as number;
      line[x] =
        (data[p + 2] as number) * a +
        (data[q + 2] as number) * b +
        (data[s + 2] as number) * c;
      line[x + dw] =
        (data[p + 1] as number) * a +
        (data[q + 1] as number) * b +
        (data[s + 1] as number) * c;
      line[x + 2 * dw] =
        (data[p] as number) * a +
        (data[q] as number) * b +
        (data[s] as number) * c;
    }
    return line;
  };
  for (let y = 0; y < dh; y++) {
    const from = ys.first[y] as number;
    const l0 = across(from),
      l1 = across(from + 1),
      l2 = across(from + 2);
    const a = ys.w[y * TAPS] as number,
      b = ys.w[y * TAPS + 1] as number,
      c = ys.w[y * TAPS + 2] as number;
    for (let ch = 0; ch < 3; ch++)
      for (
        let i = ch * dw, o = base + ch * plane + y * outW;
        i < (ch + 1) * dw;
        i++, o++
      )
        out[o] =
          ((l0[i] as number) * a +
            (l1[i] as number) * b +
            (l2[i] as number) * c) /
          255;
  }
}

/** The source cells each of `size` output columns (rows) covers when `r` are averaged into them. */
interface Spans {
  /** Each output's first source cell. */
  first: Int32Array;
  /** Where each output's shares start in `share` (one more entry: where the last ends). */
  start: Int32Array;
  share: Float64Array;
  /** The most cells one output covers. */
  most: number;
}

function spans(size: number, r: number): Spans {
  const first = new Int32Array(size),
    start = new Int32Array(size + 1),
    share: number[] = [];
  let most = 0;
  for (let d = 0; d < size; d++) {
    const a = (d * r) / size,
      b = ((d + 1) * r) / size;
    first[d] = Math.floor(a);
    for (let k = Math.floor(a); k < Math.min(r, Math.ceil(b)); k++)
      share.push((Math.min(b, k + 1) - Math.max(a, k)) / (b - a));
    start[d + 1] = share.length;
    most = Math.max(most, share.length - (start[d] ?? 0));
  }
  return { first, start, share: Float64Array.from(share), most };
}
