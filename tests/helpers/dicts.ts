// Tiny Yomitan dictionaries for tests, written as zips into a dict/ folder.
import fs from 'node:fs';
import path from 'node:path';
import { makeZip, type ZipFiles } from './zip.ts';

const sc = (content: string, kids: unknown, more = {}): object => ({
  tag: 'span',
  data: { content },
  content: kids,
  ...more,
});

/** Alpha: plain, structured (Jitendex-style), redirect and suru-noun rows, and a tag bank. */
export const ALPHA: ZipFiles = {
  'index.json': { title: 'Alpha', revision: 'a1' },
  'tag_bank_1.json': [['★', 'popular', 0, 'high priority', 0]],
  'term_bank_1.json': [
    ['食べる', 'たべる', '★', 'v1', 10, ['to eat'], 1, ''],
    ['下', 'した', '', '', 5, ['below'], 2, ''],
    ['勉強', 'べんきょう', '', 'vs', 5, ['study'], 3, ''],
    [
      '喰べる',
      'たべる',
      '',
      '',
      0,
      [
        ['食べる', ['old form']],
        {
          type: 'structured-content',
          content: {
            tag: 'a',
            href: '?query=食べる&primary_reading=たべる',
            content: '食べる',
          },
        },
      ],
      0,
      '',
    ],
    ['下', 'しも', '', '', 1, ['lower part'], 5, ''],
  ],
  'term_bank_2.json': [
    [
      '猫',
      'ねこ',
      '',
      '',
      1,
      [
        {
          type: 'structured-content',
          content: sc('sense-group', [
            sc('part-of-speech-info', 'noun'),
            sc('sense', [sc('glossary', [{ tag: 'li', content: 'cat' }])]),
          ]),
        },
      ],
      4,
      '',
    ],
  ],
};

/** Beta: 食べる twice, once without a reading (研究社 style), word for word the same. */
export const BETA: ZipFiles = {
  'index.json': { title: 'Beta' },
  'term_bank_1.json': [
    ['食べる', '', '', 'v1', 1, ['eat (B)'], 0, ''],
    ['食べる', 'たべる', '', 'v1', 1, ['eat (B)'], 0, ''],
  ],
};

/** A pitch accent dictionary: no terms, one term_meta row. */
export const PITCH: ZipFiles = {
  'index.json': { title: 'Pitch' },
  'term_meta_bank_1.json': [
    ['食べる', 'pitch', { reading: 'たべる', pitches: [{ position: 2 }] }],
  ],
};

export function writeDict(dir: string, id: string, files: ZipFiles): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, id);
  fs.writeFileSync(file, makeZip(files));
  return file;
}
