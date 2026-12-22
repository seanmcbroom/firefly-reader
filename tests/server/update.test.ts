import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { Updater, isInstalled, parseRelease } from '../../src/server/update.ts';
import type { UpdateProgress } from '../../src/shared/api.ts';
import { quiet, tempDir } from '../helpers/temp.ts';

const SETUP = Buffer.from('the installer');
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const DOWNLOAD =
  'https://github.com/seanmcbroom/firefly-reader/releases/download/v0.5.9/Firefly-0.5.9-setup.exe';

const release = (asset: object = {}, tag: unknown = 'v0.5.9'): object => ({
  tag_name: tag,
  assets: [
    { name: 'Firefly-0.5.9-portable.zip' },
    {
      name: 'Firefly-0.5.9-setup.exe',
      browser_download_url: DOWNLOAD,
      digest: `sha256:${sha(SETUP)}`,
      ...asset,
    },
  ],
});

/** Answers GitHub's API with `body` and the download with `file`. */
const fakeGitHub = (t: TestContext, body: object, file = SETUP): string[] => {
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', (url: string) => {
    urls.push(url);
    return Promise.resolve(
      url === DOWNLOAD
        ? new Response(new Uint8Array(file))
        : Response.json(body),
    );
  });
  return urls;
};

/** Starts an update; resolves with its last progress and the installers run. */
const install = async (
  t: TestContext,
  version = '0.5.81',
): Promise<{ last: UpdateProgress; ran: string[]; dir: string }> => {
  const dir = path.join(tempDir(t), 'update');
  const ran: string[] = [];
  const updater = new Updater({
    version,
    installed: true,
    dir,
    run: file => {
      ran.push(fs.readFileSync(file, 'utf8'));
      return Promise.resolve();
    },
  });
  const last = await new Promise<UpdateProgress>(done => {
    updater.onProgress = p => {
      if (p.stage !== 'download') done(p);
    };
    assert.equal(updater.start(), true);
    assert.equal(updater.start(), false); // one at a time
  });
  return { last, ran, dir };
};

describe('parseRelease', () => {
  it('finds the version and the installer', () => {
    assert.deepEqual(parseRelease(release()), {
      version: '0.5.9',
      url: 'https://github.com/seanmcbroom/firefly-reader/releases/tag/v0.5.9',
      setup: { url: DOWNLOAD, sha256: sha(SETUP) },
    });
  });

  it('has no installer without a checksum or from elsewhere', () => {
    for (const asset of [
      { digest: null },
      { digest: 'md5:00' },
      { browser_download_url: 'https://example.com/Firefly-0.5.9-setup.exe' },
      { name: 'Firefly-0.5.8-setup.exe' },
    ])
      assert.equal(parseRelease(release(asset)).setup, null);
  });

  it('refuses what is not a release', () => {
    for (const body of [null, {}, release({}, 'nightly'), release({}, 'v1/..')])
      assert.throws(() => parseRelease(body), /no release/);
  });
});

describe('Updater', () => {
  it('offers any other version, though 0.5.9 sorts before 0.5.81', async t => {
    fakeGitHub(t, release());
    const check = (version: string, installed: boolean) =>
      new Updater({ version, installed, dir: tempDir(t) }).check();
    const old = await check('0.5.81', true);
    assert.deepEqual(
      [old.latest, old.available, old.canInstall],
      ['0.5.9', true, true],
    );
    assert.equal((await check('0.5.9', true)).available, false);
    assert.equal((await check('0.5.81', false)).canInstall, false);
  });

  it('downloads, checks and runs the installer', async t => {
    t.mock.method(console, 'log', () => {});
    fakeGitHub(t, release());
    const { last, ran } = await install(t);
    assert.deepEqual(last, { stage: 'install' });
    assert.deepEqual(ran, ['the installer']);
  });

  it('never runs an installer that does not match its checksum', async t => {
    quiet(t, 'error');
    fakeGitHub(t, release(), Buffer.from('something else'));
    const { last, ran, dir } = await install(t);
    assert.equal(last.stage, 'failed');
    assert.match(last.stage === 'failed' ? last.error : '', /doesn't match/);
    assert.deepEqual(ran, []);
    assert.deepEqual(fs.readdirSync(dir), []);
  });

  it('does not install the version that is running', async t => {
    quiet(t, 'error');
    const urls = fakeGitHub(t, release());
    const { last } = await install(t, '0.5.9');
    assert.equal(last.stage, 'failed');
    assert.equal(urls.length, 1);
  });

  it('is only for the installed app', t => {
    const root = path.join(tempDir(t), 'app');
    assert.equal(isInstalled(root, true), false);
    fs.writeFileSync(path.join(root, '..', 'unins000.exe'), '');
    assert.equal(isInstalled(root, true), true);
    assert.equal(isInstalled(root, false), false);
    const portable = new Updater({ version: '1', installed: false, dir: root });
    assert.throws(() => portable.start(), /Only the installed/);
  });
});
