// Minimal PNG and BMP decoders (no dependencies; zlib is built in). Enough for what the app produces itself:
// the page sends canvas PNGs (8-bit RGB/RGBA); the Desktop helper hands over raw 8-bit grayscale pixels (grayRaster), and
// older helpers send 8-bit grayscale or 24-bit BMPs.
import zlib from 'node:zlib';

/** Pixels row by row from the top: RGBA (`channels` 4) or one gray byte per pixel (`channels` 1). */
export interface Raster {
  width: number;
  height: number;
  data: Uint8Array;
  channels: 1 | 4;
}

export const isRaster = (image: unknown): image is Raster =>
  typeof image === 'object' &&
  image !== null &&
  !Buffer.isBuffer(image) &&
  'channels' in image;

/** Tightly packed gray bytes (no row padding) as a raster. */
export function grayRaster(
  width: number,
  height: number,
  data: Uint8Array,
): Raster {
  if (data.length !== width * height)
    throw new Error(
      `expected ${width * height} gray bytes, got ${data.length}`,
    );
  return { width, height, data, channels: 1 };
}

/** An 8-bit palette BMP of a raster (gray kept as is, RGBA turned gray), for the Windows OCR worker. */
export function encodeGrayBmp(img: Raster): Buffer {
  const { width: w, height: h, data } = img;
  const stride = (w + 3) & ~3,
    off = 14 + 40 + 1024;
  const buf = Buffer.alloc(off + stride * h);
  buf.write('BM', 0);
  buf.writeUInt32LE(buf.length, 2);
  buf.writeUInt32LE(off, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(w, 18);
  buf.writeInt32LE(-h, 22); // top-down rows
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(8, 28);
  buf.writeUInt32LE(stride * h, 34);
  buf.writeUInt32LE(256, 46);
  for (let i = 0; i < 256; i++)
    buf.writeUInt32LE((i << 16) | (i << 8) | i, 54 + i * 4);
  for (let y = 0; y < h; y++) {
    const row = off + y * stride;
    if (img.channels === 1) buf.set(data.subarray(y * w, y * w + w), row);
    else
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        buf[row + x] =
          ((data[o] ?? 0) * 3 + (data[o + 1] ?? 0) * 6 + (data[o + 2] ?? 0)) /
          10; // R, G, B as the helper weighs them
      }
  }
  return buf;
}

export function decodeImage(buf: Buffer): Raster {
  if (buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47)
    return decodePng(buf);
  if (buf[0] === 0x42 && buf[1] === 0x4d) return decodeBmp(buf);
  throw new Error('Unsupported image format (expected PNG or BMP)');
}

function decodeBmp(buf: Buffer): Raster {
  const offset = buf.readUInt32LE(10);
  const dib = buf.readUInt32LE(14);
  const width = buf.readInt32LE(18);
  const rawHeight = buf.readInt32LE(22);
  const height = Math.abs(rawHeight);
  const topDown = rawHeight < 0;
  const bpp = buf.readUInt16LE(28);
  if (buf.readUInt32LE(30) !== 0)
    throw new Error('Compressed BMP is not supported');
  if (bpp !== 8 && bpp !== 24 && bpp !== 32)
    throw new Error(`Unsupported BMP depth (${bpp} bit)`);
  const palette: number[] = [];
  if (bpp === 8) {
    const colors = buf.readUInt32LE(46) || 256;
    for (let i = 0; i < colors; i++)
      palette.push(buf.readUInt32LE(14 + dib + i * 4)); // 0x00RRGGBB (little endian BGRA)
  }
  const stride = ((width * bpp + 31) >> 5) << 2;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = offset + (topDown ? y : height - 1 - y) * stride;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (bpp === 8) {
        const c = palette[buf[row + x] ?? 0] ?? 0;
        data[o] = (c >> 16) & 255;
        data[o + 1] = (c >> 8) & 255;
        data[o + 2] = c & 255;
      } else {
        const i = row + x * (bpp / 8);
        data[o] = buf[i + 2] ?? 0;
        data[o + 1] = buf[i + 1] ?? 0;
        data[o + 2] = buf[i] ?? 0;
      }
      data[o + 3] = 255;
    }
  }
  return { width, height, data, channels: 4 };
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function decodePng(buf: Buffer): Raster {
  let width = 0,
    height = 0,
    bitDepth = 0,
    colorType = 0,
    interlace = 0;
  let palette: Buffer | null = null;
  const idat: Buffer[] = [];
  for (let p = 8; p + 8 <= buf.length;) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const body = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8] ?? 0;
      colorType = body[9] ?? 0;
      interlace = body[12] ?? 0;
    } else if (type === 'PLTE') palette = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const channels = CHANNELS[colorType];
  if (!channels || bitDepth !== 8 || interlace !== 0)
    throw new Error('Unsupported PNG (need 8-bit, not interlaced)');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const line = new Uint8Array(
      raw.buffer,
      raw.byteOffset + y * (stride + 1) + 1,
      stride,
    ).slice();
    const filter = raw[y * (stride + 1)] ?? 0;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? (line[i - channels] ?? 0) : 0;
      const b = prev[i] ?? 0;
      const c = i >= channels ? (prev[i - channels] ?? 0) : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const pa = Math.abs(b - c),
          pb = Math.abs(a - c),
          pc = Math.abs(a + b - 2 * c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = ((line[i] ?? 0) + add) & 255;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const s = x * channels;
      if (colorType === 0 || colorType === 4) {
        const g = line[s] ?? 0;
        out[o] = g;
        out[o + 1] = g;
        out[o + 2] = g;
        out[o + 3] = colorType === 4 ? (line[s + 1] ?? 255) : 255;
      } else if (colorType === 3) {
        const k = (line[s] ?? 0) * 3;
        out[o] = palette?.[k] ?? 0;
        out[o + 1] = palette?.[k + 1] ?? 0;
        out[o + 2] = palette?.[k + 2] ?? 0;
        out[o + 3] = 255;
      } else {
        out[o] = line[s] ?? 0;
        out[o + 1] = line[s + 1] ?? 0;
        out[o + 2] = line[s + 2] ?? 0;
        out[o + 3] = colorType === 6 ? (line[s + 3] ?? 255) : 255;
      }
    }
    prev = line;
  }
  return { width, height, data: out, channels: 4 };
}
