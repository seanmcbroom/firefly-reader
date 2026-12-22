// Frequency and kanji dictionaries: built into the cache, ranks attached to entries, lookups sorted by them, kanji found.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  frequencyList,
  harmonicRank,
} from '../../../src/server/anki/templates.ts';
import { Dictionary } from '../../../src/server/dictionary/dictionary.ts';
import { popupEntries } from '../../../src/server/dictionary/display.ts';
import { DEFAULT_DICT_SETTINGS } from '../../../src/shared/api.ts';
import { ALPHA, FREQ, KANJI, writeDict } from '../../helpers/dicts.ts';
import { tempDir } from '../../helpers/temp.ts';

describe('frequency and kanji dictionaries', () => {
  let dir = '';
  let dict: Dictionary;
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'firefly-test-'));
    writeDict(dir, 'alpha.zip', ALPHA);
    writeDict(dir, 'freq.zip', FREQ);
    writeDict(dir, 'kanji.zip', KANJI);
    dict = new Dictionary(dir);
    const log = console.log;
    console.log = () => {};
    try {
      await dict.loadDir();
    } finally {
      console.log = log;
    }
  });
  after(() => {
    dict.arrange(dict.items().map(d => ({ id: d.id, enabled: false })));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('loads a dictionary with only frequency or only kanji rows', () => {
    assert.deepEqual(
      dict.items().map(d => [d.title, d.entries]),
      [
        ['Alpha', 6],
        ['Freq', 6],
        ['Kanji', 2],
      ],
    );
  });

  it('says which have words, and that lookups need one of those', async t => {
    assert.deepEqual(
      dict.items().map(d => d.words),
      [true, false, false],
    );
    assert.equal(dict.whyEmpty(), null);

    const only = new Dictionary(tempDir(t));
    t.after(() => only.arrange([{ id: 'kanji.zip', enabled: false }]));
    writeDict(only.dir, 'kanji.zip', KANJI);
    await only.add('kanji.zip');
    assert.equal(only.loaded, true);
    assert.match(only.whyEmpty() ?? '', /No word dictionary installed/);
  });

  it("attaches the ranks that fit the entry's reading", () => {
    const eat = dict.lookup('食べる').entries[0];
    assert.deepEqual(eat?.freq, [
      { dict: 'Freq', values: [{ value: 189, text: '189' }] },
    ]);
    const shita = dict.lookupExact('下', 'した').entries[0];
    assert.deepEqual(shita?.freq?.[0]?.values, [
      { value: 900, text: '900' },
      { value: 4000, text: '4000㋕' },
    ]);
    // A string value counts as its number, and keeps its text.
    assert.deepEqual(dict.lookup('猫').entries[0]?.freq?.[0]?.values, [
      { value: 7, text: '7k' },
    ]);
    // A row without a reading fits every reading; a word it doesn't list has none.
    assert.deepEqual(dict.frequencies('は', 'は')[0]?.values, [
      { value: 2, text: '2' },
    ]);
    assert.deepEqual(dict.frequencies('勉強', 'べんきょう'), []);
  });

  it('sorts the most frequent word first', () => {
    // Alpha's own score puts した (5) before しも (1); Freq ranks しも 50, した 900.
    assert.deepEqual(
      dict.lookup('下').entries.map(e => e.reading),
      ['しも', 'した'],
    );
  });

  it('keeps fewer inflections ahead of frequency', () => {
    const r = dict.lookup('勉強しました');
    assert.equal(r.entries[0]?.term, '勉強');
  });

  it('hides the tags when the setting is off, sorting stays', () => {
    const off = popupEntries(
      dict,
      { ...DEFAULT_DICT_SETTINGS, frequency: false },
      { q: '下' },
    );
    assert.deepEqual(
      off.entries.map(e => [e.reading, e.freq]),
      [
        ['しも', undefined],
        ['した', undefined],
      ],
    );
    assert.equal(off.kanjiLinks, true);
  });

  it('finds a kanji with its stats grouped and named', () => {
    const [k] = dict.kanji('食');
    assert.deepEqual(k, {
      char: '食',
      dict: 'Kanji',
      onyomi: ['ショク', 'ジキ'],
      kunyomi: ['く.う', 'た.べる'],
      tags: [
        {
          label: 'jouyou',
          cat: 'frequent',
          title: 'included in list of regular-use characters',
        },
      ],
      meanings: ['eat', 'food'],
      stats: {
        statistics: [
          { label: 'Stroke count', value: '9' },
          { label: 'Frequency', value: '328' },
          { label: 'odd', value: 'x' },
        ],
        classifications: [{ label: 'SKIP code', value: '2-2-7' }],
        codepoints: [{ label: 'Unicode hex code', value: '98df' }],
        indices: [{ label: 'Remembering The Kanji', value: '1472' }],
      },
    });
    assert.deepEqual(dict.kanji('x'), []);
  });

  it('falls back to the kanji when no word starts with it', () => {
    const r = dict.lookup('蛍が');
    assert.equal(r.length, 1);
    assert.deepEqual(r.entries, []);
    assert.equal(r.kanji?.[0]?.char, '蛍');
    assert.equal(dict.lookup('食べる').kanji, undefined);
  });
});

describe('Anki frequency fields', () => {
  it("gives the harmonic mean of each dictionary's best rank", () => {
    assert.equal(harmonicRank([]), '');
    assert.equal(
      harmonicRank([
        {
          dict: 'A',
          values: [
            { value: 189, text: '189' },
            { value: 13884, text: '13884㋕' },
          ],
        },
      ]),
      '189',
    );
    assert.equal(
      harmonicRank([
        { dict: 'A', values: [{ value: 100, text: '100' }] },
        { dict: 'B', values: [{ value: 300, text: '300' }] },
        { dict: 'C', values: [{ value: 9, text: '9' }], occurrence: true },
      ]),
      '150',
    );
  });

  it('lists every value', () => {
    assert.equal(
      frequencyList([
        {
          dict: 'Jiten',
          values: [
            { value: 189, text: '189' },
            { value: 13884, text: '13884㋕' },
          ],
        },
      ]),
      'Jiten: 189, Jiten: 13884㋕',
    );
  });
});
