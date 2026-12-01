// An Anki card's glossary as Yomitan writes it, so new cards look like the ones Yomitan made: each of the entry's rows
// rendered from the dictionary's own structured content, under <div class="yomitan-glossary"><ol><li data-dictionary=…>,
// and the dictionary's styles.css scoped to it in a <style>. The markup follows Yomitan's Anki output: data → data-sc-*,
// style objects inline, tables and pictures wrapped and styled the way Yomitan inlines its own classes, internal links "#".
import crypto from 'node:crypto';
import path from 'node:path';
import { escapeHtml } from '../../shared/html.ts';
import { isNode, type ContentNode, type Node } from '../dictionary/jitendex.ts';
import type { OriginalRow } from '../dictionary/original.ts';
import type { Gloss } from '../dictionary/yomitan.ts';

/** Pictures the glossary refers to, by the name they get in Anki's media folder; the caller stores them. */
export type GlossaryMedia = Map<string, Buffer>;

const IMAGE_TYPES = new Set([
  '.avif',
  '.bmp',
  '.gif',
  '.jpeg',
  '.jpg',
  '.png',
  '.svg',
  '.webp',
]);

/** Tags Yomitan draws (anything else is dropped with its content). */
const SIMPLE = new Set(['div', 'span', 'ol', 'ul', 'li', 'details', 'summary']);
const ROW_PARTS = new Set(['thead', 'tbody', 'tfoot', 'tr']);
const RUBY = new Set(['ruby', 'rt', 'rp']);

// Yomitan's own class styles, inlined as in its Anki output.
const TABLE_CONTAINER = 'display:block;';
const TABLE = 'table-layout:auto;border-collapse:collapse;';
const TH =
  'font-weight:bold;border-style:solid;padding:0.25em;vertical-align:top;border-width:1px;border-color:currentColor;';
const TD =
  'border-style:solid;padding:0.25em;vertical-align:top;border-width:1px;border-color:currentColor;';
const LINK_ICON = '<span style="display:none;"></span>';
const IMAGE_LINK =
  'cursor:inherit;display:inline-block;position:relative;line-height:1;max-width:100%;color:inherit;';
const IMAGE_CONTAINER =
  'display:inline-block;white-space:nowrap;max-width:100%;max-height:100vh;position:relative;vertical-align:top;line-height:0;overflow:hidden;font-size:1px;';
const IMAGE_SIZER =
  'display:inline-block;width:0;vertical-align:top;font-size:0;';
const IMAGE_MASK =
  '--image:none;position:absolute;left:0;top:0;width:100%;height:100%;-webkit-mask-repeat:no-repeat;-webkit-mask-position:center center;-webkit-mask-mode:alpha;-webkit-mask-size:contain;-webkit-mask-image:var(--image);mask-repeat:no-repeat;mask-position:center center;mask-mode:alpha;mask-size:contain;mask-image:var(--image);background-color:currentColor;display:none;';
const IMAGE_OVERLAY =
  'position:absolute;left:0;top:0;width:100%;height:100%;font-size:calc(1em * var(--font-size-no-units));line-height:var(--line-height);display:table;table-layout:fixed;white-space:normal;color:var(--text-color-light3);';
const IMAGE =
  'display:inline-block;vertical-align:top;object-fit:contain;border:none;outline:none;position:absolute;left:0;top:0;width:100%;height:100%;width:100%;height:100%';
const IMAGE_TEXT =
  '<span style="display:none;line-height:var(--line-height);">Image</span>';

const kebab = (k: string): string =>
  k.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`);

/** The style properties Yomitan applies, in the order it writes them; others are dropped, as Yomitan drops them. */
const STYLE_KEYS = [
  'fontStyle',
  'fontWeight',
  'fontSize',
  'color',
  'background',
  'backgroundColor',
  'textDecorationLine',
  'textDecorationStyle',
  'textDecorationColor',
  'borderColor',
  'borderStyle',
  'borderRadius',
  'borderWidth',
  'clipPath',
  'verticalAlign',
  'textAlign',
  'textEmphasis',
  'textShadow',
  'margin',
  'marginTop',
  'marginLeft',
  'marginRight',
  'marginBottom',
  'padding',
  'paddingTop',
  'paddingLeft',
  'paddingRight',
  'paddingBottom',
  'wordBreak',
  'whiteSpace',
  'cursor',
  'listStyleType',
];

/** A structured-content style object as inline CSS: "font-weight:bold;margin-right:0.5em" (numbers are em, as in Yomitan). */
function inlineStyle(style: unknown): string {
  if (typeof style !== 'object' || style === null) return '';
  const s = style as Record<string, unknown>;
  const parts: string[] = [];
  for (const k of STYLE_KEYS) {
    const v = s[k];
    const value =
      typeof v === 'number'
        ? `${v}em`
        : typeof v === 'string'
          ? v
          : Array.isArray(v)
            ? v.join(' ')
            : null;
    if (value !== null)
      parts.push(
        `${k === 'textDecorationLine' ? 'text-decoration' : kebab(k)}:${value}`,
      );
  }
  return parts.join(';');
}

/** Kana, kanji, Japanese punctuation and full-width forms: text Yomitan takes to be Japanese. */
const JAPANESE = /[　-ヿㇰ-ㇿ㈠-㉃㊀-㍿㐀-䶿一-鿿豈-﫿＀-￯\u{20000}-\u{2fa1f}]/u;

/** data {content: "sense", sentenceKey: "…"} → data-sc-sentence-key="…" data-sc-content="sense" (last key first, as Yomitan writes them) */
function dataAttrs(data: unknown): string {
  if (typeof data !== 'object' || data === null) return '';
  return Object.entries(data as Record<string, unknown>)
    .reverse()
    .filter(
      ([k, v]) =>
        /^[\w-]+$/.test(k) && (typeof v === 'string' || typeof v === 'number'),
    )
    .map(([k, v]) => ` data-sc-${kebab(k)}="${escapeHtml(String(v))}"`)
    .join('');
}

const attr = (name: string, value: unknown): string =>
  typeof value === 'string' ? ` ${name}="${escapeHtml(value)}"` : '';

class Renderer {
  readonly #row: OriginalRow;
  readonly #media: GlossaryMedia;

  constructor(row: OriginalRow, media: GlossaryMedia) {
    this.#row = row;
    this.#media = media;
  }

  /**
   * The children of an element, and whether one of them is Japanese text while no language is set above (`lang` null):
   * Yomitan then marks the element lang="ja", so the card picks Japanese glyphs.
   */
  children(
    n: ContentNode | undefined,
    lang: string | null,
  ): { html: string; ja: string } {
    let html = '',
      ja = false;
    for (const k of n == null ? [] : Array.isArray(n) ? n : [n]) {
      if (typeof k === 'string') {
        html += escapeHtml(k);
        if (lang === null && JAPANESE.test(k)) ja = true;
      } else if (Array.isArray(k)) html += this.children(k, lang).html;
      else if (isNode(k)) html += this.#node(k, lang);
    }
    return { html, ja: ja ? ' lang="ja"' : '' };
  }

  /** One element; `inherited` is the language set by an element above it, if any. */
  #node(n: Node, inherited: string | null): string {
    const tag = n.tag ?? '';
    const own = typeof n.lang === 'string' ? n.lang : null;
    const inner = own ?? inherited;
    const lang = attr('lang', own);
    const data = dataAttrs(n.data);
    const kids = (): { html: string; ja: string } =>
      this.children(n.content, inner);
    if (tag === 'br') return `<br${data}>`;
    if (tag === 'img') return this.image(n);
    if (tag === 'a') return this.#link(n, inner);
    if (RUBY.has(tag) || ROW_PARTS.has(tag)) {
      const k = kids();
      return `<${tag}${lang || k.ja}${data}>${k.html}</${tag}>`;
    }
    if (tag === 'table') {
      const k = kids();
      return `<div style="${TABLE_CONTAINER}"><table style="${TABLE}"${lang || k.ja}${data}>${k.html}</table></div>`;
    }
    if (tag === 'th' || tag === 'td') {
      const style = (tag === 'th' ? TH : TD) + inlineStyle(n.style);
      const span = ['colSpan', 'rowSpan']
        .map(s =>
          typeof n[s] === 'number'
            ? ` ${s.toLowerCase()}="${n[s] as number}"`
            : '',
        )
        .join('');
      const k = kids();
      return `<${tag} style="${escapeHtml(style)}"${lang || k.ja}${attr('title', n.title)}${span}${data}>${k.html}</${tag}>`;
    }
    if (SIMPLE.has(tag)) {
      const style = inlineStyle(n.style);
      const open = n.open === true ? ' open' : '';
      const k = kids();
      return `<${tag}${lang || k.ja}${style ? ` style="${escapeHtml(style)}"` : ''}${attr('title', n.title)}${open}${data}>${k.html}</${tag}>`;
    }
    return '';
  }

  /** A link: within the dictionary ("?query=…") it can't go anywhere on a card, so "#"; outside, the URL. */
  #link(n: Node, inherited: string | null): string {
    const href = typeof n.href === 'string' ? n.href : '';
    const internal = href.startsWith('?');
    const target = internal ? '#' : /^https?:\/\//i.test(href) ? href : '#';
    const own = typeof n.lang === 'string' ? n.lang : null;
    const k = this.children(n.content, own ?? inherited);
    return `<a href="${escapeHtml(target)}"${attr('lang', own)}><span${k.ja}>${k.html}</span>${internal ? '' : LINK_ICON}</a>`;
  }

  /** A picture: stored in Anki under a name made from its bytes, drawn in Yomitan's sized container. */
  image(n: Node | Record<string, unknown>): string {
    const p = typeof n.path === 'string' ? n.path : '';
    const ext = path.extname(p).toLowerCase();
    const bytes = IMAGE_TYPES.has(ext) ? this.#row.file(p) : null;
    if (!bytes) return typeof n.alt === 'string' ? escapeHtml(n.alt) : '';
    const name = `yomitan_dictionary_media_${crypto.createHash('sha1').update(bytes).digest('hex')}${ext}`;
    this.#media.set(name, bytes);
    const num = (v: unknown, d: number): number =>
      typeof v === 'number' && v > 0 ? v : d;
    const width = num(n.width, 100),
      height = num(n.height, 100);
    const pw = typeof n.preferredWidth === 'number' ? n.preferredWidth : null;
    const ph = typeof n.preferredHeight === 'number' ? n.preferredHeight : null;
    const inv = pw && ph ? ph / pw : height / width;
    const used = pw ?? (ph ? ph / inv : width);
    const em = n.sizeUnits === 'em';
    const box =
      `${IMAGE_CONTAINER}${em ? 'font-size:1em;' : ''}${typeof n.border === 'string' ? `border:${n.border};` : ''}` +
      `${typeof n.borderRadius === 'string' ? `border-radius:${n.borderRadius};` : ''}width:${used}em`;
    const align =
      typeof n.verticalAlign === 'string'
        ? `vertical-align:${n.verticalAlign};`
        : '';
    const file = escapeHtml(name);
    return (
      `<a style="${escapeHtml(IMAGE_LINK + align)}" href="${file}" rel="noreferrer noopener" target="_blank">` +
      `<span style="${escapeHtml(box)}"${attr('title', n.title)}>` +
      `<span style="${IMAGE_SIZER}padding-top:${inv * 100}%"></span>` +
      `<span style="${escapeHtml(`${IMAGE_MASK}--image:url("${name}")`)}"></span>` +
      `<span style="${escapeHtml(IMAGE_OVERLAY)}"></span>` +
      `<img src="${file}"${attr('alt', n.alt)} style="${IMAGE}">` +
      `</span>${IMAGE_TEXT}</a>`
    );
  }

  /** One glossary item: text (line breaks kept), structured content, or a picture. */
  gloss(g: Gloss): string {
    if (typeof g === 'string') return escapeHtml(g).replace(/\n/g, '<br>');
    if (Array.isArray(g)) return ''; // a redirect: never a shown row
    if (g.type === 'text')
      return escapeHtml(String(g.text)).replace(/\n/g, '<br>');
    if (g.type === 'structured-content') {
      const k = this.children(g.content, null);
      return `<span${k.ja}>${k.html}</span>`;
    }
    if (g.type === 'image') return this.image(g);
    return '';
  }
}

/** A string for a CSS attribute selector: "Jitendex.org [2026-10-03]" → "Jitendex.org [2026-10-03]" with \ and " escaped. */
const cssString = (s: string): string =>
  `"${s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\n\r]/g, ' ')}"`;

/** Split at top-level commas (not inside brackets, parentheses or strings). */
function splitSelectors(s: string): string[] {
  const out: string[] = [];
  let depth = 0,
    quote = '',
    start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out.map(x => x.trim()).filter(Boolean);
}

/** Index just past the "}" that closes the block opened at `open` (the "{"), skipping strings. */
function blockEnd(css: string, open: number): number {
  let depth = 0,
    quote = '';
  for (let i = open; i < css.length; i++) {
    const c = css[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return css.length;
}

/** A rule's body: its declarations ("padding-left: 0.25em;") and nested rules ("& ul { … }"), in order. */
interface CssBody {
  decls: string[];
  rules: { selector: string; body: CssBody }[];
}

/** Split a rule body into declarations and nested rules (CSS nesting, which Jitendex uses). */
function parseBody(css: string): CssBody {
  const out: CssBody = { decls: [], rules: [] };
  const decl = (text: string): void => {
    const colon = text.indexOf(':');
    if (colon > 0)
      out.decls.push(
        `${text.slice(0, colon).trim()}: ${text
          .slice(colon + 1)
          .trim()
          .replace(/\s+/g, ' ')};`,
      );
  };
  let text = '',
    quote = '',
    depth = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i] ?? '';
    if (quote) {
      if (c === '\\') {
        text += c + (css[i + 1] ?? '');
        i++;
        continue;
      }
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && c === ';') {
      decl(text);
      text = '';
      continue;
    } else if (depth === 0 && c === '{') {
      const end = blockEnd(css, i);
      out.rules.push({
        selector: text.trim().replace(/\s+/g, ' '),
        body: parseBody(css.slice(i + 1, end - 1)),
      });
      text = '';
      i = end - 1;
      continue;
    }
    text += c;
  }
  if (text.trim()) decl(text);
  return out;
}

/** A rule as Yomitan writes it: on one line, or with its nested rules on lines of their own. */
function serialize(selector: string, body: CssBody): string {
  if (!body.rules.length) return `${selector} { ${body.decls.join(' ')} }`;
  const lines = [
    ...(body.decls.length ? [body.decls.join(' ')] : []),
    ...body.rules.map(r => serialize(r.selector, r.body)),
  ];
  return `${selector} {\n  ${lines.join('\n  ')}\n}`;
}

/** Each rule of `css` with its selectors put under `scope`, as Yomitan does; @media and @supports blocks recursively. */
function scopeRules(css: string, scope: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    const semi = css.indexOf(';', i);
    if (open < 0) break;
    if (semi >= 0 && semi < open && css.slice(i, semi).trim().startsWith('@')) {
      i = semi + 1;
      continue;
    } // @import, @charset: dropped
    const prelude = css.slice(i, open).trim();
    const end = blockEnd(css, open);
    const body = css.slice(open + 1, end - 1);
    if (/^@(media|supports|container|layer)\b/i.test(prelude))
      out.push(`${prelude} {\n${scopeRules(body, scope).join('\n')}\n}`);
    else if (prelude.startsWith('@')) out.push(`${prelude} {${body}}`);
    else if (prelude)
      out.push(
        serialize(
          splitSelectors(prelude)
            .map(s => `${scope} ${s.replace(/\s+/g, ' ')}`)
            .join(', '),
          parseBody(body),
        ),
      );
    i = end;
  }
  return out;
}

/** The dictionary's styles.css, every selector under `.yomitan-glossary [data-dictionary="title"]`. */
function scopeCss(css: string, title: string): string {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return scopeRules(
    clean,
    `.yomitan-glossary [data-dictionary=${cssString(title)}]`,
  )
    .join('\n')
    .replace(/<\//g, '<\\/');
}

interface GlossaryOptions {
  /** Leave out the "(tags, dictionary)" line before each row: Yomitan's {glossary-brief}. */
  brief?: boolean;
  /** A row's several glosses on one line, separated by " | ", rather than a list: Yomitan's Compact glossaries. */
  compact?: boolean;
}

/**
 * Yomitan's {glossary} for `rows`: one <li data-dictionary> per row, each dictionary's scoped stylesheet once. Pictures are
 * added to `media` for the caller to store in Anki.
 */
export function yomitanGlossary(
  rows: OriginalRow[],
  opts: GlossaryOptions,
  media: GlossaryMedia,
): string {
  const items = rows.map(r => {
    const renderer = new Renderer(r, media);
    const glosses = (Array.isArray(r.row[5]) ? r.row[5] : []).filter(
      g => !Array.isArray(g),
    );
    const body =
      glosses.length === 1 && glosses[0] !== undefined
        ? renderer.gloss(glosses[0])
        : opts.compact
          ? glosses.map(g => renderer.gloss(g)).join(' | ')
          : `<ul>${glosses.map(g => `<li>${renderer.gloss(g)}</li>`).join('')}</ul>`;
    // The row's tags in their tag bank's order (stable, so equal orders keep the row's order), then the dictionary.
    const own = (r.row[2] ?? '')
      .split(' ')
      .filter(Boolean)
      .sort((a, b) => (r.tagOrder.get(a) ?? 0) - (r.tagOrder.get(b) ?? 0));
    const tags = [...own, r.dict];
    const label = opts.brief ? '' : `<i>(${escapeHtml(tags.join(', '))})</i> `;
    return `<li data-dictionary="${escapeHtml(r.dict)}">${label}${body}</li>`;
  });
  const styles = new Map<string, string>();
  for (const r of rows)
    if (r.css && !styles.has(r.dict))
      styles.set(r.dict, scopeCss(r.css, r.dict));
  const style = [...styles.values()]
    .filter(Boolean)
    .map(css => `<style>${css}</style>`)
    .join('');
  return wrapGlossary(`<ol>${items.join('')}${style}</ol>`);
}

/** Yomitan's wrapper around a glossary (also around the plain list, when an entry's rows can't be read back). */
export function wrapGlossary(html: string): string {
  return `<div style="text-align: left;" class="yomitan-glossary">${html}</div>`;
}
