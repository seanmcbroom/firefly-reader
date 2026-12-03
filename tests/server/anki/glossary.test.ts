import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  wrapGlossary,
  yomitanGlossary,
  type GlossaryMedia,
} from '../../../src/server/anki/glossary.ts';
import type { OriginalRow } from '../../../src/server/dictionary/original.ts';
import type { TermRow } from '../../../src/server/dictionary/yomitan.ts';

const row = (
  glosses: unknown[],
  more: Partial<OriginalRow> = {},
  tags = '',
): OriginalRow => ({
  id: 'd.zip',
  dict: 'Dict',
  row: ['猫', 'ねこ', tags, '', 0, glosses, 1, ''] as unknown as TermRow,
  css: null,
  tagOrder: new Map(),
  file: () => null,
  ...more,
});

const render = (
  rows: OriginalRow[],
  opts = {},
  media: GlossaryMedia = new Map(),
): string => yomitanGlossary(rows, opts, media);

const WRAP = (html: string): string =>
  `<div style="text-align: left;" class="yomitan-glossary">${html}</div>`;

describe('wrapGlossary', () => {
  it("wraps html in Yomitan's glossary div", () => {
    assert.equal(wrapGlossary('<ol></ol>'), WRAP('<ol></ol>'));
  });
});

describe('yomitanGlossary', () => {
  it('writes one gloss inline, labelled with tags and dictionary', () => {
    assert.equal(
      render([row(['cat'], {}, 'n')]),
      WRAP('<ol><li data-dictionary="Dict"><i>(n, Dict)</i> cat</li></ol>'),
    );
  });

  it('writes several glosses as a list, or one line when compact', () => {
    assert.match(render([row(['a', 'b'])]), /<ul><li>a<\/li><li>b<\/li><\/ul>/);
    assert.match(render([row(['a', 'b'])], { compact: true }), /a \| b/);
  });

  it('leaves the label out when brief', () => {
    assert.doesNotMatch(render([row(['cat'])], { brief: true }), /<i>/);
  });

  it('orders tags by the tag bank and escapes text', () => {
    const html = render([
      row(['<b>'], { tagOrder: new Map([['b', -1]]) }, 'a b'),
    ]);
    assert.match(html, /<i>\(b, a, Dict\)<\/i> &lt;b&gt;/);
  });

  it('skips redirect glosses and keeps line breaks', () => {
    assert.match(render([row(['x\ny', ['redirect']])]), /x<br>y/);
  });

  it('renders structured content with data attributes and lang', () => {
    const html = render([
      row([
        {
          type: 'structured-content',
          content: {
            tag: 'span',
            data: { content: 'sense' },
            style: { fontWeight: 'bold', marginRight: 0.5 },
            content: '猫',
          },
        },
      ]),
    ]);
    assert.match(
      html,
      /<span><span lang="ja" style="font-weight:bold;margin-right:0.5em" data-sc-content="sense">猫<\/span><\/span>/,
    );
  });

  it('turns internal links into "#" and keeps web links', () => {
    const html = render([
      row([
        {
          type: 'structured-content',
          content: [
            { tag: 'a', href: '?query=犬', content: 'dog' },
            { tag: 'a', href: 'https://example.com', content: 'web' },
            { tag: 'a', href: 'javascript:alert(1)', content: 'bad' },
          ],
        },
      ]),
    ]);
    assert.match(html, /<a href="#"><span>dog<\/span><\/a>/);
    assert.match(html, /<a href="https:\/\/example.com">/);
    assert.doesNotMatch(html, /javascript:/);
  });

  it('drops unknown tags with their content', () => {
    const html = render([
      row([
        {
          type: 'structured-content',
          content: [{ tag: 'script', content: 'evil' }, 'ok'],
        },
      ]),
    ]);
    assert.doesNotMatch(html, /evil|script/);
  });

  it('stores pictures under a content hash and refers to them', () => {
    const media: GlossaryMedia = new Map();
    const bytes = Buffer.from('png bytes');
    const html = render(
      [
        row([{ type: 'image', path: 'img/a.png', width: 2, height: 1 }], {
          file: p => (p === 'img/a.png' ? bytes : null),
        }),
      ],
      {},
      media,
    );
    const [name] = [...media.keys()];
    assert.match(name ?? '', /^yomitan_dictionary_media_[0-9a-f]{40}\.png$/);
    assert.equal(media.get(name ?? ''), bytes);
    assert.ok(html.includes(`<img src="${name}"`));
  });

  it('falls back to alt text for a missing or non-image file', () => {
    const html = render([
      row([{ type: 'image', path: 'x.exe', alt: 'pic' }], {
        file: () => Buffer.from('x'),
      }),
    ]);
    assert.match(html, /> pic<\/li>/);
  });

  it("scopes the dictionary's stylesheet once per dictionary", () => {
    const css =
      '/* c */ @import "x.css"; a, b { color: red } @media (x) { c { d: e } }';
    const html = render([row(['1'], { css }), row(['2'], { css })]);
    const style = /<style>([\s\S]*)<\/style>/.exec(html)?.[1] ?? '';
    assert.equal((html.match(/<style>/g) ?? []).length, 1);
    const scope = '.yomitan-glossary [data-dictionary="Dict"]';
    assert.ok(style.includes(`${scope} a, ${scope} b { color: red; }`), style);
    assert.ok(style.includes(`@media (x) {\n${scope} c { d: e; }\n}`), style);
    assert.doesNotMatch(style, /@import|\/\*/);
  });

  it('cannot close the style element from a stylesheet', () => {
    const html = render([row(['1'], { css: 'a { content: "</style>" }' })]);
    const style = html.slice(
      html.indexOf('<style>') + 7,
      html.lastIndexOf('</style>'),
    );
    assert.ok(style.includes('content'), style);
    assert.ok(!style.includes('</'), style);
  });
});
