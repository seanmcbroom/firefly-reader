// Small helpers shared by the page's modules: element lookup, requests to the server, storage, the toolbar flash, the status
// chips and note lines of headings, a placeholder line, and the engines' names. HTML escaping is src/shared/html.ts.
import { errorMessage, isError, type OcrEngineName } from '../../shared/api.ts';

/** How long a flash message stays in the toolbar. */
const FLASH_MS = 2500;

/** What each text reader is called in the page. */
export const ENGINE_LABEL: Record<OcrEngineName, string> = {
  windows: 'Windows OCR',
  meiki: 'MeikiOCR',
};

/** The element matching `selector`. Throws if the page has none, so a renamed id fails loudly. */
export function $<T extends HTMLElement = HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`missing element ${selector}`);
  return el;
}

interface RequestOptions {
  /** GET by default, POST when there is a body. */
  method?: 'GET' | 'POST' | 'DELETE';
  /** A request body sent as JSON (a request type from src/shared/api.ts). */
  json?: unknown;
  /** A raw body: an uploaded file, a PNG. */
  body?: BodyInit;
}

/**
 * Call the server and parse its JSON answer. A failure (the server answers { error } with a 4xx/5xx status, or it can't be
 * reached) throws an Error with its message.
 */
export async function api<T>(
  url: string,
  opts: RequestOptions = {},
): Promise<T> {
  const hasBody = opts.json !== undefined || opts.body !== undefined;
  const res = await fetch(url, {
    method: opts.method ?? (hasBody ? 'POST' : 'GET'),
    ...(opts.json !== undefined
      ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(opts.json),
        }
      : opts.body !== undefined
        ? { body: opts.body }
        : {}),
  });
  const out = (await res.json()) as object;
  if (isError(out)) throw new Error(out.error);
  return out as T;
}

/** The line a pane or list shows while it has nothing else (.placeholder in style.css), or an error (.error). */
export function placeholder(text: string, cls = 'placeholder'): HTMLElement {
  const p = document.createElement('p');
  p.className = cls;
  p.textContent = text;
  return p;
}

/** localStorage wrapper that never throws (private windows, blocked storage). */
export const store = {
  get<T>(key: string, fallback: T): T {
    try {
      const v = localStorage.getItem(key);
      return v == null ? fallback : (JSON.parse(v) as T);
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown): void {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* ignore */
    }
  },
};

let flashTimer: number | undefined;
/** Show a short-lived message in the toolbar. */
export function flash(msg: string, bad = false): void {
  const el = $('#flash');
  el.textContent = msg;
  el.className = bad ? 'bad' : '';
  el.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => {
    el.hidden = true;
  }, FLASH_MS);
}

/** Flash a failure: what failed, and why. */
export function flashError(what: string, e: unknown): void {
  flash(`${what}: ${errorMessage(e)}`, true);
}

/** The element at or around an event's target that matches `selector` (for listeners delegated to a container). */
export function closestTo<T extends HTMLElement = HTMLElement>(
  e: Event,
  selector: string,
): T | null {
  return e.target instanceof Element ? e.target.closest<T>(selector) : null;
}

/** The state a status chip shows by its colour; '' is neutral. */
export type ChipState = 'ok' | 'wait' | 'bad' | '';

/** Show a status chip: its state's colour, a word or two, and the details as its tooltip. */
export function setChip(
  el: HTMLElement,
  state: ChipState,
  text: string,
  title = '',
): void {
  el.className = state ? `chip ${state}` : 'chip';
  el.textContent = text;
  el.title = title;
  el.hidden = false;
}

/** Show a settings section's note line, or hide it when there is nothing to say. */
export function setNote(
  el: HTMLElement,
  text: string,
  tone: 'bad' | 'warn' | '' = '',
): void {
  el.className = tone ? `note ${tone}` : 'note';
  el.textContent = text;
  el.hidden = !text;
}

/** Select `value`, adding it as an option first when it isn't one (a value set by hand in config.json). */
export function selectValue(select: HTMLSelectElement, value: string): void {
  if (![...select.options].some(o => o.value === value))
    select.add(new Option(value, value));
  select.value = value;
}
