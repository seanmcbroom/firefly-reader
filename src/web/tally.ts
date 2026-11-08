// Tally marks for how many times a word has been looked up: gates of five (four strokes crossed by a diagonal), then single
// strokes; from ten up one gate and the number. Drawn as inline SVG so it takes the text colour.
export function tally(n: number): string {
  const gates = n >= 10 ? 1 : Math.floor(n / 5);
  const rest = n >= 10 ? 0 : n % 5;
  const step = 5;
  let x = 3;
  let d = '';
  for (let g = 0; g < gates; g++) {
    for (let i = 0; i < 4; i++) d += `M${x + i * step} 2v14`;
    d += `M${x - 2} 14L${x + 3 * step + 2} 4`;
    x += 3 * step + 10;
  }
  for (let i = 0; i < rest; i++) { d += `M${x} 2v14`; x += step; }
  const label = `Looked up ${n} ${n === 1 ? 'time' : 'times'}`;
  return `<span class="tally" role="img" aria-label="${label}" title="${label}">`
    + `<svg viewBox="0 0 ${x} 18" aria-hidden="true"><path d="${d}"/></svg>${n >= 10 ? `<span class="n">×${n}</span>` : ''}</span>`;
}
