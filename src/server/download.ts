// Downloading a big file (MeikiOCR models, a dictionary zip) with progress. Only ever started by the user.
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** A download that receives nothing for this long is given up (a stalled connection would otherwise wait forever). */
const IDLE_MS = 30_000;

/**
 * Download `url` to `dest`, reporting whole percents (0 throughout when the size is unknown). It is written to `<dest>.part`
 * and renamed when complete, so a failed or interrupted download never leaves a broken `dest` (an older copy stays usable).
 */
export async function downloadFile(
  url: string,
  dest: string,
  onPct: (pct: number) => void,
): Promise<void> {
  const stall = new AbortController();
  let idle = setTimeout(() => stall.abort(), IDLE_MS);
  const part = `${dest}.part`;
  try {
    const res = await fetch(url, { redirect: 'follow', signal: stall.signal });
    if (!res.ok || !res.body)
      throw new Error(`download failed (HTTP ${res.status})`);
    const total = Number(res.headers.get('content-length')) || 0;
    let got = 0;
    let last = -1;
    await pipeline(
      Readable.fromWeb(res.body),
      async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          clearTimeout(idle);
          idle = setTimeout(() => stall.abort(), IDLE_MS);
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
      { signal: stall.signal },
    );
  } catch (e) {
    fs.rmSync(part, { force: true });
    if (stall.signal.aborted)
      throw new Error(
        `download stalled (nothing received for ${IDLE_MS / 1000} s)`,
        { cause: e },
      );
    throw e;
  } finally {
    clearTimeout(idle);
  }
  fs.renameSync(part, dest);
}
