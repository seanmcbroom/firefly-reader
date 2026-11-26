// HTML text shared by the server (Anki fields, glossaries, furigana) and the page.

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** `s` as text that is safe inside HTML, both as content and in a quoted attribute. */
export function escapeHtml(s: unknown): string {
  return String(s).replace(/[&<>"']/g, c => ESCAPES[c] ?? c);
}

/** `text` with `reading` above it as furigana, both escaped; plain `text` when there is no reading. */
export function rubyHtml(text: string, reading?: string): string {
  return reading
    ? `<ruby>${escapeHtml(text)}<rt>${escapeHtml(reading)}</rt></ruby>`
    : escapeHtml(text);
}
