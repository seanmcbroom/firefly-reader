// Files the overlay helper leaves in %TEMP% for the server: a read's frame (.gray) and a card's clip (.pcm), named
// yomiberry-<pid>-<seq>.<ext>. Passing pixels and samples through a file keeps megabytes out of the JSON lines.
import fs from 'node:fs';
import path from 'node:path';
import { CLIP_RATE, wavFile } from '../../shared/wav.ts';
import { grayRaster, type Raster } from '../ocr/image.ts';

/** Read and delete a helper file. Only absolute paths to files named like the helper's are accepted. */
async function take(file: string, ext: 'gray' | 'pcm'): Promise<Buffer> {
  const name = new RegExp(`^yomiberry-\\d+-\\d+\\.${ext}$`);
  if (!path.isAbsolute(file) || !name.test(path.basename(file)))
    throw new Error(`unexpected ${ext} file`);
  try {
    return await fs.promises.readFile(file);
  } finally {
    await fs.promises.rm(file, { force: true });
  }
}

/** A frame: w*h gray bytes, row by row from the top. */
export async function readFrame(
  file: string,
  w: number,
  h: number,
): Promise<Raster> {
  return grayRaster(w, h, await take(file, 'gray'));
}

/** A clip (16-bit little-endian mono samples at CLIP_RATE), as the base64 WAV a card takes. */
export async function readClip(file: string): Promise<string> {
  const raw = await take(file, 'pcm');
  const pcm = new Int16Array(raw.length >> 1);
  for (let i = 0; i < pcm.length; i++) pcm[i] = raw.readInt16LE(i * 2);
  return Buffer.from(wavFile(pcm, CLIP_RATE)).toString('base64');
}
