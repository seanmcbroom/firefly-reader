// Pitch accent: the reading split into morae, drawn with a red line over the high ones and a tick where the pitch drops (a flat
// word has no tick). The native popup (PopupWindow.Pitch.cs) draws the same; keep the two in step.
import type { DictPitch } from '../../shared/api.ts';
import { escapeHtml } from '../../shared/html.ts';

/** Kana that join the mora before them (ゃゅょ, small vowels) instead of counting as their own. */
const SMALL = /[ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ]/;

/** The morae of a kana reading: きょう is two (きょ, う), がっこう four. */
export function morae(reading: string): string[] {
  const out: string[] = [];
  for (const ch of reading) {
    if (SMALL.test(ch) && out.length) out[out.length - 1] += ch;
    else out.push(ch);
  }
  return out;
}

/** Which morae are high for a downstep after mora `pos` (0 = flat, 1 = first mora, `n` = last: drops after the word). */
export function highMorae(count: number, pos: number): boolean[] {
  return Array.from({ length: count }, (_, i) =>
    pos === 1 ? i === 0 : pos === 0 ? i > 0 : i > 0 && i < pos,
  );
}

/** The distinct patterns of every dictionary, as `[position, dictionary titles]`. */
function patterns(pitch: DictPitch[]): [number, string[]][] {
  const by = new Map<number, string[]>();
  for (const p of pitch)
    for (const pos of p.positions) {
      const dicts = by.get(pos) ?? [];
      if (!dicts.includes(p.dict)) dicts.push(p.dict);
      by.set(pos, dicts);
    }
  return [...by];
}

/** `<span class="pitch">` (inline, right after the headword) for an entry's reading, or '' without pitch data. */
export function pitchHtml(
  reading: string,
  pitch: DictPitch[] | undefined,
): string {
  if (!pitch?.length || !reading) return '';
  const ms = morae(reading);
  const items = patterns(pitch).map(([pos, dicts]) => {
    const high = highMorae(ms.length, pos);
    const cells = ms
      .map((m, i) => {
        const drop = pos > 0 && i === pos - 1 && high[i];
        const cls = `${high[i] ? 'h' : 'l'}${drop ? ' d' : ''}`;
        return `<span class="pm ${cls}">${escapeHtml(m)}</span>`;
      })
      .join('');
    return `<span class="pat" lang="ja" title="${escapeHtml(dicts.join(', '))}: ${pos === 0 ? 'flat (heiban)' : `drops after mora ${pos}`}">${cells}</span>`;
  });
  return `<span class="pitch">${items.join('')}</span>`;
}
