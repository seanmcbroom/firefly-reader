// Small helpers shared by every module: element lookup, HTML escaping, storage, the toolbar flash, and JSON requests.
import {
  isError,
  type ErrorResponse,
  type OcrEngineName,
} from '../../shared/api.ts';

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

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
/** `s` as text that is safe inside HTML, both as content and in a quoted attribute. */
export function esc(s: unknown): string {
  return String(s).replace(/[&<>"']/g, c => ESC[c] ?? c);
}

/** A muted placeholder paragraph (trusted HTML). */
export function muted(html: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'muted';
  p.innerHTML = html;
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

/** Fetch `url` and parse its JSON. It does not check `res.ok`: the server answers failures with an ErrorResponse body. */
export async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  return (await res.json()) as T;
}

/** POST `body` as JSON and parse the JSON answer. */
export function postJson<T>(url: string, body: unknown): Promise<T> {
  return getJson<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** The server's answer, or a thrown Error carrying its message when it is an ErrorResponse. */
export function ok<T extends object>(res: T | ErrorResponse): T {
  if (isError(res)) throw new Error(res.error);
  return res;
}

export const errorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);
