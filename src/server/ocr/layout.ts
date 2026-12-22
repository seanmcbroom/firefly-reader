// The geometry of a MeikiOCR read (meiki.ts): text lines from the detector's map, the pieces each line is read in, reading
// order with vertical text, and a line's characters from what its pieces found. No models here, only numbers.
import type { OcrChar } from '../../shared/api.ts';

/** The recognizer's largest input. */
export const REC_W = 960,
  REC_H = 32;
/**
 * The input widths the recognizer runs at: a piece goes to the narrowest one that holds it. Text fills only 25-40% of 960 on real
 * screens, and a run's time grows with its width. Few of them, as the GPU sets up buffers for each.
 */
export const REC_WIDTHS = [160, 320, 480, 640, REC_W];
// The vertical recognizer: a column scaled to 32 wide; it reports at most 24 characters. It reads short inputs
// much better than full ones, so a column taller than 320 is read in segments of 320 overlapping by 64, all in the scaled size
// (meikiocr benchmark, synth-v2: vertical CER 0.387 -> 0.327 against segments of 420 from 480).
export const VREC_W = 32;
const VREC_SEGMENT = 320,
  VREC_OVERLAP = 64;
/** The vertical recognizer's input heights, as REC_WIDTHS. */
export const VREC_HEIGHTS = [160, VREC_SEGMENT];
const X_OVERLAP = 0.3; // two characters overlapping more than this are one (the lower-confidence one is dropped)
const MAX_CHARS = 40; // the recognizer reads at most 48 characters; longer lines are read in pieces
// The segmentation detector (detect.onnx's one output is a map of text "kernels": each line shrunk by SEG_SHRINK of its
// thickness per side) reads the screen scaled to at most SEG_MAX_SIDE (a screen smaller than
// SEG_MIN_SIDE is enlarged to it, so a small window's 8 px text is read at ~14 px; sides multiples of 32). Its lines are the
// connected regions of the map above SEG_BIN, split where several rows touch (SEG_SPLIT), whose mean is at least SEG_THRESHOLD,
// grown back by the shrink, then pieces of one line rejoined (SEG_MERGE_*). It has no limit on lines, and small text on a large
// screen stays readable. Lab, 15 hand-labelled game screenshots: line error rate 0.496 -> 0.247 with the split, the rejoin and
// SEG_THRESHOLD 0.7 rather than 0.5 (20-40% fewer false lines on game art and UI at the same F1 on the validation sets).
const SEG_MAX_SIDE = 1600,
  SEG_MIN_SIDE = 960,
  SEG_SHRINK = 0.2,
  SEG_BIN = 0.3,
  SEG_THRESHOLD = 0.7,
  SEG_MIN_AREA = 2,
  // a region is cut at a row (column) whose summed probability is under this share of the fullest row on each side of it
  SEG_SPLIT = 0.65,
  // two pieces of a row (column) are one line when they share this share of the thinner one's height and lie at most
  // SEG_MERGE_GAP of the thicker one's height apart
  SEG_MERGE_OVERLAP = 0.6,
  SEG_MERGE_GAP = 0.5;

export interface LineBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Read as a column, top to bottom (only with vertical text on). */
  vertical?: boolean;
}

/** A character the recognizer read: where it starts and ends along its line (x, or y in a column), in image pixels. */
export interface ReadChar {
  c: string;
  from: number;
  to: number;
  conf: number;
}

/**
 * The segmentation detector's input size for a w x h image: scaled to at most SEG_MAX_SIDE, or enlarged to SEG_MIN_SIDE when its
 * long side is shorter (lab, real screenshots: desktop line error rate 0.356 -> 0.288), sides rounded to multiples of 32.
 */
export function segInputSize(w: number, h: number): [number, number] {
  const long = Math.max(w, h),
    s =
      long < SEG_MIN_SIDE
        ? SEG_MIN_SIDE / long
        : Math.min(1, SEG_MAX_SIDE / long);
  return [
    Math.max(32, Math.round((w * s) / 32) * 32),
    Math.max(32, Math.round((h * s) / 32) * 32),
  ];
}

// linesFromTextMap's region labels and fill stack, kept between reads (they run one at a time)
let labels = new Int32Array(0),
  stack = new Int32Array(0);

/**
 * Text lines from a segmentation detector's map (`mw` x `mh` probabilities, row by row). Cells above SEG_BIN form 4-connected
 * regions. A region of at least SEG_MIN_AREA cells whose mean is at least SEG_THRESHOLD is cut into its rows or columns where
 * they touch (`splitBands`); each piece that again passes both is a line's kernel, grown back on every side by its thickness x
 * SEG_SHRINK / (1 - 2 x SEG_SHRINK), then scaled to image pixels (`sx`, `sy` per cell) and clamped.
 */
export function linesFromTextMap(
  map: ArrayLike<number | bigint>,
  mw: number,
  mh: number,
  sx: number,
  sy: number,
  width: number,
  height: number,
): LineBox[] {
  if (labels.length < mw * mh) {
    labels = new Int32Array(mw * mh);
    stack = new Int32Array(mw * mh);
  } else labels.fill(0, 0, mw * mh);
  const label = labels;
  const on = (i: number): boolean => Number(map[i]) > SEG_BIN;
  const lines: LineBox[] = [];
  let k = 0;
  for (let start = 0; start < mw * mh; start++) {
    if (label[start] || !on(start)) continue;
    k++;
    let top = 0,
      area = 0,
      sum = 0,
      x1 = mw,
      y1 = mh,
      x2 = 0,
      y2 = 0;
    stack[top++] = start;
    label[start] = k;
    while (top) {
      const i = stack[--top] ?? 0,
        x = i % mw,
        y = (i - x) / mw;
      area++;
      sum += Number(map[i]);
      x1 = Math.min(x1, x);
      x2 = Math.max(x2, x);
      y1 = Math.min(y1, y);
      y2 = Math.max(y2, y);
      const visit = (j: number): void => {
        if (!label[j] && on(j)) {
          label[j] = k;
          stack[top++] = j;
        }
      };
      if (x > 0) visit(i - 1);
      if (x < mw - 1) visit(i + 1);
      if (y > 0) visit(i - mw);
      if (y < mh - 1) visit(i + mw);
    }
    if (area < SEG_MIN_AREA || sum / area < SEG_THRESHOLD) continue;
    const w = x2 + 1 - x1,
      h = y2 + 1 - y1;
    const pieces: [number, number, number, number][] =
      Math.min(w, h) > 2
        ? splitBands(map, label, k, mw, x1, y1, w, h)
        : [[0, h, 0, w]];
    for (const [r0, r1, c0, c1] of pieces) {
      let cells = 0,
        psum = 0;
      for (let r = r0; r < r1; r++)
        for (let c = c0; c < c1; c++) {
          const i = (y1 + r) * mw + x1 + c;
          if (label[i] !== k) continue;
          cells++;
          psum += Number(map[i]);
        }
      if (cells < SEG_MIN_AREA || psum / cells < SEG_THRESHOLD) continue;
      // cell k covers [k, k + 1)
      const d =
        (Math.min(c1 - c0, r1 - r0) * SEG_SHRINK) / (1 - 2 * SEG_SHRINK);
      const line = {
        x1: Math.max(0, Math.floor((x1 + c0 - d) * sx)),
        y1: Math.max(0, Math.floor((y1 + r0 - d) * sy)),
        x2: Math.min(width, Math.ceil((x1 + c1 + d) * sx)),
        y2: Math.min(height, Math.ceil((y1 + r1 + d) * sy)),
      };
      if (line.x2 > line.x1 && line.y2 > line.y1) lines.push(line);
    }
  }
  return lines;
}

/**
 * Region `k` of the map (its `w` x `h` bounding box at `x0`, `y0`; `label` gives each cell's region) cut into the rows of a block
 * whose lines touch: across its rows if it is at least as wide as tall, else across its columns. A row (column) is a gap when
 * its summed probability is under SEG_SPLIT of the fullest one on each side of it. Bands under a third of the thickest one's
 * thickness are edge noise and dropped. Answers [r0, r1, c0, c1] boxes in the region's cells (the whole region if uncut).
 */
function splitBands(
  map: ArrayLike<number | bigint>,
  label: Int32Array,
  k: number,
  mw: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
): [number, number, number, number][] {
  const across = w >= h,
    n = across ? h : w;
  const profile = new Float64Array(n);
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const i = (y0 + r) * mw + x0 + c;
      const p = across ? r : c;
      if (label[i] === k) profile[p] = (profile[p] ?? 0) + Number(map[i]);
    }
  const left = new Float64Array(n),
    right = new Float64Array(n);
  for (let i = 0; i < n; i++)
    left[i] = Math.max(i > 0 ? (left[i - 1] ?? 0) : 0, profile[i] ?? 0);
  for (let i = n - 1; i >= 0; i--)
    right[i] = Math.max(i < n - 1 ? (right[i + 1] ?? 0) : 0, profile[i] ?? 0);
  const runs: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const p = profile[i] ?? 0;
    const full =
      i < n &&
      (i === 0 || i === n - 1
        ? p > 0
        : p >= SEG_SPLIT * Math.min(left[i - 1] ?? 0, right[i + 1] ?? 0));
    if (full && start < 0) start = i;
    else if (!full && start >= 0) {
      runs.push([start, i]);
      start = -1;
    }
  }
  if (runs.length < 2) return [[0, h, 0, w]];
  const thickest = Math.max(...runs.map(([a, b]) => b - a));
  const out: [number, number, number, number][] = [];
  for (const [a, b] of runs) {
    if (3 * (b - a) < thickest) continue;
    // the band's extent along the other axis
    let lo = Infinity,
      hi = -1;
    for (let r = across ? a : 0; r < (across ? b : h); r++)
      for (let c = across ? 0 : a; c < (across ? w : b); c++)
        if (label[(y0 + r) * mw + x0 + c] === k) {
          const o = across ? c : r;
          lo = Math.min(lo, o);
          hi = Math.max(hi, o);
        }
    if (hi >= 0) out.push(across ? [a, b, lo, hi + 1] : [lo, hi + 1, a, b]);
  }
  return out;
}

/**
 * The lines with the pieces of one line joined back: faint or dithered glyphs leave holes in the map. Two rows (w >= h) that
 * share at least SEG_MERGE_OVERLAP of the thinner one's height and lie at most SEG_MERGE_GAP of the thicker one's height apart
 * become one line, and two columns likewise along their length.
 */
export function mergeRowFragments(lines: LineBox[]): LineBox[] {
  const out = lines.map(l => ({ ...l }));
  for (let merged = true; merged;) {
    merged = false;
    search: for (let i = 0; i < out.length; i++)
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i],
          b = out[j];
        if (!a || !b) continue;
        const va = a.y2 - a.y1 > a.x2 - a.x1,
          vb = b.y2 - b.y1 > b.x2 - b.x1;
        if (va !== vb) continue;
        // along the reading axis (x for rows, y for columns) and across it
        const [a0, a1, b0, b1, ac0, ac1, bc0, bc1] = va
          ? [a.y1, a.y2, b.y1, b.y2, a.x1, a.x2, b.x1, b.x2]
          : [a.x1, a.x2, b.x1, b.x2, a.y1, a.y2, b.y1, b.y2];
        const thickA = ac1 - ac0,
          thickB = bc1 - bc0,
          shared = Math.min(ac1, bc1) - Math.max(ac0, bc0),
          space = Math.max(a0, b0) - Math.min(a1, b1);
        if (
          shared < SEG_MERGE_OVERLAP * Math.min(thickA, thickB) ||
          space > SEG_MERGE_GAP * Math.max(thickA, thickB)
        )
          continue;
        out[i] = {
          x1: Math.min(a.x1, b.x1),
          y1: Math.min(a.y1, b.y1),
          x2: Math.max(a.x2, b.x2),
          y2: Math.max(a.y2, b.y2),
        };
        out.splice(j, 1);
        merged = true;
        break search;
      }
  }
  return out;
}

/**
 * One recognizer input: part of a detected line (`line` indexes the lines), `len` pixels from `from` along it (x, or y in a
 * column), and the size it is scaled to inside the recognizer's input (32 high, or 32 wide for a column).
 */
export interface Piece {
  line: number;
  from: number;
  len: number;
  nw: number;
  nh: number;
}

/** Cut a detected line into the pieces the recognizer reads: long lines in overlapping pieces of at most MAX_CHARS. */
export function planPieces(l: LineBox, line: number): Piece[] {
  const w = l.x2 - l.x1,
    h = l.y2 - l.y1;
  const count = Math.max(1, Math.ceil(w / (h * MAX_CHARS)));
  const step = w / count,
    overlap = h * 0.5;
  const out: Piece[] = [];
  for (let k = 0; k < count; k++) {
    const x1 = Math.max(l.x1, Math.floor(l.x1 + k * step - (k ? overlap : 0)));
    const x2 = Math.min(
      l.x2,
      Math.ceil(l.x1 + (k + 1) * step + (k < count - 1 ? overlap : 0)),
    );
    const cw = x2 - x1;
    if (cw < 2) continue;
    let nh = REC_H,
      nw = Math.round(cw * (REC_H / h));
    if (nw > REC_W) {
      nh = Math.round(nh * (REC_W / nw));
      nw = REC_W;
    }
    out.push({
      line,
      from: x1,
      len: cw,
      nw: Math.max(1, nw),
      nh: Math.max(1, Math.min(REC_H, nh)),
    });
  }
  return out;
}

/**
 * Cut a column into the pieces the vertical recognizer reads: scaled to 32 wide, whole if it is then at most VREC_SEGMENT high, else in
 * segments of VREC_SEGMENT overlapping by VREC_OVERLAP (in the scaled size), the last one ending at the column's bottom.
 */
export function planVerticalPieces(l: LineBox, line: number): Piece[] {
  const w = l.x2 - l.x1,
    h = l.y2 - l.y1,
    scale = VREC_W / w;
  if (h * scale <= VREC_SEGMENT)
    return [
      {
        line,
        from: l.y1,
        len: h,
        nw: VREC_W,
        nh: Math.max(1, Math.min(VREC_SEGMENT, Math.round(h * scale))),
      },
    ];
  const segment = VREC_SEGMENT / scale,
    stride = (VREC_SEGMENT - VREC_OVERLAP) / scale;
  const starts: number[] = [];
  for (let y = l.y1; y + segment < l.y2; y += stride) starts.push(y);
  const last = l.y2 - segment;
  if (!starts.length || last > (starts.at(-1) ?? 0) + 1) starts.push(last);
  const out: Piece[] = [];
  for (const start of starts) {
    const y1 = Math.round(start),
      y2 = Math.min(l.y2, Math.round(start + segment));
    if (y2 - y1 < 2) continue;
    out.push({
      line,
      from: y1,
      len: y2 - y1,
      nw: VREC_W,
      nh: Math.max(1, Math.min(VREC_SEGMENT, Math.round((y2 - y1) * scale))),
    });
  }
  return out;
}

/** Pieces read in one recognizer run, all padded to the same input length (width, or height for columns). */
export interface Batch {
  length: number;
  pieces: Piece[];
}

/**
 * Group pieces into runs of at most `perRun`, all of a run read at the shortest length in use that holds them, short ones first.
 * Of `lengths` (ascending) those are used that cost least: a run costs its pieces' lengths added up, plus `runCost` (what
 * starting a run costs, in the same pixels). At 0 every piece gets the shortest length that holds it.
 */
export function planBatches(
  pieces: Piece[],
  lengths: readonly number[],
  perRun: number,
  vertical: boolean,
  runCost = 0,
): Batch[] {
  // the pieces by the shortest length that holds them
  const fits = lengths.map((length, i) =>
    pieces.filter(p => {
      const n = vertical ? p.nh : p.nw;
      return n > (lengths[i - 1] ?? 0) && n <= length;
    }),
  );
  // best[i]: the cheapest way to read the pieces of the first i lengths, the last of them at length i - 1
  const best: { cost: number; batches: Batch[] }[] = [{ cost: 0, batches: [] }];
  lengths.forEach((length, i) => {
    let least = { cost: Infinity, batches: [] as Batch[] };
    for (let from = i; from >= 0; from--) {
      const before = best[from];
      if (!before) continue;
      const group = fits.slice(from, i + 1).flat(),
        batches: Batch[] = [];
      for (let k = 0; k < group.length; k += perRun)
        batches.push({ length, pieces: group.slice(k, k + perRun) });
      const cost =
        before.cost + group.length * length + batches.length * runCost;
      if (cost < least.cost)
        least = { cost, batches: [...before.batches, ...batches] };
    }
    best.push(least);
  });
  return best.at(-1)?.batches ?? [];
}

/** A box this close to square (1 or 2 characters) could be a row or a column: its neighbours decide. */
const NEAR_SQUARE = 1.5;

/**
 * The detected lines as rows and columns, in reading order (with vertical text on). A line taller than it is wide is a column;
 * a nearly square one takes the shape of the closest clearly shaped line of about the same text size, or is a row.
 */
export function layoutLines(lines: LineBox[]): LineBox[] {
  const shape = lines.map(l => {
    const w = l.x2 - l.x1,
      h = l.y2 - l.y1;
    return Math.max(w, h) / Math.max(1, Math.min(w, h)) < NEAR_SQUARE
      ? null
      : h > w;
  });
  const size = (l: LineBox): number => Math.min(l.x2 - l.x1, l.y2 - l.y1);
  const gap = (a: LineBox, b: LineBox): number =>
    Math.hypot(
      Math.max(0, a.x1 - b.x2, b.x1 - a.x2),
      Math.max(0, a.y1 - b.y2, b.y1 - a.y2),
    );
  const laid = lines.map((l, i): LineBox => {
    let vertical = shape[i];
    if (vertical === null || vertical === undefined) {
      vertical = false;
      let best = Infinity;
      lines.forEach((o, j) => {
        const s = shape[j];
        if (s === null || s === undefined) return;
        const ratio = size(o) / Math.max(1, size(l));
        const d = gap(l, o);
        if (ratio > 1 / 1.5 && ratio < 1.5 && d < 3 * size(l) && d < best) {
          best = d;
          vertical = s;
        }
      });
    }
    return { ...l, vertical };
  });
  return orderLines(laid);
}

/**
 * Reading order: rows top to bottom (then left to right, as without vertical text); columns side by side (overlapping in y, at
 * most 1.5 column widths apart) form a block read right to left, placed by its top-left corner among the rows.
 */
function orderLines(lines: LineBox[]): LineBox[] {
  const cols = lines.filter(l => l.vertical);
  const block = cols.map((_, i) => i);
  const find = (i: number): number =>
    block[i] === i ? i : (block[i] = find(block[i] ?? i));
  cols.forEach((a, i) =>
    cols.forEach((b, j) => {
      if (j <= i) return;
      const width = Math.max(a.x2 - a.x1, b.x2 - b.x1);
      const xGap = Math.max(0, a.x1 - b.x2, b.x1 - a.x2);
      const yOverlap = Math.min(a.y2, b.y2) > Math.max(a.y1, b.y1);
      if (yOverlap && xGap < 1.5 * width) block[find(i)] = find(j);
    }),
  );
  const groups = new Map<number, LineBox[]>();
  cols.forEach((c, i) => {
    const k = find(i);
    groups.set(k, [...(groups.get(k) ?? []), c]);
  });
  const units = [
    ...lines.filter(l => !l.vertical).map(l => [l]),
    ...[...groups.values()].map(g => g.sort((a, b) => b.x2 - a.x2)),
  ];
  const top = (u: LineBox[]): number => Math.min(...u.map(l => l.y1));
  const left = (u: LineBox[]): number => Math.min(...u.map(l => l.x1));
  return units.sort((a, b) => top(a) - top(b) || left(a) - left(b)).flat();
}

/** A line's characters from what its pieces found, in image coordinates. */
export function lineChars(l: LineBox, found: ReadChar[]): OcrChar[] {
  // The same character can be read twice where two pieces overlap, or twice inside one piece: keep the most confident.
  found.sort((a, b) => b.conf - a.conf);
  const kept: ReadChar[] = [];
  for (const c of found) {
    const width = c.to - c.from + 1e-6;
    if (
      !kept.some(
        k =>
          Math.max(0, Math.min(c.to, k.to) - Math.max(c.from, k.from)) / width >
          X_OVERLAP,
      )
    )
      kept.push(c);
  }
  kept.sort((a, b) => a.from - b.from);
  // Same shape as the Windows engine's boxes: one box per character, all with the line's top and height (a column's left and
  // width).
  const h = l.y2 - l.y1,
    w = l.x2 - l.x1;
  return kept
    .filter(c => c.c.trim())
    .map(c =>
      l.vertical
        ? {
            c: c.c,
            x: l.x1,
            y: Math.round(c.from),
            w,
            h: Math.max(1, Math.round(c.to - c.from)),
          }
        : {
            c: c.c,
            x: Math.round(c.from),
            y: l.y1,
            w: Math.max(1, Math.round(c.to - c.from)),
            h,
          },
    );
}
