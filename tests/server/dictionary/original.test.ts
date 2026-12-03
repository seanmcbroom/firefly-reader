import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { makeRef, parseRef } from '../../../src/server/dictionary/original.ts';

describe('makeRef / parseRef', () => {
  it('round-trips', () => {
    assert.deepEqual(parseRef(makeRef(3, 41, 'Jitendex.zip')), {
      id: 'Jitendex.zip',
      bank: 3,
      row: 41,
    });
  });

  it('keeps colons in the zip name', () => {
    assert.deepEqual(parseRef(makeRef(1, 2, 'a:b.zip'))?.id, 'a:b.zip');
  });

  it('rejects anything else', () => {
    for (const bad of [undefined, 5, '', '1:2:', 'x:2:a.zip', '1:a.zip'])
      assert.equal(parseRef(bad), null, String(bad));
  });
});
