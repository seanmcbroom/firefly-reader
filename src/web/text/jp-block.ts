// Hoverable Japanese text: one <span> per character, read by the dictionary popup.

/** Characters of each rendered block, so the popup can read text after the hovered char. */
export const blockChars = new WeakMap<HTMLElement, string[]>();

/** Render text as one <span> per character inside a `.jp` block. */
export function jpBlock(text: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'jp';
  const chars = Array.from(text);
  blockChars.set(el, chars);
  const frag = document.createDocumentFragment();
  chars.forEach((ch, i) => {
    const s = document.createElement('span');
    s.textContent = ch;
    s.dataset.i = String(i);
    frag.append(s);
  });
  el.append(frag);
  return el;
}
