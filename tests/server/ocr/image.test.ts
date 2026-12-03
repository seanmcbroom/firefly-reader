import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import {
  decodeImage,
  encodeGrayBmp,
  grayRaster,
  isRaster,
} from '../../../src/server/ocr/image.ts';

/** A minimal 8-bit PNG: each row encoded with the given filter (0 none, 1 sub, 2 up, 3 average, 4 Paeth). */
function png(
  width: number,
  height: number,
  colorType: 0 | 2 | 6,
  pixels: number[],
  filters: number[],
): Buffer {
  const ch = { 0: 1, 2: 3, 6: 4 }[colorType];
  const stride = width * ch;
  const raw: number[] = [];
  for (let y = 0; y < height; y++) {
    const f = filters[y % filters.length] ?? 0;
    raw.push(f);
    for (let i = 0; i < stride; i++) {
      const at = (yy: number, ii: number): number =>
        yy < 0 || ii < 0 ? 0 : (pixels[yy * stride + ii] ?? 0);
      const a = i >= ch ? at(y, i - ch) : 0;
      const b = at(y - 1, i);
      const c = i >= ch ? at(y - 1, i - ch) : 0;
      let pred = 0;
      if (f === 1) pred = a;
      else if (f === 2) pred = b;
      else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) {
        const pa = Math.abs(b - c),
          pb = Math.abs(a - c),
          pc = Math.abs(a + b - 2 * c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      raw.push((at(y, i) - pred) & 255);
    }
  }
  const chunk = (type: string, body: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), body])));
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.from(raw))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('grayRaster / isRaster', () => {
  it('wraps tightly packed gray bytes', () => {
    const r = grayRaster(2, 1, new Uint8Array([1, 2]));
    assert.equal(r.channels, 1);
    assert.ok(isRaster(r));
    assert.ok(!isRaster(Buffer.alloc(1)));
  });
  it('rejects the wrong number of bytes', () => {
    assert.throws(() => grayRaster(2, 2, new Uint8Array(3)), /expected 4/);
  });
});

describe('encodeGrayBmp', () => {
  it('writes a top-down 8-bit BMP with padded rows', () => {
    const bmp = encodeGrayBmp(
      grayRaster(3, 2, new Uint8Array([1, 2, 3, 4, 5, 6])),
    );
    const off = 14 + 40 + 1024;
    assert.equal(bmp.toString('latin1', 0, 2), 'BM');
    assert.equal(bmp.readUInt32LE(2), bmp.length);
    assert.equal(bmp.readInt32LE(18), 3);
    assert.equal(bmp.readInt32LE(22), -2);
    assert.equal(bmp.readUInt16LE(28), 8);
    assert.equal(bmp.length, off + 4 * 2);
    assert.deepEqual([...bmp.subarray(off, off + 8)], [1, 2, 3, 0, 4, 5, 6, 0]);
    assert.equal(bmp.readUInt32LE(54 + 4 * 200), 0x00c8c8c8);
  });
  it('rejects colour rasters', () => {
    assert.throws(
      () =>
        encodeGrayBmp({
          width: 1,
          height: 1,
          data: new Uint8Array(4),
          channels: 4,
        }),
      /gray/,
    );
  });
});

describe('decodeImage', () => {
  // 3x3 pixels with varied values so each filter's predictor matters.
  const W = 3,
    H = 3;
  const rgba = Array.from({ length: W * H * 4 }, (_, i) => (i * 37 + 11) & 255);

  for (const filter of [0, 1, 2, 3, 4])
    it(`decodes RGBA rows with filter ${filter}`, () => {
      const r = decodeImage(png(W, H, 6, rgba, [filter]));
      assert.equal(r.width, W);
      assert.equal(r.height, H);
      assert.equal(r.channels, 4);
      assert.deepEqual([...r.data], rgba);
    });

  it('expands RGB and gray to RGBA', () => {
    const rgb = [10, 20, 30, 40, 50, 60];
    assert.deepEqual(
      [...decodeImage(png(2, 1, 2, rgb, [1])).data],
      [10, 20, 30, 255, 40, 50, 60, 255],
    );
    assert.deepEqual(
      [...decodeImage(png(2, 1, 0, [7, 9], [0])).data],
      [7, 7, 7, 255, 9, 9, 9, 255],
    );
  });

  it('rejects anything but PNG', () => {
    assert.throws(
      () => decodeImage(Buffer.from('GIF89a......')),
      /expected PNG/,
    );
  });
});
