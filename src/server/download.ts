// Downloading a big file (MeikiOCR models, a dictionary zip) with progress. Only ever started by the user.
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Download `url` to `dest`, reporting whole percents (0 throughout when the size is unknown). It is written to `<dest>.part`
 * and renamed when complete, so a failed or interrupted download never leaves a broken `dest` (an older copy stays usable).
 */
export async function downloadFile(
  url: string,
  dest: string,
  onPct: (pct: number) => void,
): Promise<void> {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body)
    throw new Error(`download failed (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  const part = `${dest}.part`;
  let last = -1;
  try {
    await pipeline(
      Readable.fromWeb(res.body),
      async function* (chunks: AsyncIterable<Buffer>) {
        let got = 0;
        for await (const chunk of chunks) {
          got += chunk.length;
          const pct = total
            ? Math.min(100, Math.floor((got / total) * 100))
            : 0;
          if (pct !== last) {
            last = pct;
            onPct(pct);
          }
          yield chunk;
        }
      },
      fs.createWriteStream(part),
    );
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw e;
  }
  fs.renameSync(part, dest);
}
