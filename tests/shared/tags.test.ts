import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TagKind } from '../../src/shared/api.ts';
import { parseTag, splitTags, tagText } from '../../src/shared/tags.ts';

describe('tagText / parseTag', () => {
  it('writes part-of-speech tags bare and others with a prefix', () => {
    assert.equal(tagText('pos', 'noun'), 'noun');
    assert.equal(tagText('misc', 'colloquial'), 'm:colloquial');
    assert.equal(tagText('kana', 'kana'), 'u:kana');
  });

  it('round-trips every kind', () => {
    const kinds: TagKind[] = ['pos', 'misc', 'field', 'dialect', 'kana'];
    for (const kind of kinds)
      assert.deepEqual(parseTag(tagText(kind, 'x')), { kind, label: 'x' });
  });

  it('reads an unknown or p: prefix as a plain part of speech', () => {
    assert.deepEqual(parseTag('z:thing'), { kind: 'pos', label: 'z:thing' });
    assert.deepEqual(parseTag('p:n'), { kind: 'pos', label: 'p:n' });
  });
});

describe('splitTags', () => {
  it('splits leading tags from the text', () => {
    assert.deepEqual(splitTags('[noun, u:kana, f:food] oden'), {
      tags: ['noun', 'u:kana', 'f:food'],
      text: 'oden',
    });
  });
  it('leaves glosses without tags alone', () => {
    assert.deepEqual(splitTags('oden'), { tags: [], text: 'oden' });
    assert.deepEqual(splitTags('[unclosed oden'), {
      tags: [],
      text: '[unclosed oden',
    });
  });
  it('handles empty brackets', () => {
    assert.deepEqual(splitTags('[] oden'), { tags: [], text: 'oden' });
  });
});
