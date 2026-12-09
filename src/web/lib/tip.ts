// Tooltips for [data-tip] elements (the Settings sheet's "?" marks): shown while the pointer is on one or it has focus,
// below it, or above when there is no room. One shared element, fixed to the window so a scrolling sheet can't clip it.

/** Space between the mark and its tooltip, and between the tooltip and the window's edges. */
const GAP = 6;
const EDGE = 8;

export function initTips(): void {
  const tip = document.createElement('div');
  tip.id = 'tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  let owner: HTMLElement | null = null;

  const show = (el: HTMLElement): void => {
    owner?.removeAttribute('aria-describedby');
    owner = el;
    el.setAttribute('aria-describedby', tip.id);
    tip.textContent = el.dataset.tip ?? '';
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const left = Math.min(
      Math.max(EDGE, r.left + r.width / 2 - width / 2),
      window.innerWidth - width - EDGE,
    );
    const below = r.bottom + GAP;
    const top =
      below + height <= window.innerHeight - EDGE
        ? below
        : Math.max(EDGE, r.top - GAP - height);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  };
  const hide = (): void => {
    if (!owner) return;
    owner.removeAttribute('aria-describedby');
    owner = null;
    tip.hidden = true;
  };
  const tipOf = (t: EventTarget | null): HTMLElement | null =>
    t instanceof Element ? t.closest<HTMLElement>('[data-tip]') : null;

  document.addEventListener('pointerover', e => {
    const el = tipOf(e.target);
    if (el && el !== owner) show(el);
  });
  // Leaving a mark hides its tip, unless the mark has focus (it was clicked or tabbed to): that one stays until blur.
  document.addEventListener('pointerout', e => {
    if (
      owner &&
      tipOf(e.target) === owner &&
      tipOf(e.relatedTarget) !== owner &&
      document.activeElement !== owner
    )
      hide();
  });
  document.addEventListener('focusin', e => {
    const el = tipOf(e.target);
    if (el) show(el);
    else if (owner) hide();
  });
  document.addEventListener('focusout', e => {
    if (e.target === owner) hide();
  });
  // A press anywhere (a mark that is clicked shows again as it takes focus), Esc, scrolling or leaving the window.
  document.addEventListener('pointerdown', hide);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') hide();
  });
  document.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
}
