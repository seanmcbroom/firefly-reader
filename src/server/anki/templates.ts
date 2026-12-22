// A card's field templates: what each {token} becomes. They use Yomitan's names where there is one ({furigana},
// {glossary-brief}…). {glossary} is the entry as the popup draws it (src/shared/entry.ts, static/card.css), following the
// popup's settings; {glossary-yomitan} is the dictionary's own formatting read back from its zip (glossary.ts), as Yomitan
// writes it.
import fs from 'node:fs';
import path from 'node:path';
import type {
  AnkiCardRequest,
  DictEntry,
  DictFreq,
  DictSection,
  DictSettings,
} from '../../shared/api.ts';
import { entryBody } from '../../shared/entry.ts';
import {
  furiganaHtml,
  furiganaPlain,
  hasKanji,
} from '../../shared/furigana.ts';
import { escapeHtml } from '../../shared/html.ts';
import { parseTag, splitTags } from '../../shared/tags.ts';
import { trimForDisplay } from '../dictionary/jitendex.ts';
import type { OriginalRow } from '../dictionary/original.ts';
import {
  wrapGlossary,
  yomitanGlossary,
  type GlossaryMedia,
} from './glossary.ts';

/** The popup's look for a card's glossary: static/card.css (app/static in the release, beside app/src). */
const CARD_CSS = path.join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'static',
  'card.css',
);

/** The plain numbered glosses ("[noun, m:colloquial] pistol" -> <i>(noun, colloquial)</i> pistol): {glossary-yomitan} when the
 * dictionary's own rows can't be read back. */
function plainList(glosses: string[]): string {
  const items = glosses.map(g => {
    const { tags, text } = splitTags(g);
    const labels = tags.map(t => parseTag(t).label).join(', ');
    return `${labels ? `<i>(${escapeHtml(labels)})</i> ` : ''}${escapeHtml(text)}`;
  });
  return `<ol>${items.map(i => `<li>${i}</li>`).join('')}</ol>`;
}

let cardCss: string | null = null;
/** static/card.css, the popup's look for a card's glossary, read once. */
function cardStyle(): string {
  cardCss ??= fs
    .readFileSync(CARD_CSS, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s*\n\s*/g, ' ')
    .trim();
  return cardCss;
}

/**
 * {glossary}, {glossary-brief} and {glossary-first}: the entry drawn as the popup draws it, following Settings > Dictionary
 * popup (examples, forms). Each dictionary's part (a merged entry has several) under its name, except for `brief`;
 * `first` keeps only the first. Empty when there is nothing to show.
 */
export function popupGlossary(
  entry: DictEntry,
  display: DictSettings,
  which: 'all' | 'first' | 'brief',
): string {
  const [shown] = trimForDisplay([entry], display);
  if (!shown) return '';
  const parts: (DictEntry | DictSection)[] = shown.sections?.length
    ? which === 'first'
      ? shown.sections.slice(0, 1)
      : shown.sections
    : [shown];
  const html = parts
    .filter(p => p.glosses.length || p.senses?.length || p.blocks?.length)
    .map(
      p =>
        `${which === 'brief' ? '' : `<div class="dict">${escapeHtml(p.dict)}</div>`}` +
        entryBody(p, { card: true }),
    )
    .join('');
  return html
    ? `<div class="firefly-entry">${html}</div><style>${cardStyle()}</style>`
    : '';
}

/** The headword's kanji spelling: the headword itself when it has kanji, else the first kanji spelling of its forms. */
function kanjiOf(entry: DictEntry): string {
  if (hasKanji(entry.term)) return entry.term;
  const spellings = [
    ...(entry.forms?.kanji ?? []),
    ...(entry.sections ?? []).flatMap(s => s.forms?.kanji ?? []),
  ];
  return spellings.find(k => k !== '∅' && hasKanji(k)) ?? '';
}

/**
 * {frequency-harmonic-rank}: Yomitan's one number for a word, to sort cards by. Each rank-based dictionary's best (lowest)
 * rank, then their harmonic mean, rounded down. Empty when no frequency dictionary ranks the word.
 */
export function harmonicRank(freq: DictFreq[]): string {
  const ranks = freq
    .filter(f => !f.occurrence && f.values.length)
    .map(f => Math.min(...f.values.map(v => v.value)))
    .filter(r => r > 0);
  if (!ranks.length) return '';
  return String(
    Math.floor(ranks.length / ranks.reduce((sum, r) => sum + 1 / r, 0)),
  );
}

/** {frequencies}: every value of every frequency dictionary, as "Jiten: 189, Jiten: 13884㋕". */
export function frequencyList(freq: DictFreq[]): string {
  return freq
    .flatMap(f => f.values.map(v => `${f.dict}: ${v.text}`))
    .join(', ');
}

/** The tokens a field template can use; each is only worked out if a template uses it. */
export type Tokens = Record<string, () => string>;

/**
 * Values for the {tokens}. `shot` is the screenshot's name in Anki's media; `originals` reads the entry's rows back from the
 * dictionary zips (only called for {glossary-yomitan}); pictures those rows show are collected in `media`. `display`: the
 * popups' settings, which the glossary follows.
 */
export function tokens(
  card: AnkiCardRequest,
  shot: string | null,
  originals: () => OriginalRow[],
  media: GlossaryMedia,
  display: DictSettings,
  freq: () => DictFreq[],
): Tokens {
  const { entry } = card;
  let ranks: DictFreq[] | undefined;
  const frequencies = (): DictFreq[] => (ranks ??= freq());
  const s = card.sentence ?? '';
  const start = Math.max(0, Math.min(card.start ?? 0, s.length));
  const end = Math.max(start, Math.min(start + (card.len ?? 0), s.length));
  // As Yomitan writes it: the dictionary's own rows, else the plain glosses (a merged entry's under each dictionary's name).
  const yomitan = (): string => {
    const rows = originals();
    if (rows.length) return yomitanGlossary(rows, {}, media);
    const list =
      entry.sections && entry.sections.length > 1
        ? entry.sections
            .map(
              x =>
                `<div><b>${escapeHtml(x.dict)}</b>${plainList(x.glosses)}</div>`,
            )
            .join('')
        : entry.glosses.length
          ? plainList(entry.glosses)
          : '';
    return list ? wrapGlossary(list) : '';
  };
  return {
    expression: () => escapeHtml(entry.term),
    reading: () => escapeHtml(entry.reading),
    furigana: () => furiganaHtml(entry.term, entry.reading),
    'furigana-plain': () =>
      escapeHtml(furiganaPlain(entry.term, entry.reading)),
    kanji: () => escapeHtml(kanjiOf(entry)),
    glossary: () => popupGlossary(entry, display, 'all'),
    'glossary-brief': () => popupGlossary(entry, display, 'brief'),
    'glossary-first': () => popupGlossary(entry, display, 'first'),
    'glossary-yomitan': yomitan,
    sentence: () =>
      s
        ? `${escapeHtml(s.slice(0, start))}${end > start ? `<b>${escapeHtml(s.slice(start, end))}</b>` : ''}${escapeHtml(s.slice(end))}`
        : '',
    'sentence-plain': () => escapeHtml(s),
    screenshot: () => (shot ? `<img src="${escapeHtml(shot)}">` : ''),
    dictionary: () => escapeHtml(entry.dict),
    'frequency-harmonic-rank': () => harmonicRank(frequencies()),
    frequencies: () => escapeHtml(frequencyList(frequencies())),
  };
}

/** Fill a field template: "{expression}" etc. Unknown tokens are left as typed so a typo is visible on the card. */
export function renderTemplate(
  template: string,
  t: Tokens,
  done: Map<string, string>,
): string {
  return template.replace(/\{([a-z-]+)\}/g, (whole, name: string) => {
    const get = Object.hasOwn(t, name) ? t[name] : undefined;
    if (!get) return whole;
    let value = done.get(name);
    if (value === undefined) {
      value = get();
      done.set(name, value);
    }
    return value;
  });
}
