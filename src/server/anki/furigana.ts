// Furigana for a headword, split around its kana the way Yomitan does (its distributeFurigana): 信ずる/しんずる gives
// 信(しん)ずる, 海賊/かいぞく gives one ruby over the whole word, お勧め/おすすめ gives お勧(すす)め. A reading that can't
// be matched unambiguously gets one ruby over the whole word.

/** A run of the headword and the reading above it ('' for kana, which need none). */
export interface FuriganaSegment {
  text: string;
  reading: string;
}

interface Group {
  kana: boolean;
  text: string;
  normalized: string;
}

/** Hiragana or katakana (Yomitan's kana ranges). */
const isKana = (cp: number): boolean => cp >= 0x3040 && cp <= 0x30ff;

/** Katakana as hiragana, so アメリカ matches あめりか. ヵ and ヶ (read か/が/こ) and ー stay as they are. */
function toHiragana(s: string): string {
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    out += cp >= 0x30a1 && cp <= 0x30f4 ? String.fromCodePoint(cp - 0x60) : ch;
  }
  return out;
}

/** A kana run whose reading is written differently (katakana read in hiragana): ruby only where the characters differ. */
function kanaSegments(text: string, reading: string): FuriganaSegment[] {
  const out: FuriganaSegment[] = [];
  let start = 0;
  let same = reading[0] === text[0];
  for (let i = 1; i < text.length; i++) {
    const s = reading[i] === text[i];
    if (s === same) continue;
    out.push({
      text: text.slice(start, i),
      reading: same ? '' : reading.slice(start, i),
    });
    same = s;
    start = i;
  }
  out.push({
    text: text.slice(start),
    reading: same ? '' : reading.slice(start),
  });
  return out;
}

/** Match groups[from…] against the reading; null when they don't fit or fit in more than one way. */
function segmentize(
  reading: string,
  normalized: string,
  groups: Group[],
  from: number,
): FuriganaSegment[] | null {
  const left = groups.length - from;
  if (left <= 0) return reading.length === 0 ? [] : null;
  const group = groups[from];
  if (!group) return null;
  const len = group.text.length;
  if (group.kana) {
    if (!normalized.startsWith(group.normalized)) return null;
    const rest = segmentize(
      reading.slice(len),
      normalized.slice(len),
      groups,
      from + 1,
    );
    if (!rest) return null;
    if (reading.startsWith(group.text))
      rest.unshift({ text: group.text, reading: '' });
    else rest.unshift(...kanaSegments(group.text, reading.slice(0, len)));
    return rest;
  }
  let result: FuriganaSegment[] | null = null;
  for (let i = reading.length; i >= len; i--) {
    const rest = segmentize(
      reading.slice(i),
      normalized.slice(i),
      groups,
      from + 1,
    );
    if (rest) {
      if (result) return null; // more than one way to split the rest: ambiguous
      rest.unshift({ text: group.text, reading: reading.slice(0, i) });
      result = rest;
    }
    if (left === 1) break; // the last kanji run takes the whole remaining reading
  }
  return result;
}

export function distributeFurigana(
  term: string,
  reading: string,
): FuriganaSegment[] {
  if (!reading || reading === term) return [{ text: term, reading: '' }];
  const groups: Group[] = [];
  for (const ch of term) {
    const kana = isKana(ch.codePointAt(0) ?? 0);
    const last = groups[groups.length - 1];
    if (last && last.kana === kana) last.text += ch;
    else groups.push({ kana, text: ch, normalized: '' });
  }
  for (const g of groups) if (g.kana) g.normalized = toHiragana(g.text);
  return (
    segmentize(reading, toHiragana(reading), groups, 0) ?? [
      { text: term, reading },
    ]
  );
}

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Yomitan's {furigana}: <ruby>信<rt>しん</rt></ruby>ずる */
export function furiganaHtml(term: string, reading: string): string {
  return distributeFurigana(term, reading)
    .map(({ text, reading: r }) =>
      r
        ? `<ruby>${escapeHtml(text)}<rt>${escapeHtml(r)}</rt></ruby>`
        : escapeHtml(text),
    )
    .join('');
}

/** Yomitan's {furigana-plain}, Anki's own notation: 信[しん]ずる, お 勧[すす]め (a space before each bracketed run but the first). */
export function furiganaPlain(term: string, reading: string): string {
  let out = '';
  for (const { text, reading: r } of distributeFurigana(term, reading)) {
    if (!r) out += text;
    else out += `${out ? ' ' : ''}${text}[${r}]`;
  }
  return out;
}

/** A kanji (CJK ideograph, 々 or 〆) anywhere in `s`. */
export const hasKanji = (s: string): boolean =>
  /[㐀-䶿一-鿿豈-﫿々〆\u{20000}-\u{3134f}]/u.test(s);
