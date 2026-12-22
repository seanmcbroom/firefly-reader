// Updating the installed app: the latest GitHub release is looked up and its installer downloaded and run, each only when the
// user clicks for it. The installer closes Firefly, replaces it and starts it again (installer/firefly.iss, /UPDATE=1).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  errorMessage,
  type UpdateProgress,
  type UpdateResponse,
} from '../shared/api.ts';
import { downloadFile } from './download.ts';

const REPO = 'seanmcbroom/firefly-reader';
const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const DOWNLOADS = `https://github.com/${REPO}/releases/download/`;
/** How long to wait for GitHub's answer. */
const CHECK_TIMEOUT_MS = 15_000;

/**
 * No first pages, only the progress window (and any error). `!startup`: Setup would otherwise repeat the last install's choice
 * to start with Windows, which Settings may have changed since.
 */
const SETUP_ARGS = [
  '/SILENT',
  '/NORESTART',
  '/MERGETASKS=!startup',
  '/UPDATE=1',
];

interface Release {
  version: string;
  url: string;
  /** The installer and its SHA-256 (hex), when the release has one that can be checked. */
  setup: { url: string; sha256: string } | null;
}

/** What GitHub's API says about a release. Throws when it isn't one of Firefly's. */
export function parseRelease(body: unknown): Release {
  const r = (body ?? {}) as Record<string, unknown>;
  const version = /^v(\d+(?:\.\d+)+(?:-[\w.]+)?)$/.exec(
    typeof r.tag_name === 'string' ? r.tag_name : '',
  )?.[1];
  if (!version) throw new Error('GitHub gave no release');
  const assets = (Array.isArray(r.assets) ? r.assets : []) as Record<
    string,
    unknown
  >[];
  const asset = assets.find(a => a.name === `Firefly-${version}-setup.exe`);
  const url = asset?.browser_download_url;
  const sha256 = /^sha256:([0-9a-f]{64})$/i.exec(
    typeof asset?.digest === 'string' ? asset.digest : '',
  )?.[1];
  return {
    version,
    url: `https://github.com/${REPO}/releases/tag/v${version}`,
    setup:
      typeof url === 'string' && url.startsWith(DOWNLOADS) && sha256
        ? { url, sha256: sha256.toLowerCase() }
        : null,
  };
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

/** Start the installer on its own: it goes on when it has closed Firefly. Not in the app folder, which it replaces. */
function runSetup(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const setup = spawn(file, SETUP_ARGS, {
      cwd: path.dirname(file),
      detached: true,
      stdio: 'ignore',
    });
    setup.once('error', reject);
    setup.once('spawn', () => {
      setup.unref();
      resolve();
    });
  });
}

/**
 * Whether the app in `root` was put there by the installer: the tray launcher started this server, and the uninstaller is beside
 * it. A portable copy has none, and a source checkout has no launcher.
 */
export const isInstalled = (root: string, managed: boolean): boolean =>
  managed && fs.existsSync(path.join(root, '..', 'unins000.exe'));

interface UpdaterOptions {
  /** The running version. */
  version: string;
  /** Whether the installer can update this copy (isInstalled). */
  installed: boolean;
  /** Where the installer is downloaded to; emptied at the start. */
  dir: string;
  /** Runs the downloaded installer (tests replace it). */
  run?: (file: string) => Promise<void>;
}

export class Updater {
  readonly #opts: UpdaterOptions;
  readonly #cleaned: Promise<void>;
  #busy = false;
  onProgress: ((p: UpdateProgress) => void) | null = null;

  constructor(opts: UpdaterOptions) {
    this.#opts = opts;
    // The installer that brought this version. It may still be closing: then it goes at the next start.
    this.#cleaned = fs.promises
      .rm(opts.dir, { recursive: true, force: true })
      .catch(() => undefined);
  }

  async #latest(): Promise<Release> {
    let res: Response;
    try {
      res = await fetch(LATEST_URL, {
        headers: { Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
    } catch (e) {
      throw new Error("can't reach GitHub", { cause: e });
    }
    if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`);
    return parseRelease(await res.json());
  }

  /**
   * The latest release. Another version than this one counts as an update without comparing numbers: GitHub knows which is
   * latest, and Firefly's own don't sort (0.5.9 came after 0.5.81).
   */
  async check(): Promise<UpdateResponse> {
    const { version, url, setup } = await this.#latest();
    return {
      latest: version,
      available: version !== this.#opts.version,
      canInstall: this.#opts.installed && setup !== null,
      url,
    };
  }

  /** Download the latest release's installer, check it and run it, reported through onProgress. False if one is on its way. */
  start(): boolean {
    if (!this.#opts.installed)
      throw new Error('Only the installed Firefly can update itself.');
    if (this.#busy) return false;
    this.#busy = true;
    this.onProgress?.({ stage: 'download', pct: 0 });
    void this.#install()
      .then(version => {
        console.log(`[update] installing ${version}`);
        this.onProgress?.({ stage: 'install' });
      })
      .catch((e: unknown) => {
        console.error('[update] failed:', errorMessage(e));
        this.onProgress?.({ stage: 'failed', error: errorMessage(e) });
      })
      .finally(() => {
        this.#busy = false;
      });
    return true;
  }

  async #install(): Promise<string> {
    const { dir, version: current, run = runSetup } = this.#opts;
    const { version, setup } = await this.#latest();
    if (version === current) throw new Error('this is the latest version');
    if (!setup) throw new Error('the release has no installer to check');
    await this.#cleaned;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `Firefly-${version}-setup.exe`);
    await downloadFile(setup.url, file, pct =>
      this.onProgress?.({ stage: 'download', pct }),
    );
    if ((await sha256Of(file)) !== setup.sha256) {
      fs.rmSync(file, { force: true });
      throw new Error("the downloaded installer doesn't match the release");
    }
    await run(file);
    return version;
  }
}
