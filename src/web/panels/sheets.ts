// The sheets (Dictionaries, Settings, Hotkeys, and Credits, opened from Settings): one open at a time, closed by a click
// outside, Esc, or their button again.

interface Hooks {
  /** Runs whenever it is shown (to load what it shows). */
  onOpen?: () => void;
  /** Runs whenever it is hidden. */
  onClose?: () => void;
}

const sheets = new Map<HTMLElement, Hooks & { opener: HTMLElement }>();

/** Make `panel` a sheet that its `opener` button opens and closes. */
export function registerSheet(
  panel: HTMLElement,
  opener: HTMLElement,
  hooks: Hooks = {},
): void {
  sheets.set(panel, { opener, ...hooks });
  opener.addEventListener('click', () => {
    if (panel.hidden) openSheet(panel);
    else close(panel);
  });
}

function close(panel: HTMLElement): void {
  if (panel.hidden) return;
  panel.hidden = true;
  sheets.get(panel)?.onClose?.();
}

/** Close every sheet. */
export function closeSheets(): void {
  for (const panel of sheets.keys()) close(panel);
}

/** Show `panel`, closing the others. */
export function openSheet(panel: HTMLElement): void {
  for (const other of sheets.keys()) if (other !== panel) close(other);
  panel.hidden = false;
  sheets.get(panel)?.onOpen?.();
}

// A press anywhere except inside a sheet or on a sheet's own button closes them (the buttons toggle on click instead).
document.addEventListener('pointerdown', e => {
  const t = e.target instanceof Element ? e.target : null;
  if (t?.closest('.sheet')) return;
  for (const { opener } of sheets.values()) if (t && opener.contains(t)) return;
  closeSheets();
});
