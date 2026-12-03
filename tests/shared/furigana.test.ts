import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  distributeFurigana,
  furiganaHtml,
  furiganaPlain,
  hasKanji,
} from '../../src/shared/furigana.ts';

describe('distributeFurigana', () => {
  it('splits around trailing kana', () => {
    assert.deepEqual(distributeFurigana('信ずる', 'しんずる'), [
      { text: '信', reading: 'しん' },
      { text: 'ずる', reading: '' },
    ]);
  });

  it('splits around leading and inner kana', () => {
    assert.deepEqual(distributeFurigana('お勧め', 'おすすめ'), [
      { text: 'お', reading: '' },
      { text: '勧', reading: 'すす' },
      { text: 'め', reading: '' },
    ]);
  });

  it('puts one ruby over an all-kanji word', () => {
    assert.deepEqual(distributeFurigana('海賊', 'かいぞく'), [
      { text: '海賊', reading: 'かいぞく' },
    ]);
  });

  it('needs no reading for kana or an empty reading', () => {
    assert.deepEqual(distributeFurigana('ねこ', 'ねこ'), [
      { text: 'ねこ', reading: '' },
    ]);
    assert.deepEqual(distributeFurigana('猫', ''), [
      { text: '猫', reading: '' },
    ]);
  });

  it('matches katakana against a hiragana reading', () => {
    // Only a match lets 人 get its own reading (no match: one ruby over everything).
    assert.deepEqual(distributeFurigana('アメリカ人', 'あめりかじん'), [
      { text: 'アメリカ', reading: 'あめりか' },
      { text: '人', reading: 'じん' },
    ]);
  });

  it('falls back to one ruby when the reading does not fit', () => {
    assert.deepEqual(distributeFurigana('食べる', 'たべない'), [
      { text: '食べる', reading: 'たべない' },
    ]);
  });

  it('falls back to one ruby when the split is ambiguous', () => {
    // 日の日 / ひのひ: the kana の could match either の in a longer reading.
    assert.deepEqual(distributeFurigana('日の日', 'ひののひ'), [
      { text: '日の日', reading: 'ひののひ' },
    ]);
  });
});

describe('furiganaHtml', () => {
  it('writes ruby for the kanji runs only', () => {
    assert.equal(
      furiganaHtml('信ずる', 'しんずる'),
      '<ruby>信<rt>しん</rt></ruby>ずる',
    );
  });
});

describe('furiganaPlain', () => {
  it("writes Anki's bracket notation with a space before later runs", () => {
    assert.equal(furiganaPlain('信ずる', 'しんずる'), '信[しん]ずる');
    assert.equal(furiganaPlain('お勧め', 'おすすめ'), 'お 勧[すす]め');
    assert.equal(furiganaPlain('ねこ', 'ねこ'), 'ねこ');
  });
});

describe('hasKanji', () => {
  it('finds kanji, 々 and 〆 but not kana or latin', () => {
    assert.equal(hasKanji('食べる'), true);
    assert.equal(hasKanji('々'), true);
    assert.equal(hasKanji('〆'), true);
    assert.equal(hasKanji('𠮟る'), true); // outside the BMP
    assert.equal(hasKanji('たべる'), false);
    assert.equal(hasKanji('カタカナ abc'), false);
  });
});
