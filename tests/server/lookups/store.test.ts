import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { readJsonFile } from '../../../src/server/files.ts';
import { LookupStore } from '../../../src/server/lookups/store.ts';
import type { LookupItem } from '../../../src/shared/api.ts';
import { tempDir } from '../../helpers/temp.ts';

const word = (term: string, gloss = 'g') => ({ term, reading: 'r', gloss });

function setup(t: TestContext): { file: string; store: LookupStore } {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const file = path.join(tempDir(t), 'data', 'lookups.json');
  return { file, store: new LookupStore(file) };
}

describe('LookupStore', () => {
  it('counts lookups and calls onRecord', t => {
    const { store } = setup(t);
    const seen: LookupItem[] = [];
    store.onRecord = item => seen.push({ ...item });
    store.record(word('猫'));
    t.mock.timers.tick(5000);
    const item = store.record(word('猫', 'cat'));
    assert.equal(item?.count, 2);
    assert.equal(item?.gloss, 'cat');
    assert.equal(item?.first, 1_000_000);
    assert.equal(item?.last, 1_005_000);
    assert.deepEqual(
      seen.map(s => s.count),
      [1, 2],
    );
  });

  it('ignores the same word again inside the jitter window', t => {
    const { store } = setup(t);
    assert.ok(store.record(word('猫')));
    t.mock.timers.tick(1000);
    assert.equal(store.record(word('猫')), null);
    // Another word in between makes it a new lookup.
    assert.ok(store.record(word('犬')));
    assert.ok(store.record(word('猫')));
    assert.equal(store.record({ term: '', reading: '', gloss: '' }), null);
  });

  it('saves shortly after a change and loads it back', t => {
    const { file, store } = setup(t);
    store.record(word('猫'));
    assert.ok(!fs.existsSync(file));
    t.mock.timers.tick(300);
    assert.equal(readJsonFile<LookupItem[]>(file)?.length, 1);
    assert.deepEqual(new LookupStore(file).list(), store.list());
  });

  it('writes pending changes on flush, removes and clears', t => {
    const { file, store } = setup(t);
    store.record(word('猫'));
    store.record(word('犬'));
    store.remove('猫|r');
    store.flush();
    assert.deepEqual(
      readJsonFile<LookupItem[]>(file)?.map(i => i.key),
      ['犬|r'],
    );
    store.clear();
    store.flush();
    assert.deepEqual(readJsonFile(file), []);
  });

  it('starts empty from an unreadable file', t => {
    const { file } = setup(t);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'not json');
    assert.deepEqual(new LookupStore(file).list(), []);
  });
});
