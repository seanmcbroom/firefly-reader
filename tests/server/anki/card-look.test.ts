import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { popupGlossary } from '../../../src/server/anki/templates.ts';
import {
  DEFAULT_DICT_SETTINGS,
  type DictEntry,
  type DictSettings,
} from '../../../src/shared/api.ts';

/** A Jitendex-like entry: two senses (the first with an example and a note), a forms list. */
const GUN: DictEntry = {
  term: '銃',
  reading: 'じゅう',
  glosses: ['[noun] gun', 'firearm'],
  dict: 'Jitendex',
  senses: [
    {
      group: [{ kind: 'pos', label: 'noun' }],
      glosses: ['gun', 'pistol'],
      notes: ['a note'],
      examples: [
        { ja: [{ t: '銃', k: true }, { t: 'だ' }], en: 'It is a gun.' },
      ],
      refs: [{ kind: 'see', term: '拳銃', reading: 'けんじゅう' }],
    },
    { glosses: ['firearm'] },
  ],
  forms: { list: ['銃', 'じゅう'] },
};

/** The card's HTML without its stylesheet (which names every class). */
const body = (html: string): string => html.split('<style>')[0] ?? '';

const show = (s: Partial<DictSettings> = {}): DictSettings => ({
  ...DEFAULT_DICT_SETTINGS,
  ...s,
});

describe('popupGlossary (a card drawn like the popup)', () => {
  it('draws the senses, boxes, examples and forms, with its stylesheet', () => {
    const html = popupGlossary(GUN, show(), 'all');
    assert.match(
      html,
      /^<div class="firefly-entry"><div class="dict">Jitendex<\/div><ol class="senses">/,
    );
    assert.match(html, /gun; pistol/);
    assert.match(html, /x-note/);
    assert.match(html, /It is a gun\./);
    assert.match(html, /class="forms"/);
    assert.match(html, /<style>\.firefly-entry \{/);
    // A cross-reference is the word, not a button that only works in Firefly.
    assert.doesNotMatch(html, /<button/);
    assert.match(html, /<span class="ref"><ruby>拳銃/);
  });

  it('leaves out example sentences and forms when the popup does', () => {
    const html = popupGlossary(
      GUN,
      show({ examples: false, forms: false }),
      'all',
    );
    assert.doesNotMatch(html, /It is a gun\./);
    assert.doesNotMatch(body(html), /class="forms"/);
    assert.match(html, /gun; pistol/);
  });

  it('labels each dictionary of a merged entry, except brief; first keeps one', () => {
    const merged: DictEntry = {
      ...GUN,
      dict: 'A, B',
      sections: [
        { dict: 'A', glosses: ['one'] },
        { dict: 'B', glosses: ['two'] },
      ],
    };
    const all = popupGlossary(merged, show(), 'all');
    assert.match(all, /<div class="dict">A<\/div>.*<div class="dict">B<\/div>/);
    assert.doesNotMatch(popupGlossary(merged, show(), 'brief'), /class="dict"/);
    const first = popupGlossary(merged, show(), 'first');
    assert.match(first, /one/);
    assert.doesNotMatch(first, /two/);
  });

  it('is empty when there is nothing to show', () => {
    const empty: DictEntry = {
      term: 'a',
      reading: 'a',
      glosses: [],
      dict: 'D',
    };
    assert.equal(popupGlossary(empty, show(), 'all'), '');
  });

  it('escapes the dictionary text', () => {
    const html = popupGlossary(
      { term: 'a', reading: 'a', glosses: ['<b>x</b>'], dict: 'D&D' },
      show(),
      'all',
    );
    assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
    assert.match(html, /D&amp;D/);
  });
});
