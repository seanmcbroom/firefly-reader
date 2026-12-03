import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  bankNames,
  bankNumber,
  readZipJson,
  tagRows,
  zipStem,
} from '../../../src/server/dictionary/yomitan.ts';
import { openZip, readZip } from '../../../src/server/dictionary/zip.ts';
import { tempDir } from '../../helpers/temp.ts';
import { makeZip } from '../../helpers/zip.ts';

const FILES = {
  'index.json': { title: 'T' },
  'term_bank_2.json': [['a']],
  'term_bank_10.json': [],
  'term_meta_bank_1.json': [],
  'tag_bank_1.json': [['n', 'pos', 0, 'noun', 0]],
  'tag_bank_2.json': '{ broken',
  'ディレクトリ/画像.png': Buffer.from([1, 2, 3]),
};

describe('readZip / openZip', () => {
  for (const store of [false, true])
    it(`reads ${store ? 'stored' : 'deflated'} entries from memory and from a file`, t => {
      const buf = makeZip(FILES, store);
      const file = path.join(tempDir(t), 'd.zip');
      fs.writeFileSync(file, buf);
      const fromFile = openZip(file);
      t.after(() => fromFile.close());
      for (const zip of [readZip(buf), fromFile]) {
        assert.deepEqual(zip.names, Object.keys(FILES));
        assert.deepEqual(readZipJson(zip, 'index.json'), { title: 'T' });
        assert.deepEqual(
          [...(zip.read('ディレクトリ/画像.png') ?? [])],
          [1, 2, 3],
        );
        assert.equal(zip.read('missing'), null);
      }
    });

  it('rejects a file that is not a zip', t => {
    assert.throws(() => readZip(Buffer.from('hello')), /not a zip file/);
    const file = path.join(tempDir(t), 'x.zip');
    fs.writeFileSync(file, 'not a zip at all');
    assert.throws(() => openZip(file), /not a zip file/);
  });
});

describe('yomitan helpers', () => {
  const zip = readZip(makeZip(FILES));

  it('lists banks of each kind in zip order', () => {
    assert.deepEqual(bankNames(zip, 'term'), [
      'term_bank_2.json',
      'term_bank_10.json',
    ]);
    assert.deepEqual(bankNames(zip, 'term_meta'), ['term_meta_bank_1.json']);
    assert.equal(bankNumber('term_bank_10.json'), 10);
    assert.ok(Number.isNaN(bankNumber('index.json')));
  });

  it('reads tag rows, skipping a broken bank', () => {
    assert.deepEqual(tagRows(zip), [['n', 'pos', 0, 'noun', 0]]);
  });

  it('names a dictionary after its zip', () => {
    assert.equal(zipStem('C:\\dict\\Jitendex.ZIP'), 'Jitendex');
    assert.equal(zipStem('a.b.zip'), 'a.b');
  });
});
