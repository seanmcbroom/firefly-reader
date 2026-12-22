// Dictionary end to end: real zips, the cache built by build.ts in its worker thread, lookups over the result.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { CACHE_VERSION } from '../../../src/server/dictionary/build.ts';
import { Dictionary } from '../../../src/server/dictionary/dictionary.ts';
import type { DictPref } from '../../../src/shared/api.ts';
import { ALPHA, BETA, PITCH, writeDict } from '../../helpers/dicts.ts';
import { quiet, tempDir } from '../../helpers/temp.ts';

/** A dict/ folder with the three test dictionaries (written once: a new mtime would make the cache stale), loaded in order. */
async function loaded(
  dir: string,
  prefs: DictPref[] = [],
): Promise<Dictionary> {
  for (const [id, files] of [
    ['alpha.zip', ALPHA],
    ['beta.zip', BETA],
    ['pitch.zip', PITCH],
  ] as const)
    if (!fs.existsSync(path.join(dir, id))) writeDict(dir, id, files);
  const dict = new Dictionary(dir);
  const log = console.log;
  console.log = () => {};
  try {
    await dict.loadDir(prefs);
  } finally {
    console.log = log;
  }
  return dict;
}

/** Close every open cache file, so the folder can be deleted (Windows). */
function close(dict: Dictionary): void {
  dict.arrange(dict.items().map(d => ({ id: d.id, enabled: false })));
}

describe('Dictionary lookups', () => {
  let dir = '';
  let dict: Dictionary;
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'firefly-test-'));
    dict = await loaded(dir);
  });
  after(() => {
    close(dict);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('loads every zip in the folder', () => {
    assert.deepEqual(dict.titles, ['Alpha', 'Beta', 'Pitch']);
    assert.equal(dict.whyEmpty(), null);
    assert.deepEqual(
      dict.items().map(d => [d.id, d.title, d.entries, d.enabled]),
      [
        ['alpha.zip', 'Alpha', 6, true],
        ['beta.zip', 'Beta', 2, true],
        ['pitch.zip', 'Pitch', 1, true],
      ],
    );
  });

  it('deinflects, finds the longest word and adds what the entry needs', () => {
    const r = dict.lookup('  食べました。');
    assert.equal(r.matched, '食べました');
    assert.equal(r.length, 5);
    const [first] = r.entries;
    assert.ok(first);
    assert.equal(first.dict, 'Alpha');
    assert.deepEqual(first.glosses, ['to eat']);
    assert.deepEqual(first.reasons, ['past', 'polite']);
    assert.deepEqual(first.badges, [
      { label: '★', cat: 'popular', title: 'high priority' },
    ]);
    assert.deepEqual(first.pitch, [{ dict: 'Pitch', positions: [2] }]);
    assert.deepEqual(first.furigana, [
      { text: '食', reading: 'た' },
      { text: 'べる', reading: '' },
    ]);
    assert.deepEqual(first.src, ['1:0:alpha.zip']);
  });

  it("drops a reading-less copy of the same dictionary's entry", () => {
    const beta = dict.lookup('食べる').entries.filter(e => e.dict === 'Beta');
    assert.deepEqual(
      beta.map(e => e.reading),
      ['たべる'],
    );
  });

  it('shows the target of a redirect, not the form itself', () => {
    const [e] = dict.lookup('喰べる').entries;
    assert.equal(e?.term, '食べる');
    assert.deepEqual(e?.via, { form: '喰べる', tags: [] });
  });

  it('finds the noun of a する verb', () => {
    const e = dict.lookup('勉強しました').entries.find(x => x.term === '勉強');
    assert.ok(e);
    assert.ok(e.reasons?.includes('with する'), String(e.reasons));
  });

  it('resolves structured senses into tagged gloss lines', () => {
    const r = dict.lookup('猫が好き');
    assert.equal(r.matched, '猫');
    assert.deepEqual(r.entries[0]?.glosses, ['[noun] cat']);
    assert.equal(r.entries[0]?.senses?.[0]?.group?.[0]?.label, 'noun');
  });

  it('finds nothing for unknown text', () => {
    assert.deepEqual(dict.lookup('xyz'), {
      matched: '',
      length: 0,
      entries: [],
    });
  });

  it('looks up an exact word, narrowed to a reading', () => {
    const all = dict.lookupExact('たべる');
    assert.ok(all.entries.length >= 2);
    assert.ok(all.entries.every(e => e.reading === 'たべる'));
    // 下 has two readings: both without one, only the given one with it.
    assert.deepEqual(
      dict.lookupExact('下').entries.map(e => e.glosses[0]),
      ['below', 'lower part'],
    );
    assert.deepEqual(
      dict.lookupExact('下', 'した').entries.map(e => e.glosses[0]),
      ['below'],
    );
  });

  it('reads original rows back from the zip, ignoring unknown refs', () => {
    const rows = dict.originals(
      ['1:0:alpha.zip', '1:0:nope.zip', 'garbage', '1:1:alpha.zip'],
      '食べる',
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.dict, 'Alpha');
    assert.deepEqual(rows[0]?.row[5], ['to eat']);
  });

  it('serves only media with a safe name from a loaded dictionary', () => {
    assert.equal(dict.mediaFile('alpha.zip', '../index.json'), null);
    assert.equal(dict.mediaFile('nope.zip', 'a.png'), null);
    assert.equal(dict.mediaFile('alpha.zip', 'missing.png'), null);
  });
});

describe('Dictionary order, switches and cache', () => {
  it('lists dictionaries in the saved order, off ones unloaded', async t => {
    const dir = tempDir(t);
    const dict = await loaded(dir, [
      { id: 'beta.zip', enabled: true },
      { id: 'alpha.zip', enabled: false },
    ]);
    t.after(() => close(dict));
    assert.deepEqual(dict.titles, ['Beta', 'Pitch']);
    assert.equal(dict.lookup('食べる').entries[0]?.dict, 'Beta');
    // An off dictionary still lists its title from the cache it built earlier, or its file name.
    assert.equal(dict.items().find(d => d.id === 'alpha.zip')?.enabled, false);
  });

  it('turns dictionaries off and on and reports the new prefs', async t => {
    const dir = tempDir(t);
    const dict = await loaded(dir);
    t.after(() => close(dict));
    const saved: DictPref[][] = [];
    dict.onPrefs = p => saved.push(p);

    dict.arrange([{ id: 'alpha.zip', enabled: false }]);
    assert.deepEqual(dict.titles, ['Beta', 'Pitch']);
    assert.deepEqual(saved.at(-1), [
      { id: 'alpha.zip', enabled: false },
      { id: 'beta.zip', enabled: true },
      { id: 'pitch.zip', enabled: true },
    ]);

    await dict.add('alpha.zip');
    assert.deepEqual(dict.titles, ['Alpha', 'Beta', 'Pitch']);

    close(dict);
    assert.match(dict.whyEmpty() ?? '', /Every word dictionary is turned off/);
  });

  it('removes a dictionary with its zip and cache', async t => {
    const dir = tempDir(t);
    const dict = await loaded(dir);
    t.after(() => close(dict));
    dict.remove('beta.zip');
    assert.deepEqual(dict.titles, ['Alpha', 'Pitch']);
    assert.ok(!fs.existsSync(path.join(dir, 'beta.zip')));
    assert.ok(!fs.existsSync(path.join(dir, '.cache', 'beta')));
  });

  it('reuses a current cache and rebuilds a stale one', async t => {
    const dir = tempDir(t);
    const first = await loaded(dir);
    close(first);
    const cache = path.join(dir, '.cache', 'alpha');
    const metaFile = path.join(cache, 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as {
      stamp: string;
    };
    assert.ok(meta.stamp.startsWith(`${CACHE_VERSION}:`));

    // Same stamp: the (emptied) index is used as it is.
    fs.writeFileSync(path.join(cache, 'index.json'), '{}');
    const reused = await loaded(dir);
    assert.equal(
      reused.lookup('下').entries.filter(e => e.dict === 'Alpha').length,
      0,
    );
    close(reused);

    // An older CACHE_VERSION: rebuilt from the zip.
    meta.stamp = `${CACHE_VERSION - 1}:${meta.stamp.split(':').slice(1).join(':')}`;
    fs.writeFileSync(metaFile, JSON.stringify(meta));
    const rebuilt = await loaded(dir);
    t.after(() => close(rebuilt));
    assert.equal(rebuilt.lookup('下').entries[0]?.dict, 'Alpha');
  });

  it('counts as downloading while its address is looked up', async t => {
    const dict = new Dictionary(tempDir(t));
    const errors: (string | undefined)[] = [];
    dict.onChange = e => errors.push(e);
    const done = dict.download('a.zip', Promise.reject(new Error('no site')));
    assert.deepEqual(dict.list().building, [
      { id: 'a.zip', stage: 'download', pct: 0 },
    ]);
    await done;
    assert.equal(dict.isBuilding('a.zip'), false);
    assert.equal(errors.at(-1), 'Could not download a.zip: no site');
  });

  it('reports a zip that is not a dictionary and install deletes it', async t => {
    quiet(t, 'error');
    const dir = tempDir(t);
    writeDict(dir, 'empty.zip', { 'index.json': { title: 'Empty' } });
    const dict = new Dictionary(dir);
    const errors: (string | undefined)[] = [];
    dict.onChange = e => errors.push(e);
    await assert.rejects(dict.add('empty.zip'), /no dictionary entries found/);
    assert.match(errors.at(-1) ?? '', /no dictionary entries/);
    assert.deepEqual(dict.items(), []);
    assert.ok(!fs.existsSync(path.join(dir, '.cache', 'empty')));
    // Not kept behind the scenes either: it would be saved in config.json `dicts`.
    let saved: DictPref[] | null = null;
    dict.onPrefs = p => (saved = p);
    dict.arrange([]);
    assert.deepEqual(saved, []);

    await dict.install('empty.zip');
    assert.ok(!fs.existsSync(path.join(dir, 'empty.zip')));
    assert.match(dict.whyEmpty() ?? '', /No word dictionary installed/);
  });
});
