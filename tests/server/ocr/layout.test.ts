import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  REC_H,
  REC_W,
  REC_WIDTHS,
  VREC_HEIGHTS,
  VREC_W,
  layoutLines,
  lineChars,
  linesFromTextMap,
  mergeRowFragments,
  planBatches,
  planPieces,
  planVerticalPieces,
  segInputSize,
  type LineBox,
  type Piece,
} from '../../../src/server/ocr/layout.ts';

const box = (x1: number, y1: number, x2: number, y2: number): LineBox => ({
  x1,
  y1,
  x2,
  y2,
});

/** A w x h map with each [x1, y1, x2, y2, value] rectangle filled in. */
function textMap(
  w: number,
  h: number,
  rects: [number, number, number, number, number][],
): Float32Array {
  const map = new Float32Array(w * h);
  for (const [x1, y1, x2, y2, v] of rects)
    for (let y = y1; y < y2; y++) map.fill(v, y * w + x1, y * w + x2);
  return map;
}

describe('segInputSize', () => {
  it('shrinks a big screen and enlarges a small one, in multiples of 32', () => {
    assert.deepEqual(segInputSize(1920, 1080), [1600, 896]);
    assert.deepEqual(segInputSize(480, 270), [960, 544]);
    assert.deepEqual(segInputSize(1280, 720), [1280, 736]);
    assert.deepEqual(segInputSize(4000, 10), [1600, 32]);
  });
});

describe('linesFromTextMap', () => {
  it('grows a kernel back and scales it to the image', () => {
    // 6 cells thick: grown by 6 x 0.2 / 0.6 = 2 cells a side, then 2 image pixels a cell
    const map = textMap(60, 30, [[10, 10, 40, 16, 0.9]]);
    assert.deepEqual(linesFromTextMap(map, 60, 30, 2, 2, 120, 60), [
      box(16, 16, 84, 36),
    ]);
  });

  it('keeps a line inside the image', () => {
    const map = textMap(20, 10, [[0, 0, 20, 6, 0.9]]);
    assert.deepEqual(linesFromTextMap(map, 20, 10, 1, 1, 20, 10), [
      box(0, 0, 20, 8),
    ]);
  });

  it('drops faint regions and single cells', () => {
    const map = textMap(40, 20, [
      [2, 2, 20, 6, 0.5],
      [30, 10, 31, 11, 0.9],
    ]);
    assert.deepEqual(linesFromTextMap(map, 40, 20, 1, 1, 40, 20), []);
  });

  it('cuts two rows that touch', () => {
    const map = textMap(60, 30, [
      [10, 10, 50, 16, 0.9],
      [10, 16, 14, 18, 0.9], // a thin bridge between them
      [10, 18, 50, 24, 0.9],
    ]);
    const lines = linesFromTextMap(map, 60, 30, 1, 1, 60, 30);
    assert.deepEqual(lines, [box(8, 8, 52, 18), box(8, 16, 52, 26)]);
  });

  it('forgets the last map, a bigger one too', () => {
    linesFromTextMap(
      textMap(50, 50, [[0, 0, 50, 50, 0.9]]),
      50,
      50,
      1,
      1,
      50,
      50,
    );
    const empty = new Float32Array(100);
    assert.deepEqual(linesFromTextMap(empty, 10, 10, 1, 1, 10, 10), []);
  });
});

describe('mergeRowFragments', () => {
  it('joins pieces of one row, not rows or far pieces', () => {
    const a = box(0, 0, 100, 20),
      b = box(108, 2, 200, 20), // 8 px on: under half the height
      below = box(0, 30, 100, 50),
      far = box(260, 0, 360, 20);
    assert.deepEqual(mergeRowFragments([a, b, below, far]), [
      box(0, 0, 200, 20),
      below,
      far,
    ]);
  });

  it('joins pieces of one column', () => {
    assert.deepEqual(
      mergeRowFragments([box(0, 0, 20, 100), box(0, 105, 20, 200)]),
      [box(0, 0, 20, 200)],
    );
  });
});

describe('planPieces', () => {
  it('reads a short line whole, scaled to the input height', () => {
    assert.deepEqual(planPieces(box(10, 0, 330, 64), 3), [
      { line: 3, from: 10, len: 320, nw: 160, nh: REC_H },
    ]);
  });

  it('cuts a long line into overlapping pieces that cover it', () => {
    const l = box(0, 0, 3000, 30);
    const pieces = planPieces(l, 0);
    assert.equal(pieces.length, 3); // 100 characters' width, at most 40 a piece
    assert.equal(pieces[0]?.from, 0);
    const last = pieces.at(-1);
    assert.equal((last?.from ?? 0) + (last?.len ?? 0), l.x2);
    pieces.slice(1).forEach((p, i) => {
      const before = pieces[i];
      assert.ok(before && p.from < before.from + before.len);
    });
    for (const p of pieces) assert.ok(p.nw <= REC_W && p.nh <= REC_H);
  });
});

describe('planVerticalPieces', () => {
  it('reads a short column whole', () => {
    assert.deepEqual(planVerticalPieces(box(0, 5, 32, 205), 1), [
      { line: 1, from: 5, len: 200, nw: VREC_W, nh: 200 },
    ]);
  });

  it('cuts a tall column into segments, the last ending at its bottom', () => {
    const pieces = planVerticalPieces(box(0, 0, 32, 700), 0);
    assert.deepEqual(
      pieces.map(p => [p.from, p.len]),
      [
        [0, 320],
        [256, 320],
        [380, 320],
      ],
    );
    for (const p of pieces) assert.ok(p.nh <= Math.max(...VREC_HEIGHTS));
  });
});

describe('layoutLines', () => {
  it('reads columns side by side right to left', () => {
    const left = box(100, 50, 130, 300),
      right = box(140, 50, 170, 300),
      title = box(0, 0, 300, 30);
    assert.deepEqual(layoutLines([left, title, right]), [
      { ...title, vertical: false },
      { ...right, vertical: true },
      { ...left, vertical: true },
    ]);
  });

  it('gives a nearly square box the shape of its neighbour', () => {
    const column = box(100, 0, 130, 300),
      beside = box(140, 0, 170, 32);
    assert.deepEqual(
      layoutLines([column, beside]).map(l => l.vertical),
      [true, true],
    );
    assert.equal(layoutLines([beside])[0]?.vertical, false); // alone: a row
  });
});

describe('planBatches', () => {
  const row = (line: number, nw: number): Piece => ({
    line,
    from: 0,
    len: nw,
    nw,
    nh: REC_H,
  });
  const lines = (pieces: Piece[]): number[] => pieces.map(p => p.line);

  it('reads each piece at the narrowest input that holds it', () => {
    const widths = [500, 160, 1, 161, REC_W];
    const batches = planBatches(
      widths.map((w, i) => row(i, w)),
      REC_WIDTHS,
      8,
      false,
    );
    assert.deepEqual(
      batches.map(b => [b.length, lines(b.pieces)]),
      [
        [160, [1, 2]],
        [320, [3]],
        [640, [0]],
        [960, [4]],
      ],
    );
  });

  it('puts at most perRun pieces in a run, in order', () => {
    const batches = planBatches(
      [10, 20, 30, 40, 50].map((w, i) => row(i, w)),
      REC_WIDTHS,
      2,
      false,
    );
    assert.deepEqual(
      batches.map(b => lines(b.pieces)),
      [[0, 1], [2, 3], [4]],
    );
  });

  it('goes by height for columns', () => {
    const column = (line: number, nh: number): Piece => ({
      line,
      from: 0,
      len: nh,
      nw: VREC_W,
      nh,
    });
    assert.deepEqual(
      planBatches([column(0, 300), column(1, 32)], VREC_HEIGHTS, 8, true).map(
        b => [b.length, lines(b.pieces)],
      ),
      [
        [160, [1]],
        [320, [0]],
      ],
    );
  });

  it('reads short pieces at a longer input when that saves a costly run', () => {
    const plan = (widths: number[], runCost: number) =>
      planBatches(
        widths.map((w, i) => row(i, w)),
        REC_WIDTHS,
        8,
        false,
        runCost,
      ).map(b => [b.length, lines(b.pieces)]);
    // one more run costs 1000, padding the short piece 320 or 800
    assert.deepEqual(plan([100, 400], 1000), [[480, [0, 1]]]);
    assert.deepEqual(plan([100, 400], 300), [
      [160, [0]],
      [480, [1]],
    ]);
    // many short pieces are worth their own run, and 9 need two
    assert.deepEqual(plan([...Array<number>(9).fill(100), 960], 1000), [
      [160, [0, 1, 2, 3, 4, 5, 6, 7]],
      [160, [8]],
      [960, [9]],
    ]);
  });

  it('has nothing to run without pieces', () => {
    assert.deepEqual(planBatches([], REC_WIDTHS, 8, false), []);
  });
});

describe('lineChars', () => {
  const found = [
    { c: '本', from: 30.4, to: 50, conf: 0.8 },
    { c: '日', from: 10, to: 29.6, conf: 0.9 },
    { c: '曰', from: 11, to: 30, conf: 0.4 }, // 日 again, less sure
    { c: ' ', from: 60, to: 70, conf: 0.9 },
  ];

  it('keeps the surest of overlapping characters, in order, without spaces', () => {
    assert.deepEqual(lineChars(box(0, 5, 100, 25), [...found]), [
      { c: '日', x: 10, y: 5, w: 20, h: 20 },
      { c: '本', x: 30, y: 5, w: 20, h: 20 },
    ]);
  });

  it('lays a column out downwards', () => {
    const column = { ...box(5, 0, 25, 100), vertical: true };
    assert.deepEqual(lineChars(column, [...found]), [
      { c: '日', x: 5, y: 10, w: 20, h: 20 },
      { c: '本', x: 5, y: 30, w: 20, h: 20 },
    ]);
  });
});
