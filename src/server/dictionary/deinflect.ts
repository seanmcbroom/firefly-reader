// Japanese deinflection: turns an inflected string (食べさせられなかった) into possible dictionary forms (食べる).
//
// Same idea as Yomitan's deinflector. Every rule rewrites the end of the string and carries word-class masks:
//   in   what the *current* string must be for the rule to apply (a chain only continues when the classes line up)
//   out  what the string is *after* the rule (the class a dictionary entry must have, or the next rule must accept)
// The search starts with every class allowed, so a rule can apply to the raw text. Candidates are only ever
// suggestions: Dictionary.lookup keeps one only when an entry with that exact spelling has a matching class
// (the `rules` field of Yomitan term banks: v1, v5, vs, vk, adj-i), which is what rejects nonsense forms.
import { hasKanji } from '../../shared/furigana.ts';

const V1 = 1; // ichidan verb (食べる)
const V5 = 2; // godan verb (書く)
export const VS = 4; // suru verb
const VK = 8; // kuru verb
const ADJ = 16; // i-adjective (also how a negative ない / たい behaves when it is the next link of a chain)
const MASU = 32; // …ます
const TE = 64; // …て / …で
const TA = 128; // …た / …だ
const ALL = 255;

/** Dictionary-side class names (the term bank `rules` field) -> mask. vz (ずる verbs) conjugate like する. */
const ENTRY_CLASS: Record<string, number> = {
  v1: V1,
  v5: V5,
  vs: VS,
  vk: VK,
  vz: VS,
  'adj-i': ADJ,
};

export function ruleMask(rules: string | undefined): number {
  let mask = 0;
  for (const r of (rules ?? '').split(/\s+/)) mask |= ENTRY_CLASS[r] ?? 0;
  return mask;
}

interface Rule {
  from: string;
  to: string;
  in: number;
  out: number;
  /** Shown to the learner, e.g. "past". Empty = not worth naming. */
  why: string;
  /** Only applies as the first step (bare stems), and only to text that contains a kanji (keeps kana-only words out). */
  stem: boolean;
}

const rules: Rule[] = [];
const add = (
  from: string,
  to: string,
  inM: number,
  out: number,
  why: string,
  stem = false,
): void => {
  rules.push({ from, to, in: inM, out, why, stem });
};

// ---- godan (v5) -------------------------------------------------------------------------------------------------
// [dictionary ending, a-stem, i-stem, e-stem, o-stem, te, ta]
const GODAN: [string, string, string, string, string, string, string][] = [
  ['う', 'わ', 'い', 'え', 'お', 'って', 'った'],
  ['く', 'か', 'き', 'け', 'こ', 'いて', 'いた'],
  ['ぐ', 'が', 'ぎ', 'げ', 'ご', 'いで', 'いだ'],
  ['す', 'さ', 'し', 'せ', 'そ', 'して', 'した'],
  ['つ', 'た', 'ち', 'て', 'と', 'って', 'った'],
  ['ぬ', 'な', 'に', 'ね', 'の', 'んで', 'んだ'],
  ['ぶ', 'ば', 'び', 'べ', 'ぼ', 'んで', 'んだ'],
  ['む', 'ま', 'み', 'め', 'も', 'んで', 'んだ'],
  ['る', 'ら', 'り', 'れ', 'ろ', 'って', 'った'],
];
for (const [end, a, i, e, o, te, ta] of GODAN) {
  add(`${a}ない`, end, ADJ, V5, 'negative');
  add(`${a}れる`, end, V1, V5, 'passive');
  add(`${a}せる`, end, V1, V5, 'causative');
  add(`${a}される`, end, V1, V5, 'causative passive');
  add(`${e}る`, end, V1, V5, 'potential');
  add(`${e}ば`, end, ALL, V5, 'conditional');
  add(`${o}う`, end, ALL, V5, 'volitional');
  add(e, end, ALL, V5, 'imperative');
  add(`${i}ます`, end, MASU, V5, 'polite');
  add(`${i}たい`, end, ADJ, V5, 'want to');
  add(`${i}ながら`, end, ALL, V5, 'while');
  add(`${i}すぎる`, end, V1, V5, 'too much');
  add(i, end, ALL, V5, 'stem', true);
  add(te, end, TE, V5, 'te-form');
  add(ta, end, TA, V5, 'past');
}
// 行く is irregular: 行って / 行った instead of 行いて / 行いた.
add('って', 'く', TE, V5, 'te-form');
add('った', 'く', TA, V5, 'past');
// いらっしゃる, くださる, なさる, おっしゃる: ます attaches to い, not り.
add('います', 'る', MASU, V5, 'polite');

// ---- ichidan (v1) -----------------------------------------------------------------------------------------------
add('ない', 'る', ADJ, V1, 'negative');
add('られる', 'る', V1, V1, 'passive / potential');
add('れる', 'る', V1, V1, 'potential (colloquial)');
add('させる', 'る', V1, V1, 'causative');
add('ます', 'る', MASU, V1, 'polite');
add('ろ', 'る', ALL, V1, 'imperative');
add('よ', 'る', ALL, V1, 'imperative');
add('よう', 'る', ALL, V1, 'volitional');
add('れば', 'る', ALL, V1, 'conditional');
add('たい', 'る', ADJ, V1, 'want to');
add('ながら', 'る', ALL, V1, 'while');
add('すぎる', 'る', V1, V1, 'too much');
add('て', 'る', TE, V1, 'te-form');
add('た', 'る', TA, V1, 'past');
add('', 'る', ALL, V1, 'stem', true);

// ---- suru (vs) --------------------------------------------------------------------------------------------------
add('しない', 'する', ADJ, VS, 'negative');
add('される', 'する', V1, VS, 'passive');
add('させる', 'する', V1, VS, 'causative');
add('します', 'する', MASU, VS, 'polite');
add('しろ', 'する', ALL, VS, 'imperative');
add('せよ', 'する', ALL, VS, 'imperative');
add('しよう', 'する', ALL, VS, 'volitional');
add('すれば', 'する', ALL, VS, 'conditional');
add('したい', 'する', ADJ, VS, 'want to');
add('しながら', 'する', ALL, VS, 'while');
add('して', 'する', TE, VS, 'te-form');
add('した', 'する', TA, VS, 'past');
add('し', 'する', ALL, VS, 'stem', true);

// ---- kuru (vk): くる, written 来る (the kanji stays put and is read き / こ) --------------------------------------
for (const [head, i, a] of [
  ['く', 'き', 'こ'],
  ['来', '来', '来'],
] as const) {
  const base = `${head}る`;
  add(`${a}ない`, base, ADJ, VK, 'negative');
  add(`${a}られる`, base, V1, VK, 'passive / potential');
  add(`${a}させる`, base, V1, VK, 'causative');
  add(`${i}ます`, base, MASU, VK, 'polite');
  add(`${i}たい`, base, ADJ, VK, 'want to');
  add(`${i}ながら`, base, ALL, VK, 'while');
  add(`${i}て`, base, TE, VK, 'te-form');
  add(`${i}た`, base, TA, VK, 'past');
  add(`${head}れば`, base, ALL, VK, 'conditional');
  add(`${a}い`, base, ALL, VK, 'imperative');
  add(`${a}よう`, base, ALL, VK, 'volitional');
}

// ---- i-adjectives -----------------------------------------------------------------------------------------------
add('かった', 'い', ALL, ADJ, 'past');
add('くて', 'い', ALL, ADJ, 'te-form');
add('く', 'い', ALL, ADJ, 'adverbial');
add('くない', 'い', ADJ, ADJ, 'negative');
add('ければ', 'い', ALL, ADJ, 'conditional');
add('かろう', 'い', ALL, ADJ, 'volitional');
add('さ', 'い', ALL, ADJ, 'noun form');
add('そう', 'い', ALL, ADJ, 'seems');
add('すぎる', 'い', V1, ADJ, 'too much');

// ---- chains: polite forms, て + auxiliary, contractions ---------------------------------------------------------
add('ました', 'ます', ALL, MASU, 'past');
add('ません', 'ます', ALL, MASU, 'negative');
add('ませんでした', 'ます', ALL, MASU, 'negative past');
add('ましょう', 'ます', ALL, MASU, 'volitional');
add('まして', 'ます', ALL, MASU, 'te-form');
add('たら', 'た', ALL, TA, 'conditional');
add('たり', 'た', ALL, TA, 'tari');

const AUX: [string, number, string][] = [
  ['いる', V1, 'progressive'],
  ['る', V1, 'progressive'],
  ['いく', V5, '-te iku'],
  ['くる', VK, '-te kuru'],
  ['しまう', V5, 'completed'],
  ['おく', V5, 'in advance'],
  ['ある', V5, 'resultative'],
  ['みる', V1, 'try'],
  ['あげる', V1, 'for someone'],
  ['くれる', V1, 'for me'],
  ['もらう', V5, 'have done for me'],
  ['やる', V5, 'for someone'],
  ['ください', ALL, 'request'],
  ['ほしい', ADJ, 'want someone to'],
];
for (const t of ['て', 'で'])
  for (const [aux, cls, why] of AUX) add(t + aux, t, cls, TE, why);
add('ちゃう', 'て', V5, TE, 'completed (colloquial)');
add('じゃう', 'で', V5, TE, 'completed (colloquial)');
add('とく', 'て', V5, TE, 'in advance (colloquial)');
add('どく', 'で', V5, TE, 'in advance (colloquial)');

// ---- search -----------------------------------------------------------------------------------------------------
const byLast = new Map<string, Rule[]>();
const stemless: Rule[] = []; // from === '': checked for every string
for (const r of rules) {
  if (!r.from) {
    stemless.push(r);
    continue;
  }
  const key = r.from.slice(-1);
  const list = byLast.get(key);
  if (list) list.push(r);
  else byLast.set(key, [r]);
}

const MAX_DEPTH = 6;
const MAX_CANDIDATES = 300;

interface Candidate {
  /** Possible dictionary spelling. */
  text: string;
  /** Word-class mask an entry must share with it (see ruleMask). */
  mask: number;
  /** Inflections undone, outermost first, e.g. ["past", "polite"]. */
  reasons: string[];
}

interface State extends Candidate {
  depth: number;
}

/** All dictionary forms `text` might be an inflection of, shortest chain first. Excludes `text` itself. */
export function deinflect(text: string): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>([`${text}|${ALL}`]);
  const kanji = hasKanji(text);
  let frontier: State[] = [{ text, mask: ALL, reasons: [], depth: 0 }];
  while (frontier.length && out.length < MAX_CANDIDATES) {
    const next: State[] = [];
    for (const st of frontier) {
      for (const list of [byLast.get(st.text.slice(-1)), stemless]) {
        for (const r of list ?? []) {
          if (!(st.mask & r.in) || !st.text.endsWith(r.from)) continue;
          if (r.stem && (st.depth > 0 || !kanji)) continue;
          const t = st.text.slice(0, st.text.length - r.from.length) + r.to;
          const key = `${t}|${r.out}`;
          if (t.length < 2 || seen.has(key)) continue;
          seen.add(key);
          const cand: State = {
            text: t,
            mask: r.out,
            reasons: r.why ? [...st.reasons, r.why] : st.reasons,
            depth: st.depth + 1,
          };
          out.push(cand);
          if (cand.depth < MAX_DEPTH) next.push(cand);
        }
      }
    }
    frontier = next;
  }
  return out.map(({ text: t, mask, reasons }) => ({
    text: t,
    mask,
    // "te-form" is only worth showing when nothing more specific explains the word.
    reasons:
      reasons.length > 1 ? reasons.filter(r => r !== 'te-form') : reasons,
  }));
}
