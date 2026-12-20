// HTML for a kanji from a kanji dictionary (KANJIDIC) in the page's popup, as Yomitan lays one out, its sections stacked to
// suit the popup's width: the character with its tags, meanings, readings (on, then kun), then statistics, classifications,
// codepoints and dictionary indices as two columns of name and value. The native popup (PopupWindow.Kanji.cs) draws the same;
// keep the two in step.
import type { KanjiEntry, KanjiStat } from './api.ts';
import { escapeHtml } from './html.ts';

/** A character a kanji dictionary may have: a CJK ideograph (not 々 or 〆, which are marks). */
export const KANJI_CHAR = /^[㐀-䶿一-鿿豈-﫿\u{20000}-\u{3134f}]$/u;

/** `text` escaped, each kanji in it a link to its kanji view (`data-kanji`), for a headword. */
export function linkKanji(text: string): string {
  return [...text]
    .map(c =>
      KANJI_CHAR.test(c)
        ? `<span class="kj" data-kanji="${escapeHtml(c)}" title="Show ${escapeHtml(c)} in the kanji dictionary">${escapeHtml(c)}</span>`
        : escapeHtml(c),
    )
    .join('');
}

function section(title: string, body: string): string {
  return `<section class="ks"><h4>${title}</h4>${body}</section>`;
}

/** Name and value pairs in two columns. */
function stats(list: KanjiStat[]): string {
  return `<dl class="kstats">${list.map(s => `<div><dt title="${escapeHtml(s.label)}">${escapeHtml(s.label)}</dt><dd>${escapeHtml(s.value)}</dd></div>`).join('')}</dl>`;
}

/** One dictionary's entry for the character. */
export function kanjiHtml(k: KanjiEntry): string {
  const tags = k.tags
    .map(
      t =>
        `<span class="badge"${t.title ? ` title="${escapeHtml(t.title)}"` : ''}>${escapeHtml(t.label)}</span>`,
    )
    .join('');
  const line = (words: string[]): string =>
    words.length
      ? `<div class="kr">${words.map(escapeHtml).join('<span class="sep">　</span>')}</div>`
      : '';
  const groups: [string, KanjiStat[]][] = [
    ['Statistics', k.stats.statistics],
    ['Classifications', k.stats.classifications],
    ['Codepoints', k.stats.codepoints],
    ['Dictionary indices', k.stats.indices],
  ];
  return `
    <div class="kanji">
      <span class="dict">${escapeHtml(k.dict)}</span>
      <div class="khead"><span class="kglyph" lang="ja">${escapeHtml(k.char)}</span>${tags ? `<span class="ktags">${tags}</span>` : ''}</div>
      ${k.meanings.length ? section('Meaning', `<div class="km">${k.meanings.map(escapeHtml).join('; ')}</div>`) : ''}
      ${k.onyomi.length || k.kunyomi.length ? section('Readings', `<div lang="ja">${line(k.onyomi)}${line(k.kunyomi)}</div>`) : ''}
      ${groups
        .filter(([, list]) => list.length)
        .map(([title, list]) => section(title, stats(list)))
        .join('')}
    </div>`;
}
