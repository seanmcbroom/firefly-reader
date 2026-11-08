// How many times a word has been looked up, as a number ("3×").
export function lookupCount(n: number): string {
  const label = `Looked up ${n} ${n === 1 ? 'time' : 'times'}`;
  return `<span class="times" title="${label}" aria-label="${label}">${n}×</span>`;
}
