// How a looked-up word is shown in lists and popups: its count ("3×") and the headword with its reading above it.
import { esc } from './util.ts';

export function lookupCount(n: number): string {
  const label = `Looked up ${n} ${n === 1 ? 'time' : 'times'}`;
  return `<span class="times" title="${label}" aria-label="${label}">${n}×</span>`;
}

/** The inside of a <ruby>: the term, with the reading as furigana when it differs from the term. */
export function rubyTerm(term: string, reading: string): string {
  return `${esc(term)}${reading && reading !== term ? `<rt>${esc(reading)}</rt>` : ''}`;
}
