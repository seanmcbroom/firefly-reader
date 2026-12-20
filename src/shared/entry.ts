// HTML for one dictionary entry in the page's hover popup, and for an Anki card's {glossary} (server/anki), so a card looks like
// the popup. A Jitendex entry (with `senses`) is drawn the way Jitendex lays itself out: group chips, numbered senses with their
// own chips, boxes for explanations, notes, origin, cross-references and example sentences, pictures, the forms table, and a
// link to its JMdict page. Other dictionaries keep their plain numbered glosses. The native popup
// (native/overlay/PopupWindow.Senses.cs) draws the same parts; keep the two in step.
import type {
  DictBadge,
  DictBlock,
  DictEntry,
  DictExample,
  DictForms,
  DictFreq,
  DictRef,
  DictSection,
  DictSense,
  DictTag,
  FormMark,
  RubyRun,
} from './api.ts';
import { escapeHtml, rubyHtml } from './html.ts';
import { linkKanji } from './kanji.ts';
import { pitchHtml } from './pitch.ts';
import { parseTag, splitTags } from './tags.ts';

/** How an entry is drawn. */
export interface EntryOptions {
  /** For an Anki card: cross-references as plain text rather than buttons, no pictures (their URLs are Firefly's). */
  card?: boolean;
}

/** The inside of a <ruby>: the word, with its reading as furigana when it differs from the word. */
export function rubyTerm(term: string, reading: string): string {
  return `${escapeHtml(term)}${reading && reading !== term ? `<rt>${escapeHtml(reading)}</rt>` : ''}`;
}

/** Sense numbers as Jitendex writes them: ① to ⑳, then (21), (22)… */
function senseNumber(n: number): string {
  return n >= 1 && n <= 20 ? String.fromCodePoint(0x245f + n) : `(${n})`;
}

const chip = (t: DictTag): string =>
  `<span class="tag k-${t.kind}"${t.title ? ` title="${escapeHtml(t.title)}"` : ''}>${escapeHtml(t.label)}</span>`;

/** One plain gloss line ("[noun, m:kana] oden"): its chips on their own row, then the number and the gloss. */
function plainSense(gloss: string, n: number): string {
  const { tags, text } = splitTags(gloss);
  const chips = tags.length
    ? `<div class="tags">${tags.map(t => chip(parseTag(t))).join('')}</div>`
    : '';
  return `<li class="sense">${chips}<span class="n">${senseNumber(n)}</span><span class="gloss">${escapeHtml(text)}</span></li>`;
}

/** Japanese text with furigana, the looked-up word under the highlighter. */
function rubyRuns(runs: RubyRun[]): string {
  return runs
    .map(r => {
      const t = rubyHtml(r.t, r.r);
      return r.k ? `<span class="kw">${t}</span>` : t;
    })
    .join('');
}

const link = (href: string, label: string, title?: string): string =>
  `<a href="${escapeHtml(href)}" target="_blank" rel="noopener"${title ? ` title="${escapeHtml(title)}"` : ''}>${escapeHtml(label)}</a>`;

/** A cross-reference: a button that opens its target in the popup (on a card, just the word). */
function ref(r: DictRef, card: boolean): string {
  const label = r.kind === 'antonym' ? 'Antonym' : 'See also';
  const word = `<ruby>${rubyTerm(r.term, r.reading ?? '')}</ruby>`;
  const target = card
    ? `<span class="ref">${word}</span>`
    : `<button class="ref" data-term="${escapeHtml(r.term)}" data-reading="${escapeHtml(r.reading ?? '')}" title="Look up ${escapeHtml(r.term)}">${word}</button>`;
  return `<div class="x x-${r.kind}"><span class="xl">${label}</span>${target}${r.gloss ? `<span class="xg">${escapeHtml(r.gloss)}</span>` : ''}</div>`;
}

function example(ex: DictExample): string {
  const source = ex.src
    ? ` ${link(`https://tatoeba.org/en/sentences/show/${ex.src}`, 'Tatoeba', 'Example sentence from Tatoeba (CC BY 2.0 FR)')}`
    : '';
  return `<div class="x x-example"><div class="ex-ja" lang="ja">${rubyRuns(ex.ja)}</div><div class="ex-en">${escapeHtml(ex.en)}${source}</div></div>`;
}

/** Everything under a sense's glosses, in Jitendex's order. */
function extras(s: DictSense, card: boolean): string {
  const box = (kind: string, label: string, body: string): string =>
    `<div class="x x-${kind}"><span class="xl">${label}</span>${body}</div>`;
  return [
    ...(s.info ?? []).map(i =>
      box('info', escapeHtml(i.label), escapeHtml(i.text)),
    ),
    ...(s.notes ?? []).map(t => box('note', 'Note', escapeHtml(t))),
    ...(s.origin ?? []).map(o =>
      box(
        'origin',
        'From',
        `${escapeHtml(o.text)}${o.wasei ? '<span class="tag k-wasei" title="Loanword coined in Japan">wasei</span>' : ''}`,
      ),
    ),
    ...(s.refs ?? []).map(r => ref(r, card)),
    ...(s.examples ?? []).map(example),
    ...(card ? [] : (s.images ?? [])).map(
      im =>
        `<figure class="x-pic"><img src="${escapeHtml(im.src)}" width="${im.w}" height="${im.h}" alt="" loading="lazy">` +
        `<figcaption>${im.href ? link(im.href, im.credit) : escapeHtml(im.credit)}</figcaption></figure>`,
    ),
  ].join('');
}

function richSense(s: DictSense, n: number, card: boolean): string {
  const group =
    s.group?.length || s.only
      ? `<div class="tags">${(s.group ?? []).map(chip).join('')}${s.only ? `<span class="only" title="valid only for these forms and/or readings">〔${escapeHtml(s.only)}〕</span>` : ''}</div>`
      : '';
  const own = (s.tags ?? []).map(chip).join('');
  return (
    `${group ? `<li class="group">${group}</li>` : ''}<li class="sense"><span class="n">${senseNumber(n)}</span>` +
    `<div class="body"><span class="gloss">${own}${escapeHtml(s.glosses.join('; '))}</span>${extras(s, card)}</div></li>`
  );
}

const MARK: Record<Exclude<FormMark, ''>, [string, string]> = {
  pri: ['△', 'high priority form'],
  valid: ['◇', 'valid form/reading combination'],
  irr: ['✕', 'irregular form'],
  rare: ['▽', 'rarely used form'],
  out: ['古', 'outdated form'],
  old: ['旧', 'old kanji form'],
};

/** The forms section: a list of spellings, or Jitendex's table of spellings (columns) by readings (rows). */
function forms(f: DictForms): string {
  const label =
    '<span class="tag k-pos" title="spelling and reading variants">forms</span>';
  if (f.list?.length)
    return `<div class="forms">${label}<span class="flist" lang="ja">${f.list.map(escapeHtml).join('<span class="sep">、</span>')}</span></div>`;
  if (!f.kanji?.length || !f.rows?.length) return '';
  const senses = f.rows.some(r => r.senses);
  const head = `<tr>${senses ? '<th></th>' : ''}<th></th>${f.kanji.map(k => `<th>${escapeHtml(k)}</th>`).join('')}</tr>`;
  const rows = f.rows.map(
    r =>
      `<tr>${senses ? `<th class="fs">${escapeHtml(r.senses)}</th>` : ''}<th class="fr">${escapeHtml(r.reading)}</th>${r.cells
        .map(c => {
          if (!c) return '<td></td>';
          const [glyph, title] = MARK[c];
          return `<td><span class="fm m-${c}" title="${title}">${glyph}</span></td>`;
        })
        .join('')}</tr>`,
  );
  return `<div class="forms">${label}<div class="fwrap"><table class="ftable" lang="ja">${head}${rows.join('')}</table></div></div>`;
}

function badge(b: DictBadge): string {
  const label = b.label === '★' ? '★ common' : b.label;
  return `<span class="badge${b.cat === 'popular' ? ' pop' : ''}"${b.title ? ` title="${escapeHtml(b.title)}"` : ''}>${escapeHtml(label)}</span>`;
}

/** A frequency dictionary's tag, as Yomitan draws it: its name, then every value it gives for the word. */
function freqTag(f: DictFreq): string {
  const what = f.occurrence ? 'occurrences' : 'frequency rank';
  return `<span class="freq" title="${escapeHtml(f.dict)} ${what}"><span class="fd">${escapeHtml(f.dict)}</span><span class="fv">${escapeHtml(f.values.map(v => v.text).join(', '))}</span></span>`;
}

/** A drop-down (Bunpro's grammar cards): closed until its title is clicked. */
const block = (b: DictBlock): string =>
  `<details class="blk"><summary>${escapeHtml(b.summary)}</summary><div class="blk-body">${b.lines.map(l => `<p>${escapeHtml(l)}</p>`).join('')}</div></details>`;

/** The senses, drop-downs and forms of an entry, or of one dictionary's section of a merged entry. */
export function entryBody(
  part: DictEntry | DictSection,
  opts: EntryOptions = {},
): string {
  const card = opts.card ?? false;
  const senses = part.senses
    ? part.senses.map((s, i) => richSense(s, i + 1, card))
    : part.glosses.map((g, i) => plainSense(g, i + 1));
  const blocks = (part.blocks ?? []).map(block).join('');
  return `<ol class="senses">${senses.join('')}</ol>${blocks}${part.forms ? forms(part.forms) : ''}`;
}

/**
 * The headword with its reading above it: over each kanji run when the server split it, else over the whole word. With
 * `kanji`, each kanji is a link to its kanji view.
 */
function headword(en: DictEntry, kanji: boolean): string {
  const text = (s: string): string => (kanji ? linkKanji(s) : escapeHtml(s));
  const ruby = (s: string, r?: string): string =>
    r ? `<ruby>${text(s)}<rt>${escapeHtml(r)}</rt></ruby>` : text(s);
  if (!en.furigana?.some(f => f.reading)) {
    const rt =
      en.reading && en.reading !== en.term
        ? `<rt>${escapeHtml(en.reading)}</rt>`
        : '';
    return `<ruby class="term">${text(en.term)}${rt}</ruby>`;
  }
  const parts = en.furigana.map(f =>
    kanji ? ruby(f.text, f.reading) : rubyHtml(f.text, f.reading),
  );
  return `<span class="term">${parts.join('')}</span>`;
}

/**
 * One entry of the popup. `n` is its place in the list (data-i, for the add-to-Anki button). `kanji`: a kanji dictionary is
 * loaded, so the headword's kanji are links.
 */
export function entryHtml(
  en: DictEntry,
  n: number,
  anki: boolean,
  kanji = false,
): string {
  const meta = [
    ...(en.badges ?? []).map(badge),
    ...(en.freq ?? []).map(freqTag),
    en.reasons?.length
      ? `<span class="infl">${escapeHtml(en.reasons.join(' ← '))}</span>`
      : '',
    en.via
      ? `<span class="infl" title="${escapeHtml(en.via.tags.join(', '))}">from ${escapeHtml(en.via.form)}${en.via.tags.length ? ` · ${escapeHtml(en.via.tags.join(', '))}` : ''}</span>`
      : '',
  ].join('');
  const jmdict = en.seq
    ? `<div class="credit">${link(`https://www.edrdg.org/jmwsgi/entr.py?svc=jmdict&q=${en.seq}`, 'JMdict', 'This entry on the JMdict site')}</div>`
    : '';
  return `
    <div class="entry" data-i="${n}">
      ${anki ? '<button class="anki-add" data-state="add" title="Add to Anki" aria-label="Add to Anki">+</button>' : ''}
      <span class="dict">${escapeHtml(en.dict)}</span>
      ${headword(en, kanji)}${pitchHtml(en.reading || en.term, en.pitch)}
      ${meta ? `<div class="meta">${meta}</div>` : ''}
      <div class="anki-err" hidden></div>
      ${entryBody(en)}${jmdict}
    </div>`;
}
