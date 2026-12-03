import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  parseStructured,
  plainGlosses,
  resolveSenses,
  tidy,
  trimForDisplay,
  type ContentNode,
  type ParseContext,
} from '../../../src/server/dictionary/jitendex.ts';
import {
  DEFAULT_DICT_SETTINGS,
  type DictEntry,
} from '../../../src/shared/api.ts';

const sc = (content: string, kids: ContentNode, more = {}): ContentNode => ({
  tag: 'span',
  data: { content },
  content: kids,
  ...more,
});

/** A small Jitendex-shaped entry: one sense group (noun), one sense (colloquial) with a gloss, an xref and an example. */
const ENTRY: ContentNode = [
  sc('sense-group', [
    sc('part-of-speech-info', 'noun', { title: 'noun (common)' }),
    sc('sense', [
      sc('misc-info', 'col', { data: { content: 'misc-info', code: 'col' } }),
      sc('misc-info', 'kana', { data: { content: 'misc-info', code: 'uk' } }),
      sc('glossary', [
        { tag: 'li', content: 'pistol' },
        { tag: 'li', content: ' gun ' },
      ]),
      sc('extra-info', [
        sc('xref', [
          sc('xref-content', {
            tag: 'a',
            href: '?query=拳銃&primary_reading=けんじゅう',
            content: '拳銃',
          }),
          sc('xref-glossary', 'handgun'),
        ]),
        {
          tag: 'div',
          data: {
            content: 'example-sentence',
            'source-type': 'tat',
            source: '42',
          },
          content: [
            sc('example-sentence-a', [
              {
                tag: 'ruby',
                content: ['銃', { tag: 'rt', content: 'じゅう' }],
              },
              sc('example-keyword', 'だ'),
            ]),
            sc('example-sentence-b', 'It is a gun.'),
          ],
        },
      ]),
    ]),
  ]),
  sc('forms', { tag: 'ul', content: [{ tag: 'li', content: 'ピストル' }] }),
];

const ctx = (): ParseContext => ({ tags: {}, images: new Map() });

describe('tidy', () => {
  it('trims and collapses blank lines', () => {
    assert.equal(tidy('  a  \n\n\nb \t\n'), 'a\nb');
  });
});

describe('parseStructured', () => {
  it('returns null for content without sense groups', () => {
    assert.equal(parseStructured(['plain text'], ctx()), null);
  });

  it('reads senses, tags, refs, examples and forms', () => {
    const c = ctx();
    const out = parseStructured(ENTRY, c);
    assert.ok(out);
    assert.deepEqual(out.fm, { list: ['ピストル'] });
    const [s] = out.sn;
    assert.ok(s);
    assert.deepEqual(s.group, ['p:noun']);
    assert.deepEqual(s.tags, ['m:col', 'u:uk']);
    assert.deepEqual(s.glosses, ['pistol', 'gun']);
    assert.deepEqual(s.refs, [
      { kind: 'see', term: '拳銃', reading: 'けんじゅう', gloss: 'handgun' },
    ]);
    assert.deepEqual(s.examples, [
      {
        ja: [
          { t: '銃', r: 'じゅう' },
          { t: 'だ', k: true },
        ],
        en: 'It is a gun.',
        src: '42',
      },
    ]);
    // Tags are registered once, uk as its own "kana" kind.
    assert.deepEqual(c.tags['p:noun'], {
      kind: 'pos',
      label: 'noun',
      title: 'noun (common)',
    });
    assert.equal(c.tags['u:uk']?.kind, 'kana');
  });
});

describe('resolveSenses + plainGlosses', () => {
  it('turns stored senses into tagged gloss lines', () => {
    const c = ctx();
    const out = parseStructured(ENTRY, c);
    assert.ok(out);
    const senses = resolveSenses(out.sn, c.tags, f => `/media/${f}`);
    assert.deepEqual(plainGlosses(senses), [
      '[noun, m:col, u:kana] pistol; gun',
    ]);
  });

  it('resolves unknown codes from the code itself', () => {
    const [s] = resolveSenses(
      [{ glosses: ['x'], tags: ['f:med', 'p:v5k'] }],
      {},
      f => f,
    );
    assert.deepEqual(s?.tags, [
      { kind: 'field', label: 'med' },
      { kind: 'pos', label: 'v5k' },
    ]);
  });

  it('rewrites image names to URLs', () => {
    const [s] = resolveSenses(
      [{ glosses: [], images: [{ src: 'a.png', w: 1, h: 1, credit: '' }] }],
      {},
      f => `/media/${f}`,
    );
    assert.equal(s?.images?.[0]?.src, '/media/a.png');
  });
});

describe('trimForDisplay', () => {
  const full: DictEntry = {
    term: '銃',
    reading: 'じゅう',
    dict: 'J',
    glosses: ['gun'],
    furigana: [{ text: '銃', reading: 'じゅう' }],
    pitch: [{ dict: 'P', positions: [1] }],
    forms: { list: ['銃'] },
    senses: [
      { glosses: ['gun'], examples: [{ ja: [{ t: '銃' }], en: 'gun' }] },
    ],
  };

  it('returns entries untouched when everything is shown', () => {
    const entries = [full];
    assert.equal(trimForDisplay(entries, DEFAULT_DICT_SETTINGS), entries);
  });

  it('removes what the settings hide', () => {
    const [e] = trimForDisplay([full], {
      ...DEFAULT_DICT_SETTINGS,
      examples: false,
      forms: false,
      furigana: false,
      pitch: false,
    });
    assert.ok(e);
    assert.equal(e.furigana, undefined);
    assert.equal(e.pitch, undefined);
    assert.equal(e.forms, undefined);
    assert.equal(e.senses?.[0]?.examples, undefined);
    assert.deepEqual(e.senses?.[0]?.glosses, ['gun']);
  });
});
