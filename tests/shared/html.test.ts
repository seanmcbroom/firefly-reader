import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { escapeHtml, rubyHtml } from '../../src/shared/html.ts';

describe('escapeHtml', () => {
  it('escapes the five HTML-significant characters', () => {
    assert.equal(
      escapeHtml(`<a href="x" title='y'>&</a>`),
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
    );
  });
  it('stringifies non-strings', () => {
    assert.equal(escapeHtml(3), '3');
    assert.equal(escapeHtml(null), 'null');
  });
});

describe('rubyHtml', () => {
  it('wraps text in ruby when there is a reading', () => {
    assert.equal(rubyHtml('猫', 'ねこ'), '<ruby>猫<rt>ねこ</rt></ruby>');
  });
  it('returns plain escaped text without one', () => {
    assert.equal(rubyHtml('<b>'), '&lt;b&gt;');
    assert.equal(rubyHtml('a', ''), 'a');
  });
  it('escapes both parts', () => {
    assert.equal(rubyHtml('&', '<'), '<ruby>&amp;<rt>&lt;</rt></ruby>');
  });
});
