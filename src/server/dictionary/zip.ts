// Minimal zip reader: stored + deflate entries, no zip64. Enough for Yomitan dictionaries.
// readZip works on a zip already in memory (the cache build); openZip reads only the parts it needs from the file (an Anki
// card reading one entry back).
import fs from 'node:fs';
import zlib from 'node:zlib';

interface ZipEntry {
  method: number;
  csize: number;
  localOff: number;
}

export interface ZipArchive {
  names: string[];
  read(name: string): Buffer | null;
}

/** A zip read from its file: `close` when done. */
export interface ZipFile extends ZipArchive {
  close(): void;
}

/** Bytes `len` long at `pos` of the zip. */
type ReadAt = (pos: number, len: number) => Buffer;

function centralDirectory(size: number, at: ReadAt): Map<string, ZipEntry> {
  const tailLen = Math.min(size, 65557);
  const tail = at(size - tailLen, tailLen);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip file');

  const count = tail.readUInt16LE(eocd + 10);
  const cd = at(tail.readUInt32LE(eocd + 16), tail.readUInt32LE(eocd + 12));
  const entries = new Map<string, ZipEntry>();
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (cd.readUInt32LE(p) !== 0x02014b50)
      throw new Error('bad zip central directory');
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    entries.set(cd.toString('utf8', p + 46, p + 46 + nameLen), {
      method: cd.readUInt16LE(p + 10),
      csize: cd.readUInt32LE(p + 20),
      localOff: cd.readUInt32LE(p + 42),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function archive(size: number, at: ReadAt): ZipArchive {
  const entries = centralDirectory(size, at);
  return {
    names: [...entries.keys()],
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      const local = at(e.localOff, 30);
      const data = at(
        e.localOff + 30 + local.readUInt16LE(26) + local.readUInt16LE(28),
        e.csize,
      );
      if (e.method === 0) return data;
      if (e.method === 8) return zlib.inflateRawSync(data);
      throw new Error(`unsupported zip compression method ${e.method}`);
    },
  };
}

export function readZip(buf: Buffer): ZipArchive {
  return archive(buf.length, (pos, len) => buf.subarray(pos, pos + len));
}

export function openZip(file: string): ZipFile {
  const fd = fs.openSync(file, 'r');
  try {
    const at: ReadAt = (pos, len) => {
      const buf = Buffer.alloc(len);
      const n = fs.readSync(fd, buf, 0, len, pos);
      return n === len ? buf : buf.subarray(0, n);
    };
    return {
      ...archive(fs.fstatSync(fd).size, at),
      close: () => fs.closeSync(fd),
    };
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
}
