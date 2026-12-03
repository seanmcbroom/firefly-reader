import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeByHeadword } from '../../../src/server/dictionary/merge.ts';
import type { DictEntry } from '../../../src/shared/api.ts';

const entry = (
  term: string,
  reading: string,
  dict: string,
  glosses: string[],
  more: Partial<DictEntry> = {},
): DictEntry => ({ term, reading, dict, glosses, ...more });

describe('mergeByHeadword', () => {
  it('keeps a word found in one dictionary as a plain entry', () => {
    const out = mergeByHeadword([entry('猫', 'ねこ', 'A', ['cat'])]);
    assert.deepEqual(out, [entry('猫', 'ねこ', 'A', ['cat'])]);
  });

  it('merges one headword from several dictionaries into sections', () => {
    const [m, ...rest] = mergeByHeadword([
      entry('食べる', 'たべる', 'A', ['to eat']),
      entry('飲む', 'のむ', 'A', ['to drink']),
      entry('食べる', 'たべる', 'B', ['eat']),
    ]);
    assert.ok(m);
    assert.equal(m.dict, 'A · B');
    assert.deepEqual(m.glosses, ['to eat', 'eat']);
    assert.deepEqual(
      m.sections?.map(s => s.dict),
      ['A', 'B'],
    );
    // The merged group keeps the place of its first entry.
    assert.deepEqual(
      rest.map(e => e.term),
      ['飲む'],
    );
  });

  it('appends the same dictionary again without duplicate glosses', () => {
    const [m] = mergeByHeadword([
      entry('猫', 'ねこ', 'A', ['cat']),
      entry('猫', 'ねこ', 'A', ['cat', 'feline']),
    ]);
    assert.deepEqual(m?.glosses, ['cat', 'feline']);
    assert.equal(m?.sections, undefined);
  });

  it('keeps two JMdict entries with different seq apart', () => {
    const out = mergeByHeadword([
      entry('上', 'うえ', 'J', ['above'], { seq: 1 }),
      entry('上', 'うえ', 'J', ['top'], { seq: 2 }),
    ]);
    assert.equal(out.length, 2);
  });

  it('folds a reading-less entry into the only matching headword', () => {
    const out = mergeByHeadword([
      entry('猫', 'ねこ', 'A', ['cat']),
      entry('猫', '', 'K', ['ネコ']),
    ]);
    assert.equal(out.length, 1);
    assert.equal(out[0]?.dict, 'A · K');
  });

  it('leaves a reading-less entry alone when the reading is ambiguous', () => {
    const out = mergeByHeadword([
      entry('日本', 'にほん', 'A', ['Japan']),
      entry('日本', 'にっぽん', 'A', ['Japan (formal)']),
      entry('日本', '', 'K', ['ニホン']),
    ]);
    assert.equal(out.length, 3);
  });

  it('collects every src row in order', () => {
    const [m] = mergeByHeadword([
      entry('猫', 'ねこ', 'A', ['cat'], { src: ['1:0:a.zip'] }),
      entry('猫', 'ねこ', 'B', ['cat'], { src: ['2:5:b.zip'] }),
    ]);
    assert.deepEqual(m?.src, ['1:0:a.zip', '2:5:b.zip']);
  });
});
