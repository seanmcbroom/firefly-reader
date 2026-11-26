// Where dictionaries come from on the internet: Jitendex (the default free dictionary), and Yomitan's update check, where a
// dictionary's index.json names an `indexUrl` announcing its latest revision and download. Only used when the user asks.

/** Jitendex's own announcement of its latest revision (the same index.json as in its zip). */
const JITENDEX_INDEX_URL = 'https://jitendex.org/static/yomitan.json';
/** Where the latest Jitendex zip is, should the announcement be unreachable. */
const JITENDEX_DOWNLOAD_URL =
  'https://github.com/stephenmk/stephenmk.github.io/releases/latest/download/jitendex-yomitan.zip';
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

/** Where to download the latest Jitendex from: the announced address, or the fixed one. */
export async function jitendexDownloadUrl(): Promise<string> {
  try {
    return (
      (await fetchIndex(JITENDEX_INDEX_URL)).downloadUrl ??
      JITENDEX_DOWNLOAD_URL
    );
  } catch {
    return JITENDEX_DOWNLOAD_URL;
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
