import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HttpError } from '../../../src/server/http/server.ts';
import {
  bool,
  idParam,
  intInRange,
  oneOf,
  str,
  strList,
} from '../../../src/server/http/validate.ts';

const rejects400 = (fn: () => unknown, message: RegExp): void =>
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof HttpError);
    assert.equal(e.status, 400);
    assert.match(e.message, message);
    return true;
  });

describe('oneOf', () => {
  it('returns an allowed value', () => {
    assert.equal(oneOf('mode', ['a', 'b'], 'b'), 'b');
  });
  it('rejects anything else, naming the choices', () => {
    rejects400(
      () => oneOf('mode', ['a', 'b'], 'c'),
      /mode must be one of a, b/,
    );
    rejects400(() => oneOf('mode', ['a', 'b'], undefined), /mode/);
  });
});

describe('intInRange', () => {
  it('accepts whole numbers inside the bounds, inclusive', () => {
    assert.equal(intInRange('n', 1, 1, 5), 1);
    assert.equal(intInRange('n', 5, 1, 5), 5);
  });
  it('rejects out of range, fractions, NaN and non-numbers', () => {
    for (const v of [0, 6, 2.5, NaN, '3', null])
      rejects400(() => intInRange('n', v, 1, 5), /n must be a whole number/);
  });
});

describe('bool', () => {
  it('accepts booleans only', () => {
    assert.equal(bool('b', false), false);
    rejects400(() => bool('b', 'true'), /b must be true or false/);
    rejects400(() => bool('b', 1), /b/);
  });
});

describe('str', () => {
  it('accepts any string, including empty, by default', () => {
    assert.equal(str('s', ''), '');
    rejects400(() => str('s', 3), /s must be text/);
  });
  it('requires visible text with nonEmpty', () => {
    assert.equal(str('s', ' a ', true), ' a ');
    rejects400(() => str('s', '   ', true), /s is required/);
    rejects400(() => str('s', undefined, true), /s is required/);
  });
});

describe('strList', () => {
  it('accepts lists of strings', () => {
    assert.deepEqual(strList('l', []), []);
    assert.deepEqual(strList('l', ['a', 'b']), ['a', 'b']);
  });
  it('rejects non-lists and mixed lists', () => {
    rejects400(() => strList('l', 'a'), /l must be a list of text/);
    rejects400(() => strList('l', ['a', 1]), /l must be a list of text/);
  });
});

describe('idParam', () => {
  const url = (q: string): URL => new URL(`http://x/api?${q}`);
  it('returns the value', () => {
    assert.equal(idParam(url('id=Jitendex.zip')), 'Jitendex.zip');
  });
  it('keeps only the last path part', () => {
    assert.equal(idParam(url('id=../../etc/passwd')), 'passwd');
    assert.equal(
      idParam(url('id=' + encodeURIComponent('..\\..\\x.zip'))),
      'x.zip',
    );
  });
  it('is empty when missing and honours a custom name', () => {
    assert.equal(idParam(url('')), '');
    assert.equal(idParam(url('dict=a.zip'), 'dict'), 'a.zip');
  });
});
