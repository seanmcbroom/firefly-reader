import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DictInfo } from '../../src/shared/api.ts';
import {
  DEFAULT_DICTS,
  defaultDict,
  missingDefaults,
} from '../../src/shared/default-dicts.ts';

const [JITENDEX, KANJIDIC, JITEN] = DEFAULT_DICTS.map(d => d.id);
const installed = (id: string, title: string): DictInfo => ({
  id,
  title,
  entries: 1,
  updatable: true,
  enabled: true,
  words: true,
});
const missing = (items: DictInfo[], building: string[] = []): string[] =>
  missingDefaults({
    items,
    building: building.map(id => ({ id, pct: 0, stage: 'download' })),
  }).map(d => d.id);

describe('missingDefaults', () => {
  it('offers all of them on a first run', () => {
    assert.deepEqual(missing([]), [JITENDEX, KANJIDIC, JITEN]);
  });

  it('leaves out the installed ones and those on their way', () => {
    const jitendex = installed('jitendex-yomitan.zip', 'Jitendex.org [2026]');
    assert.deepEqual(missing([jitendex]), [KANJIDIC, JITEN]);
    assert.deepEqual(missing([jitendex], ['KANJIDIC_english.zip']), [JITEN]);
  });

  it('knows one added under another file name by its title', () => {
    assert.deepEqual(missing([installed('k.zip', 'KANJIDIC [2026-354]')]), [
      JITENDEX,
      JITEN,
    ]);
  });

  it('does not take Jitendex for Jiten', () => {
    assert.deepEqual(missing([installed('j.zip', 'Jitendex.org [2026]')]), [
      KANJIDIC,
      JITEN,
    ]);
    assert.deepEqual(missing([installed('f.zip', 'Jiten')]), [
      JITENDEX,
      KANJIDIC,
    ]);
  });
});

describe('defaultDict', () => {
  it('finds a default dictionary by its zip name only', () => {
    assert.equal(defaultDict('KANJIDIC_english.zip')?.name, 'KANJIDIC');
    assert.equal(defaultDict('alpha.zip'), undefined);
  });
});
