import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, type TestContext } from 'node:test';
import { Anki } from '../../../src/server/anki/anki.ts';
import type { Config } from '../../../src/server/config.ts';
import type { Dictionary } from '../../../src/server/dictionary/dictionary.ts';
import type { OriginalRow } from '../../../src/server/dictionary/original.ts';
import type { TermRow } from '../../../src/server/dictionary/yomitan.ts';
import {
  DEFAULT_ANKI,
  DEFAULT_DICT_SETTINGS,
  type AnkiBackfillPreview,
  type AnkiConfig,
  type DictEntry,
  type DictSettings,
  type LookupResponse,
} from '../../../src/shared/api.ts';
import { fakeAnki, type Handlers } from '../../helpers/fake-anki.ts';

const EAT: DictEntry = {
  term: '食べる',
  reading: 'たべる',
  glosses: ['[verb] to eat', 'to live on'],
  dict: 'Alpha',
  src: ['1:0:alpha.zip'],
};

/**
 * Just what Anki uses of a Dictionary: originals() and lookupExact(), which, like the real index, finds a key as a spelling or
 * a reading, and keeps only the spellings when there are any.
 */
function stubDict(
  rows: OriginalRow[] = [],
  entries: DictEntry[] = [EAT],
): Dictionary {
  return {
    originals: () => rows,
    frequencies: () => [],
    lookupExact: (term: string): LookupResponse => {
      const all = entries.filter(e => e.term === term || e.reading === term);
      const spelled = all.filter(e => e.term === term);
      return {
        matched: term,
        length: term.length,
        entries: spelled.length ? spelled : all,
      };
    },
  } as unknown as Dictionary;
}

async function setup(
  t: TestContext,
  handlers: Handlers,
  anki: Partial<AnkiConfig> = {},
  dict = stubDict(),
  more: { dictionary?: Partial<DictSettings> } = {},
) {
  const fake = await fakeAnki(t, handlers);
  const config = {
    dictionary: { ...DEFAULT_DICT_SETTINGS, ...more.dictionary },
    anki: {
      ...DEFAULT_ANKI,
      url: fake.url,
      deck: 'Mining',
      model: 'Word',
      tags: ['firefly'],
      ...anki,
    },
  } as Config;
  return { fake, anki: new Anki(config, dict) };
}

describe('Anki.status', () => {
  it('reports version, decks and models (sorted)', async t => {
    const { anki } = await setup(t, {
      version: () => 6,
      deckNames: () => ['b', 'a'],
      modelNames: () => ['Word'],
    });
    assert.deepEqual(await anki.status(), {
      connected: true,
      version: 6,
      decks: ['a', 'b'],
      models: ['Word'],
    });
  });

  it('explains when Anki is not running', async t => {
    // A port that was just free: nothing listens there.
    const s = http.createServer();
    await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
    const { port } = s.address() as AddressInfo;
    await new Promise<void>(r => s.close(() => r()));
    const { anki } = await setup(t, {}, { url: `http://127.0.0.1:${port}` });
    const st = await anki.status();
    assert.equal(st.connected, false);
    assert.match(st.error ?? '', /Can't reach Anki/);
  });

  it('explains when something else answers', async t => {
    const s = http.createServer((_, res) => {
      res.statusCode = 404;
      res.end('nope');
    });
    await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
    t.after(() => new Promise<void>(r => s.close(() => r())));
    const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    const { anki } = await setup(t, {}, { url });
    assert.match(
      (await anki.status()).error ?? '',
      /is not AnkiConnect \(HTTP 404\)/,
    );
  });
});

describe('Anki.add', () => {
  const card = {
    entry: EAT,
    sentence: '<ご飯>を食べた',
    start: 5,
    len: 3,
    image: 'aGVsbG8=',
  };

  it('fills the field templates and adds the note', async t => {
    const { fake, anki } = await setup(
      t,
      { addNote: () => 1234, storeMediaFile: () => null },
      {
        fields: {
          Word: '{expression}',
          Reading: '{furigana-plain}',
          Meaning: '{glossary-yomitan}',
          Sentence: '{sentence}',
          Other: '{dictionary} {nope}',
        },
      },
    );
    assert.equal(await anki.add(card), 1234);
    const { fields, deckName, modelName, tags, options } = fake.calls(
      'addNote',
    )[0]?.note as {
      fields: Record<string, string>;
      deckName: string;
      modelName: string;
      tags: string[];
      options: unknown;
    };
    assert.equal(deckName, 'Mining');
    assert.equal(modelName, 'Word');
    assert.deepEqual(tags, ['firefly']);
    assert.deepEqual(options, {
      allowDuplicate: false,
      duplicateScope: 'deck',
    });
    assert.equal(fields.Word, '食べる');
    assert.equal(fields.Reading, '食[た]べる');
    // No rows could be read back: the plain glosses, tags in italics.
    assert.equal(
      fields.Meaning,
      '<div style="text-align: left;" class="yomitan-glossary"><ol><li><i>(verb)</i> to eat</li><li>to live on</li></ol></div>',
    );
    assert.equal(fields.Sentence, '&lt;ご飯&gt;を<b>食べた</b>');
    // An unknown token stays as typed.
    assert.equal(fields.Other, 'Alpha {nope}');
    // The screenshot is uploaded only when a field shows it.
    assert.equal(fake.calls('storeMediaFile').length, 0);
  });

  it('uploads the screenshot first when a field shows it', async t => {
    const { fake, anki } = await setup(
      t,
      { addNote: () => 1, storeMediaFile: () => null },
      { fields: { Pic: '{screenshot}' } },
    );
    await anki.add(card);
    assert.deepEqual(
      fake.requests.map(r => r.action),
      ['storeMediaFile', 'addNote'],
    );
    const [stored] = fake.calls('storeMediaFile');
    assert.match(String(stored?.filename), /^firefly_\w+\.jpg$/);
    assert.equal(stored?.data, 'aGVsbG8=');
  });

  it('fills the frequency fields from the dictionary, not the entry', async t => {
    const asked: string[] = [];
    const dict = {
      ...stubDict(),
      frequencies: (term: string, reading: string) => {
        asked.push(`${term}|${reading}`);
        return [
          {
            dict: 'Jiten',
            values: [
              { value: 189, text: '189' },
              { value: 13884, text: '13884㋕' },
            ],
          },
        ];
      },
    } as unknown as Dictionary;
    const { fake, anki } = await setup(
      t,
      { addNote: () => 1 },
      {
        fields: {
          Rank: '{frequency-harmonic-rank}',
          All: '{frequencies}',
          Again: '{frequencies}',
        },
      },
      dict,
    );
    await anki.add({ entry: EAT }); // EAT carries no freq: the dictionary is asked, once
    const note = fake.calls('addNote')[0]?.note as {
      fields: Record<string, string>;
    };
    assert.deepEqual(note.fields, {
      Rank: '189',
      All: 'Jiten: 189, Jiten: 13884㋕',
      Again: 'Jiten: 189, Jiten: 13884㋕',
    });
    assert.deepEqual(asked, ['食べる|たべる']);
  });

  it("uses the dictionary's own rows for {glossary-yomitan} and stores their pictures", async t => {
    const row: OriginalRow = {
      id: 'alpha.zip',
      dict: 'Alpha',
      row: [
        '食べる',
        'たべる',
        '',
        'v1',
        0,
        [{ type: 'image', path: 'a.png' }],
        0,
        '',
      ] as unknown as TermRow,
      css: null,
      tagOrder: new Map(),
      file: () => Buffer.from('img'),
    };
    const { fake, anki } = await setup(
      t,
      { addNote: () => 1, storeMediaFile: () => null },
      { fields: { Meaning: '{glossary-yomitan}' } },
      stubDict([row]),
    );
    await anki.add({ entry: EAT });
    const [stored] = fake.calls('storeMediaFile');
    assert.match(
      String(stored?.filename),
      /^yomitan_dictionary_media_\w+\.png$/,
    );
    assert.equal(stored?.data, Buffer.from('img').toString('base64'));
    const note = fake.calls('addNote')[0]?.note as {
      fields: Record<string, string>;
    };
    assert.match(
      note.fields.Meaning ?? '',
      /data-dictionary="Alpha"><i>\(Alpha\)<\/i> <a /,
    );
  });

  it("passes AnkiConnect's error on", async t => {
    const { anki } = await setup(
      t,
      {
        addNote: () => {
          throw new Error('cannot create note because it is a duplicate');
        },
      },
      { fields: { Word: '{expression}' } },
    );
    await assert.rejects(anki.add({ entry: EAT }), /duplicate/);
  });
});

describe('Anki.canAdd / open', () => {
  it('checks words without reading the dictionary', async t => {
    const { fake, anki } = await setup(
      t,
      { canAddNotes: p => (p.notes as unknown[]).map(() => true) },
      { fields: { Word: '{expression}', Meaning: '{glossary}' } },
      {
        // Asked for no rows at all, so no zip is opened.
        originals: (refs: unknown[]) => {
          assert.deepEqual(refs, []);
          return [];
        },
      } as unknown as Dictionary,
    );
    assert.deepEqual(await anki.canAdd([{ term: '猫', reading: 'ねこ' }]), [
      true,
    ]);
    const notes = fake.calls('canAddNotes')[0]?.notes as {
      fields: Record<string, string>;
    }[];
    assert.equal(notes[0]?.fields.Word, '猫');
  });

  it('opens the added note while it exists', async t => {
    const { fake, anki } = await setup(t, {
      findNotes: () => [42],
      guiBrowse: () => [42],
    });
    assert.equal(
      await anki.open({ term: '食べる', reading: 'たべる', noteId: 42 }),
      1,
    );
    assert.deepEqual(fake.calls('guiBrowse'), [{ query: 'nid:42' }]);
  });

  it("otherwise finds the word's notes with Anki's duplicate search", async t => {
    const { fake, anki } = await setup(
      t,
      {
        modelFieldNames: () => ['Word', 'Meaning'],
        modelNamesAndIds: () => ({ Word: 99 }),
        findNotes: p => (String(p.query).startsWith('nid:') ? [] : [7, 8]),
        guiBrowse: () => null,
      },
      { deck: 'My "Deck"', fields: { Word: '{expression}' } },
    );
    assert.equal(
      await anki.open({ term: '食べる', reading: 'たべる', noteId: 5 }),
      2,
    );
    assert.deepEqual(
      fake.calls('findNotes').map(p => p.query),
      ['nid:5', '"dupe:99,食べる" deck:"My \\"Deck\\""'],
    );
    assert.deepEqual(fake.calls('guiBrowse'), [{ query: 'nid:7,8' }]);
  });

  it('says so when the word has no card', async t => {
    const { anki } = await setup(
      t,
      {
        modelFieldNames: () => ['Word'],
        modelNamesAndIds: () => ({ Word: 99 }),
        findNotes: () => [],
      },
      { fields: { Word: '{expression}' } },
    );
    await assert.rejects(
      anki.open({ term: '猫', reading: 'ねこ' }),
      /No card for 猫 in Mining/,
    );
  });
});

describe('Anki backfill', () => {
  const FIELDS = {
    Word: '{expression}',
    Reading: '{reading}',
    Meaning: '{glossary}',
  };
  const note = (
    noteId: number,
    word: string,
    reading: string,
    tags = ['firefly'],
  ) => ({
    noteId,
    tags,
    fields: {
      Word: { value: word },
      Reading: { value: reading },
      Meaning: { value: 'old' },
    },
  });
  const NOTES = [
    note(1, '食べる', 'たべる'),
    note(2, '<b>食べる</b>', 'たべる&nbsp;'),
    note(3, '食べる', 'くべる'),
    note(4, '猫', 'ねこ'),
    note(5, '', ''),
    note(6, '食べる', 'たべる', ['other']),
  ];
  const handlers: Handlers = {
    findNotes: () => NOTES.map(n => n.noteId),
    notesInfo: p => NOTES.filter(n => (p.notes as number[]).includes(n.noteId)),
    updateNoteFields: () => null,
    storeMediaFile: () => null,
  };

  it('says what is missing before it can run', async t => {
    const cases: [Partial<AnkiConfig>, RegExp][] = [
      [{ model: '', fields: FIELDS }, /note type/],
      [{ tags: [], fields: FIELDS }, /Set a tag/],
      [{ fields: { Word: '{expression}' } }, /No field uses \{glossary\}/],
      [{ fields: { Meaning: '{glossary}' } }, /matched by two fields/],
    ];
    for (const [config, problem] of cases) {
      const { fake, anki } = await setup(t, handlers, config);
      assert.match((await anki.backfillPreview()).problem ?? '', problem);
      assert.equal(fake.requests.length, 0);
    }
  });

  it('counts what it would change', async t => {
    const { fake, anki } = await setup(t, handlers, {
      fields: FIELDS,
      tags: ['firefly', 'Mined "x"'],
    });
    const preview = await anki.backfillPreview();
    assert.deepEqual(
      [
        preview.notes,
        preview.matched,
        preview.notFound,
        preview.readingMismatch,
        preview.unreadable,
      ],
      [6, 0, 0, 0, 0],
    );
    assert.equal(
      fake.calls('findNotes')[0]?.query,
      'note:"Word" tag:"firefly" tag:"Mined \\"x\\""',
    );
  });

  it('matches notes by expression and reading and rewrites only the glossary', async t => {
    const { fake, anki } = await setup(t, handlers, { fields: FIELDS });
    const preview = await anki.backfillPreview();
    assert.deepEqual(
      [
        preview.notes,
        preview.matched,
        preview.notFound,
        preview.readingMismatch,
        preview.unreadable,
      ],
      [6, 2, 1, 1, 1],
    );
    const progress: number[] = [];
    const result = await anki.backfill(p => progress.push(p.done));
    assert.equal(anki.backfilling, false);
    assert.deepEqual(result, {
      done: 2,
      total: 2,
      updated: 2,
      skipped: 0,
      finished: true,
    });
    assert.deepEqual(progress, [0]);
    const updates = fake.calls('updateNoteFields') as {
      note: { id: number; fields: Record<string, string> };
    }[];
    assert.deepEqual(
      updates.map(u => u.note.id),
      [1, 2],
    );
    assert.deepEqual(Object.keys(updates[0]?.note.fields ?? {}), ['Meaning']);
    assert.match(updates[0]?.note.fields.Meaning ?? '', /to eat/);
  });

  it('gives a card every dictionary, as the native popup merges them', async t => {
    const { fake, anki } = await setup(
      t,
      { ...handlers, findNotes: () => [1], notesInfo: () => [NOTES[0]] },
      { fields: FIELDS },
      stubDict(
        [],
        [
          EAT,
          { ...EAT, dict: 'Beta', glosses: ['to consume'], src: ['2:0:b.zip'] },
          // no reading (研究社): the same word, folded in
          { ...EAT, reading: '', dict: 'Gamma', glosses: ['eat'], src: [] },
        ],
      ),
    );
    await anki.backfill(() => {});
    const meaning =
      (
        fake.calls('updateNoteFields')[0] as {
          note: { fields: Record<string, string> };
        }
      ).note.fields.Meaning ?? '';
    assert.deepEqual(
      [...meaning.matchAll(/<div class="dict">([^<]*)<\/div>/g)].map(m => m[1]),
      ['Alpha', 'Beta', 'Gamma'],
    );
  });

  describe('a kana-only expression', () => {
    const word = (term: string, gloss: string): DictEntry => ({
      term,
      reading: 'かける',
      glosses: [gloss],
      dict: 'Alpha',
    });
    const LOTS: DictEntry = {
      term: '沢山',
      reading: 'たくさん',
      glosses: ['many'],
      dict: 'Alpha',
    };
    const dict = stubDict(
      [],
      [LOTS, word('掛ける', 'to hang'), word('欠ける', 'to be chipped')],
    );
    const kanaNotes = [
      { ...note(1, 'たくさん', 'たくさん'), kanji: '沢山' },
      { ...note(2, 'かける', 'かける'), kanji: '掛ける' },
      { ...note(3, 'かける', 'かける'), kanji: '' },
      { ...note(4, 'たくさん', 'おおく'), kanji: '' },
    ].map(({ kanji, ...n }) => ({
      ...n,
      fields: { ...n.fields, Kanji: { value: kanji } },
    }));
    const kanaHandlers: Handlers = {
      ...handlers,
      findNotes: () => kanaNotes.map(n => n.noteId),
      notesInfo: p =>
        kanaNotes.filter(n => (p.notes as number[]).includes(n.noteId)),
    };
    const counts = (p: AnkiBackfillPreview) => [
      p.matched,
      p.notFound,
      p.readingMismatch,
      p.ambiguous,
    ];

    it('is matched reading to reading, {kanji} choosing between words read alike', async t => {
      const { fake, anki } = await setup(
        t,
        kanaHandlers,
        { fields: { ...FIELDS, Kanji: '{kanji}' } },
        dict,
      );
      // 3: かける is 掛ける or 欠ける, with no kanji to tell; 4: no word is read おおく.
      assert.deepEqual(counts(await anki.backfillPreview()), [2, 1, 0, 1]);
      await anki.backfill(() => {});
      const updates = fake.calls('updateNoteFields') as {
        note: { id: number; fields: Record<string, string> };
      }[];
      assert.deepEqual(
        updates.map(u => [
          u.note.id,
          /many|to hang|chipped/.exec(u.note.fields.Meaning ?? '')?.[0],
        ]),
        [
          [1, 'many'],
          [2, 'to hang'],
        ],
      );
    });

    it('counts the spellings of one word once', async t => {
      const same = (term: string, dict: string): DictEntry => ({
        term,
        reading: 'あいかわらず',
        glosses: ['as ever'],
        dict,
        seq: 1,
      });
      const { anki } = await setup(
        t,
        {
          ...handlers,
          findNotes: () => [1],
          notesInfo: () => [note(1, 'あいかわらず', 'あいかわらず')],
        },
        { fields: FIELDS },
        stubDict(
          [],
          [
            same('相変わらず', 'Alpha'),
            same('相変らず', 'Alpha'),
            // a later dictionary's own spellings don't make it ambiguous
            { ...same('相不変', 'Beta'), seq: 9 },
          ],
        ),
      );
      assert.deepEqual(counts(await anki.backfillPreview()), [1, 0, 0, 0]);
    });

    it('takes the only word read that way even without a {kanji} field', async t => {
      const { anki } = await setup(t, kanaHandlers, { fields: FIELDS }, dict);
      assert.deepEqual(counts(await anki.backfillPreview()), [1, 1, 0, 2]);
    });
  });

  it('skips a note whose glossary would come out empty', async t => {
    const { fake, anki } = await setup(
      t,
      handlers,
      { fields: FIELDS },
      stubDict([], [{ ...EAT, glosses: [] }]),
    );
    const result = await anki.backfill(() => {});
    assert.equal(result.skipped, 2);
    assert.equal(result.updated, 0);
    assert.equal(fake.calls('updateNoteFields').length, 0);
  });

  it('stops with an error part way', async t => {
    const { anki } = await setup(
      t,
      {
        ...handlers,
        updateNoteFields: () => {
          throw new Error('collection is not available');
        },
      },
      { fields: FIELDS },
    );
    const result = await anki.backfill(() => {});
    assert.equal(result.error, 'collection is not available');
    assert.equal(result.finished, undefined);
    assert.equal(anki.backfilling, false);
  });
});
