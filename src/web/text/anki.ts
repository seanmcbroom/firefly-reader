// The add-to-Anki button on an entry, wherever entries are shown (the popup, the word page in Desktop mode): its states and
// the calls behind it. The button is drawn by entryHtml (src/shared/entry.ts); a click on it in state "add" adds the card,
// in state "added" shows the card in Anki.
import {
  errorMessage,
  type AnkiAddResponse,
  type AnkiCardRequest,
  type AnkiCheckRequest,
  type AnkiCheckResponse,
  type AnkiOpenRequest,
  type AnkiOpenResponse,
  type DictEntry,
} from '../../shared/api.ts';
import { api } from '../lib/util.ts';

/** The arrow on the Anki button once the word is in the deck: a click shows its card in Anki (PopupWindow.DrawAddButton
 * draws the same lines). */
const OPEN_ICON =
  '<svg viewBox="-6 -6 12 12" width="12" height="12" aria-hidden="true"><path d="M-3.85 3.85 3.85-3.85M-.55-3.85h4.4v4.4"/></svg>';
/** The Anki button in each state: its content and tooltip. */
const ANKI_BUTTON = {
  add: ['+', 'Add to Anki'],
  busy: ['…', 'Add to Anki'],
  added: [OPEN_ICON, 'Open in Anki'],
  error: ['✕', 'Could not add'],
} as const;

function setButton(
  btn: HTMLButtonElement | null,
  state: keyof typeof ANKI_BUTTON,
): void {
  if (!btn) return;
  const [content, title] = ANKI_BUTTON[state];
  btn.dataset.state = state;
  btn.innerHTML = content;
  btn.title = title;
  btn.setAttribute('aria-label', title);
}

/** An Anki call's failure, on the line under the entry's headword. */
function showError(err: HTMLElement | null, e: unknown): void {
  if (!err) return;
  err.textContent = `Anki: ${errorMessage(e)}`;
  err.hidden = false;
}

/** The entry an Anki button belongs to (`entries[data-i]` of its `.entry`), and its error line (hidden again: a new try
 * starts). */
export function entryOf(
  entries: DictEntry[],
  btn: HTMLButtonElement,
): { entry: DictEntry; err: HTMLElement | null } | null {
  const el = btn.closest<HTMLElement>('.entry');
  const entry = entries[Number(el?.dataset.i)];
  if (!entry || !el) return null;
  const err = el.querySelector<HTMLElement>('.anki-err');
  if (err) err.hidden = true;
  return { entry, err };
}

/** Turn the buttons of `root`'s entries whose card is already in the deck into "open". `current` says whether `root` still
 * shows these entries when the answer comes. */
export async function markExisting(
  root: HTMLElement,
  entries: DictEntry[],
  current: () => boolean,
): Promise<void> {
  if (!entries.length) return; // a kanji view
  try {
    const out = await api<AnkiCheckResponse>('/api/anki/check', {
      json: {
        entries: entries.map(e => ({ term: e.term, reading: e.reading })),
      } satisfies AnkiCheckRequest,
    });
    if (!current()) return;
    out.canAdd.forEach((can, n) => {
      if (!can)
        setButton(
          root.querySelector<HTMLButtonElement>(
            `.entry[data-i="${n}"] .anki-add`,
          ),
          'added',
        );
    });
  } catch {
    /* Anki closed: leave the buttons as they are */
  }
}

/** Add `card`; the button then opens it. */
export async function addCard(
  btn: HTMLButtonElement,
  card: AnkiCardRequest,
  err: HTMLElement | null,
): Promise<void> {
  setButton(btn, 'busy');
  try {
    const { noteId } = await api<AnkiAddResponse>('/api/anki/add', {
      json: card,
    });
    btn.dataset.note = String(noteId);
    setButton(btn, 'added');
  } catch (e) {
    setButton(btn, 'error');
    showError(err, e);
  }
}

/** Show the entry's card in Anki's browser: the note just added from this button, else the word's note in the deck.
 * `yieldFocus` lets the app window give way to Anki's browser. */
export async function openCard(
  btn: HTMLButtonElement,
  entry: DictEntry,
  err: HTMLElement | null,
  yieldFocus: (() => void) | null,
): Promise<void> {
  const noteId = Number(btn.dataset.note);
  yieldFocus?.();
  try {
    await api<AnkiOpenResponse>('/api/anki/open', {
      json: {
        term: entry.term,
        reading: entry.reading,
        ...(noteId > 0 ? { noteId } : {}),
      } satisfies AnkiOpenRequest,
    });
  } catch (e) {
    showError(err, e);
  }
}
