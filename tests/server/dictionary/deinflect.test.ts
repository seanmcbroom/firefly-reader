import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  VS,
  deinflect,
  ruleMask,
} from '../../../src/server/dictionary/deinflect.ts';

/** The candidate for `base` that a dictionary entry of class `cls` would accept, if any. */
function find(text: string, base: string, cls: string) {
  const mask = ruleMask(cls);
  return deinflect(text).find(c => c.text === base && c.mask & mask);
}

function expectBase(
  text: string,
  base: string,
  cls: string,
  reasons?: string[],
): void {
  const c = find(text, base, cls);
  assert.ok(c, `${text} should deinflect to ${base} (${cls})`);
  if (reasons) assert.deepEqual(c.reasons, reasons);
}

describe('ruleMask', () => {
  it('maps entry classes to masks', () => {
    assert.equal(ruleMask(undefined), 0);
    assert.equal(ruleMask(''), 0);
    assert.equal(ruleMask('vs'), VS);
    assert.equal(ruleMask('vz'), VS);
    assert.equal(ruleMask('n'), 0);
  });
  it('combines several classes', () => {
    assert.equal(ruleMask('v1 vs'), ruleMask('v1') | ruleMask('vs'));
    assert.notEqual(ruleMask('v1') & ruleMask('v1 vs'), 0);
    assert.equal(ruleMask('v1') & ruleMask('v5'), 0);
  });
});

describe('deinflect', () => {
  it('handles ichidan verbs', () => {
    expectBase('食べた', '食べる', 'v1', ['past']);
    expectBase('食べない', '食べる', 'v1', ['negative']);
    expectBase('食べさせられなかった', '食べる', 'v1');
  });

  it('handles godan verbs', () => {
    expectBase('書いた', '書く', 'v5', ['past']);
    expectBase('読んで', '読む', 'v5', ['te-form']);
    expectBase('話しました', '話す', 'v5', ['past', 'polite']);
    expectBase('待たない', '待つ', 'v5', ['negative']);
  });

  it('handles 行く, suru and kuru', () => {
    expectBase('行った', '行く', 'v5', ['past']);
    expectBase('勉強した', '勉強する', 'vs', ['past']);
    expectBase('来ない', '来る', 'vk', ['negative']);
    expectBase('きた', 'くる', 'vk', ['past']);
  });

  it('handles i-adjectives', () => {
    expectBase('高かった', '高い', 'adj-i', ['past']);
    expectBase('高くない', '高い', 'adj-i', ['negative']);
    expectBase('高くなかった', '高い', 'adj-i');
  });

  it('handles て + auxiliary chains', () => {
    expectBase('食べている', '食べる', 'v1', ['progressive']);
    expectBase('書いてしまった', '書く', 'v5');
    expectBase('食べちゃう', '食べる', 'v1');
  });

  it('drops te-form from longer explanations', () => {
    const c = find('食べている', '食べる', 'v1');
    assert.ok(c && !c.reasons.includes('te-form'));
  });

  it('does not chain classes that do not line up', () => {
    // 食べた is past (TA), so it cannot be read as a godan negative etc.
    assert.equal(find('食べた', '食べる', 'v5'), undefined);
    // 食べまし can be the stem of a godan 食べます, but that 食べます is a verb, not polite ます: it must not go on to 食べる.
    assert.ok(find('食べまし', '食べます', 'v5'));
    assert.ok(deinflect('食べまし').every(c => c.text !== '食べる'));
  });

  it('applies bare-stem rules only to kanji text', () => {
    assert.ok(find('読み', '読む', 'v5'));
    assert.equal(find('よみ', 'よむ', 'v5'), undefined);
  });

  it('never returns the input or one-character results', () => {
    for (const c of deinflect('食べさせられなかった')) {
      assert.notEqual(c.text, '食べさせられなかった');
      assert.ok(c.text.length >= 2);
    }
    // いた would otherwise give く (godan past of a one-kana "verb").
    assert.ok(deinflect('いた').every(c => c.text.length >= 2));
  });

  it('returns nothing for kana text no rule matches', () => {
    assert.deepEqual(deinflect('ねこ'), []);
  });

  it('only suggests: a kanji word gets an ichidan stem guess for the dictionary to reject', () => {
    assert.deepEqual(deinflect('猫'), [
      { text: '猫る', mask: ruleMask('v1'), reasons: ['stem'] },
    ]);
  });
});
