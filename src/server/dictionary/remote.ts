// Where dictionaries come from on the internet: the default free ones (src/shared/default-dicts.ts), and Yomitan's update
// check, where a dictionary's index.json names an `indexUrl` announcing its latest revision and download. Only used when the
// user asks.
import type { DefaultDictId } from '../../shared/default-dicts.ts';

const KANJIDIC_RELEASE =
  'https://github.com/yomidevs/jmdict-yomitan/releases/latest/download/KANJIDIC_english';

/**
 * Each default dictionary's own announcement of its latest revision (the same index.json as in its zip), and where its latest
 * zip is, should the announcement be unreachable.
 */
const DEFAULT_SOURCES: Record<
  DefaultDictId,
  { indexUrl: string; downloadUrl: string }
> = {
  'jitendex-yomitan.zip': {
    indexUrl: 'https://jitendex.org/static/yomitan.json',
    downloadUrl:
      'https://github.com/stephenmk/stephenmk.github.io/releases/latest/download/jitendex-yomitan.zip',
  },
  'KANJIDIC_english.zip': {
    indexUrl: `${KANJIDIC_RELEASE}.json`,
    downloadUrl: `${KANJIDIC_RELEASE}.zip`,
  },
  'jiten_freq_global.zip': {
    indexUrl: 'https://api.jiten.moe/api/frequency-list/index',
    downloadUrl: 'https://api.jiten.moe/api/frequency-list/download',
  },
};
/** How long to wait for an announcement. */
const INDEX_TIMEOUT_MS = 15000;

interface RemoteIndex {
  revision: string;
  downloadUrl?: string;
}

/** `v` when it is an https address: the only kind a dictionary may name for updates. */
export const httpsUrl = (v: unknown): string | undefined =>
  typeof v === 'string' && /^https:\/\//i.test(v.trim()) ? v.trim() : undefined;

/** Fetch a dictionary's announced latest revision and download address. */
export async function fetchIndex(url: string): Promise<RemoteIndex> {
  if (!httpsUrl(url)) throw new Error('the update address is not https');
  let res: Response;
  try {
    res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(INDEX_TIMEOUT_MS),
    });
  } catch {
    throw new Error("can't reach the dictionary's website");
  }
  if (!res.ok)
    throw new Error(`the dictionary's website answered HTTP ${res.status}`);
  const body = (await res.json()) as {
    revision?: unknown;
    downloadUrl?: unknown;
  };
  const downloadUrl = httpsUrl(body.downloadUrl);
  return {
    revision: typeof body.revision === 'string' ? body.revision : '',
    ...(downloadUrl ? { downloadUrl } : {}),
  };
}

/** Where to download the latest revision of a default dictionary from: the announced address, or the fixed one. */
export async function defaultDownloadUrl(id: DefaultDictId): Promise<string> {
  const { indexUrl, downloadUrl } = DEFAULT_SOURCES[id];
  try {
    return (await fetchIndex(indexUrl)).downloadUrl ?? downloadUrl;
  } catch {
    return downloadUrl;
  }
}

/** Is revision `a` newer than `b`? Compared part by part, numerically where both parts are numbers ("2026.10.03.0"). */
export function isNewer(a: string, b: string): boolean {
  const pa = a.split(/[.\-_ ]/),
    pb = b.split(/[.\-_ ]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '',
      y = pb[i] ?? '';
    if (x === y) continue;
    const nx = Number(x),
      ny = Number(y);
    if (x !== '' && y !== '' && Number.isFinite(nx) && Number.isFinite(ny))
      return nx > ny;
    return x > y;
  }
  return false;
}
