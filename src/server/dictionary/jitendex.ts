// Jitendex's structured content -> the senses and forms the popups draw (DictSense, DictForms in src/shared/api.ts).
//
// Jitendex marks every part of an entry with data-sc-content: sense-group > [tag spans, sense > [tag spans, glossary,
// extra-info > example-sentence | xref | antonym | info-gloss | sense-note | lang-source | graphic]], then forms and
// attribution. This walks that structure instead of flattening it to text, so the popups can draw it like Jitendex does
// (without its HTML). Content without it (other dictionaries) gives null: build.ts flattens it to text lines, with its
// <details> lifted into drop-downs.
import type {
  DictEntry,
  DictForms,
  DictImage,
  DictSense,
  DictSettings,
  DictTag,
  FormMark,
  RubyRun,
  TagKind,
} from '../../shared/api.ts';
import { TAG_LETTER, tagText } from '../../shared/tags.ts';

// --- Yomitan structured content ---
export interface Node {
  tag?: string;
  content?: ContentNode;
  data?: Record<string, string>;
  title?: string;
  href?: string;
  path?: string;
  alt?: string;
  width?: number;
  height?: number;
  [k: string]: unknown;
}
export type ContentNode = string | ContentNode[] | Node;

export const isNode = (n: ContentNode | undefined): n is Node =>
  typeof n === 'object' && n !== null && !Array.isArray(n);
export const kids = (n: Node): ContentNode[] =>
  n.content === undefined
    ? []
    : Array.isArray(n.content)
      ? n.content
      : [n.content];
export const tidy = (s: string): string =>
  s
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
const sc = (n: ContentNode | undefined): string | undefined =>
  isNode(n) ? n.data?.content : undefined;

/** Plain text: furigana and footnote marks dropped, a glyph picture (HanaMinA) replaced by the character it shows. */
function text(n: ContentNode | undefined, skip?: string): string {
  if (n == null) return '';
  if (typeof n === 'string') return n;
  if (Array.isArray(n)) return n.map(k => text(k, skip)).join('');
  if (n.tag === 'rt' || n.tag === 'rp') return '';
  if (n.tag === 'img') return typeof n.alt === 'string' ? n.alt : '';
  if (n.tag === 'br') return '\n';
  const c = n.data?.content;
  if (c === 'attribution-footnote' || (skip && c === skip)) return '';
  return text(n.content, skip);
}

/** The nodes under `n` (itself included) that `match`, without looking inside a match. */
function findAll(
  n: ContentNode | undefined,
  match: (n: Node) => boolean,
  out: Node[] = [],
): Node[] {
  if (Array.isArray(n)) n.forEach(k => findAll(k, match, out));
  else if (isNode(n)) {
    if (match(n)) out.push(n);
    else findAll(n.content, match, out);
  }
  return out;
}
const find = (n: ContentNode | undefined, content: string): Node[] =>
  findAll(n, k => k.data?.content === content);
const first = (n: ContentNode | undefined, content: string): Node | undefined =>
  find(n, content)[0];
/** The first `tag` element under `n`. */
export const firstTag = (
  n: ContentNode | undefined,
  tag: string,
): Node | undefined => findAll(n, k => k.tag === tag)[0];

/** The query of a link to another entry: "?query=悪どい&primary_reading=あくどい". */
export const linkQuery = (href: string | undefined): URLSearchParams =>
  new URLSearchParams((href ?? '').replace(/^\?/, ''));

// --- tags ---

/** A tag as the cache stores it ("p:n", "m:col", "u:uk") and what it stands for, kept once per dictionary in meta.json. */
interface TagInfo {
  kind: TagKind;
  label: string;
  title?: string;
}
export type TagTable = Record<string, TagInfo>;

const TAG_KIND: Record<string, TagKind> = {
  'part-of-speech-info': 'pos',
  'misc-info': 'misc',
  'field-info': 'field',
  'dialect-info': 'dialect',
};

/** The stored code of a tag span, registering it in `tags`; null when `n` is not a tag. JMdict "uk" is a kind of its own. */
function tagOf(n: Node, tags: TagTable): string | null {
  const base = TAG_KIND[n.data?.content ?? ''];
  if (!base) return null;
  const label = tidy(text(n));
  const code = n.data?.code || label;
  const kind: TagKind = base === 'misc' && code === 'uk' ? 'kana' : base;
  const key = `${TAG_LETTER[kind]}:${code}`;
  tags[key] ??= {
    kind,
    label,
    ...(typeof n.title === 'string' && n.title ? { title: n.title } : {}),
  };
  return key;
}

// --- the cached form ---

/** A sense as cached: like DictSense, but with tag codes (resolved at lookup) and pictures named by their file in media/. */
export type StoredSense = Omit<DictSense, 'group' | 'tags'> & {
  group?: string[];
  tags?: string[];
};
interface Structured {
  sn: StoredSense[];
  fm?: DictForms;
}

/** What a build collects across entries: the tag table, and the pictures to copy out of the zip (file name -> zip path). */
export interface ParseContext {
  tags: TagTable;
  images: Map<string, string>;
}

/** Jitendex's senses and forms of one entry, or null when the content has no sense groups (not Jitendex). */
export function parseStructured(
  content: ContentNode,
  ctx: ParseContext,
): Structured | null {
  const groups = find(content, 'sense-group');
  if (!groups.length) return null;
  const sn: StoredSense[] = [];
  for (const g of groups) {
    const group: string[] = [];
    let only: string | undefined;
    const senses: Node[] = [];
    for (const k of kids(g)) {
      if (!isNode(k)) continue;
      const tag = tagOf(k, ctx.tags);
      if (tag) group.push(tag);
      else if (
        k.tag === 'span' &&
        !k.data?.content &&
        /valid only for/i.test(k.title ?? '')
      )
        only = tidy(text(k)).replace(/^〔|〕$/g, '');
      else senses.push(...find(k, 'sense'));
    }
    senses.forEach((s, i) => {
      const sense = parseSense(s, ctx);
      if (i === 0 && group.length) sense.group = group;
      if (i === 0 && only) sense.only = only;
      sn.push(sense);
    });
  }
  const fm = parseForms(first(content, 'forms'));
  return fm ? { sn, fm } : { sn };
}

function parseSense(s: Node, ctx: ParseContext): StoredSense {
  const out: StoredSense = { glosses: [] };
  const tags: string[] = [];
  for (const k of kids(s)) {
    if (!isNode(k)) continue;
    const tag = tagOf(k, ctx.tags);
    if (tag) tags.push(tag);
    else if (k.data?.content === 'glossary')
      out.glosses.push(
        ...kids(k)
          .map(li => tidy(text(li)))
          .filter(Boolean),
      );
    else if (k.data?.content === 'extra-info') parseExtras(k, out, ctx);
  }
  if (tags.length) out.tags = tags;
  return out;
}

const EXTRAS = new Set([
  'example-sentence',
  'xref',
  'antonym',
  'info-gloss',
  'sense-note',
  'lang-source',
  'graphic',
]);

/** The boxes under a sense: explanations, notes, origin, cross-references, examples and pictures. */
function parseExtras(info: Node, out: StoredSense, ctx: ParseContext): void {
  for (const box of findAll(info, n => EXTRAS.has(n.data?.content ?? ''))) {
    const data = box.data ?? {};
    switch (data.content) {
      case 'info-gloss': {
        const t = tidy(text(first(box, 'info-gloss-content')));
        if (t)
          (out.info ??= []).push({
            label: tidy(text(first(box, 'info-gloss-label'))) || 'Explanation',
            text: t,
          });
        break;
      }
      case 'sense-note': {
        const t = tidy(text(first(box, 'sense-note-content') ?? box));
        if (t) (out.notes ??= []).push(t);
        break;
      }
      case 'lang-source': {
        const body = first(box, 'lang-source-content') ?? box;
        const t = tidy(text(body, 'lang-source-wasei'));
        if (t)
          (out.origin ??= []).push(
            find(body, 'lang-source-wasei').length
              ? { text: t, wasei: true }
              : { text: t },
          );
        break;
      }
      case 'xref':
      case 'antonym': {
        const kind = data.content;
        const a = firstTag(first(box, `${kind}-content`), 'a');
        const q = linkQuery(a?.href);
        const term = q.get('query') || tidy(text(a));
        if (!term) break;
        const reading = q.get('primary_reading');
        const gloss = tidy(text(first(box, `${kind}-glossary`)));
        (out.refs ??= []).push({
          kind: kind === 'xref' ? 'see' : 'antonym',
          term,
          ...(reading ? { reading } : {}),
          ...(gloss ? { gloss } : {}),
        });
        break;
      }
      case 'example-sentence': {
        const ja = runs(first(box, 'example-sentence-a'));
        const en = tidy(text(first(box, 'example-sentence-b')));
        if (!ja.length) break;
        const src = data['source-type'] === 'tat' ? data.source : undefined;
        (out.examples ??= []).push(src ? { ja, en, src } : { ja, en });
        break;
      }
      case 'graphic': {
        const img = firstTag(box, 'img');
        if (!img || typeof img.path !== 'string') break;
        const file = img.path.split('/').pop() ?? '';
        if (!/^[\w.-]+$/.test(file)) break;
        ctx.images.set(file, img.path);
        const credit = first(box, 'graphic-attribution');
        const href = firstTag(credit, 'a')?.href;
        const pic: DictImage = {
          src: file,
          w: Math.round(Number(img.width) || 0),
          h: Math.round(Number(img.height) || 0),
          credit: tidy(text(credit)),
        };
        (out.images ??= []).push(href ? { ...pic, href } : pic);
        break;
      }
    }
  }
}

/** Japanese text as runs: ruby becomes a run with its reading, the looked-up word (example-keyword) is flagged. */
function runs(
  n: ContentNode | undefined,
  keyword = false,
  out: RubyRun[] = [],
): RubyRun[] {
  const push = (t: string, r?: string): void => {
    if (!t) return;
    const last = out[out.length - 1];
    if (!r && last && !last.r && Boolean(last.k) === keyword) {
      last.t += t;
      return;
    } // join plain text
    out.push({
      t,
      ...(r ? { r } : {}),
      ...(keyword ? { k: true as const } : {}),
    });
  };
  if (n == null) return out;
  if (typeof n === 'string') push(n);
  else if (Array.isArray(n)) n.forEach(k => runs(k, keyword, out));
  else if (n.tag === 'ruby') {
    const body = kids(n);
    push(
      body
        .filter(k => !(isNode(k) && (k.tag === 'rt' || k.tag === 'rp')))
        .map(k => text(k))
        .join(''),
      body
        .filter(k => isNode(k) && k.tag === 'rt')
        .map(k => text(isNode(k) ? k.content : k))
        .join(''),
    );
  } else if (n.tag === 'img') push(typeof n.alt === 'string' ? n.alt : '');
  else if (n.tag !== 'rt' && n.tag !== 'rp' && sc(n) !== 'attribution-footnote')
    runs(n.content, keyword || sc(n) === 'example-keyword', out);
  return out;
}

const FORM_MARK: Record<string, FormMark> = {
  'form-pri': 'pri',
  'form-valid': 'valid',
  'form-irr': 'irr',
  'form-rare': 'rare',
  'form-out': 'out',
  'form-old': 'old',
};

/** Spelling variants: a list, or the kanji x reading table with a mark in each cell. */
function parseForms(forms: Node | undefined): DictForms | undefined {
  if (!forms) return undefined;
  const table = firstTag(forms, 'table');
  if (!table) {
    const list = kids(firstTag(forms, 'ul') ?? {})
      .map(li => tidy(text(li)))
      .filter(Boolean);
    return list.length ? { list } : undefined;
  }
  const trs = findAll(table, n => n.tag === 'tr');
  const cellsOf = (tr: Node): Node[] => kids(tr).filter(isNode);
  const body = trs.filter(tr => cellsOf(tr).some(c => c.tag === 'td'));
  const cols = Math.max(
    0,
    ...body.map(tr => cellsOf(tr).filter(c => c.tag === 'td').length),
  );
  const header = trs.find(tr => tr.data?.content === 'forms-header-row');
  if (!header || !cols) return undefined;
  const kanji = cellsOf(header)
    .map(c => tidy(text(c)))
    .slice(-cols);
  const rows = body.map(tr => {
    const cells = cellsOf(tr);
    const senses = cells.find(c => c.data?.content === 'forms-row-senses');
    const reading = cells.find(c => c.tag === 'th' && c !== senses);
    return {
      reading: tidy(text(reading)),
      senses: tidy(text(senses)),
      cells: cells
        .filter(c => c.tag === 'td')
        .map(c => FORM_MARK[c.data?.class ?? ''] ?? ''),
    };
  });
  return { kanji, rows };
}

// --- at lookup ---

/** A stored tag code as a chip: from the dictionary's tag table, else from the code itself. */
function resolveTag(code: string, tags: TagTable): DictTag {
  const known = tags[code];
  if (known) return known;
  const kind =
    (Object.keys(TAG_LETTER) as TagKind[]).find(k =>
      code.startsWith(`${TAG_LETTER[k]}:`),
    ) ?? 'pos';
  return { kind, label: code.slice(2) };
}

/** Cached senses as the popups get them: tag codes resolved, picture names turned into URLs. */
export function resolveSenses(
  sn: StoredSense[],
  tags: TagTable,
  mediaUrl: (file: string) => string,
): DictSense[] {
  return sn.map(({ group, tags: own, images, ...rest }) => ({
    ...(group ? { group: group.map(c => resolveTag(c, tags)) } : {}),
    ...rest,
    ...(own ? { tags: own.map(c => resolveTag(c, tags)) } : {}),
    ...(images
      ? { images: images.map(im => ({ ...im, src: mediaUrl(im.src) })) }
      : {}),
  }));
}

/**
 * The senses as plain gloss lines, "[noun, m:colloquial] pistol": what the lookup history, merged entries and
 * Anki's {glossary-yomitan} (when the dictionary's own row can't be read) use. A sense carries its group's tags (on the group's first sense) and then its own.
 */
export function plainGlosses(senses: DictSense[]): string[] {
  return senses.map(s => {
    const tags = [...(s.group ?? []), ...(s.tags ?? [])].map(t =>
      tagText(t.kind, t.label),
    );
    const text = s.glosses.join('; ');
    return tags.length ? `[${tags.join(', ')}] ${text}` : text;
  });
}

/** Leave out what the popups are set not to show: example sentences, the forms section, furigana, pitch accent,
 * frequency. */
export function trimForDisplay(
  entries: DictEntry[],
  show: DictSettings,
): DictEntry[] {
  if (
    show.examples &&
    show.forms &&
    show.furigana &&
    show.pitch &&
    show.frequency
  )
    return entries;
  const strip = (e: DictEntry): DictEntry => {
    const { furigana, pitch, freq, ...rest } = e;
    return {
      ...rest,
      ...(furigana && show.furigana ? { furigana } : {}),
      ...(pitch && show.pitch ? { pitch } : {}),
      ...(freq && show.frequency ? { freq } : {}),
    };
  };
  const senses = (sn: DictSense[] | undefined): DictSense[] | undefined =>
    sn && !show.examples ? sn.map(({ examples: _examples, ...s }) => s) : sn;
  const trim = <T extends { senses?: DictSense[]; forms?: DictForms }>(
    e: T,
  ): T => {
    const { forms, senses: sn, ...rest } = e;
    const kept = senses(sn);
    return {
      ...rest,
      ...(kept ? { senses: kept } : {}),
      ...(forms && show.forms ? { forms } : {}),
    } as T;
  };
  return entries.map(entry => {
    const e = strip(entry);
    const out = trim(e);
    return e.sections ? { ...out, sections: e.sections.map(trim) } : out;
  });
}
