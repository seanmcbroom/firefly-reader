# Firefly Reader: how it works

These pages explain the code: what each part does, how the parts talk, and the rules that keep them in step. They are written
for whoever changes the code next, people or Claude. Start with **architecture.md**, then read the page for the part you are
changing. [AGENTS.md](../AGENTS.md) at the root has the short version: the hard rules, the commands, and a checklist.

| Page | Read it when you change |
| --- | --- |
| [architecture.md](architecture.md) | anything: the processes, the main flows step by step, the source map |
| [server.md](server.md) | the Node server: routes, validation, config saving, events, child processes, small services |
| [http-api.md](http-api.md) | a route or a server event (every one is listed, with its types) |
| [config.md](config.md) | a setting: every `config.json` key, and the files in the data folder |
| [ocr.md](ocr.md) | text reading: the Windows OCR worker, MeikiOCR, CPU/GPU, cancelling a read |
| [dictionary.md](dictionary.md) | dictionaries: the zip format, the cache, lookups and deinflection, order, updates |
| [popups.md](popups.md) | either dictionary popup (the page's or the native one): what they draw, placement, nested lookups |
| [desktop-mode.md](desktop-mode.md) | the native overlay helper: its protocol, hold to read, the desktop key, the free cursor |
| [anki.md](anki.md) | Anki cards: templates and tokens, the Yomitan glossary, the backfill |
| [web-client.md](web-client.md) | the page: how `main.ts` wires it, the sheets, Settings, requests |
| [look-and-feel.md](look-and-feel.md) | colours, themes, fonts, the icon |
| [packaging.md](packaging.md) | the tray launcher, the app window, `npm run package`, the installer, releases |
| [development.md](development.md) | how to run it, and how to check a change (scratch servers, headless Edge, fakes) |

`images/` holds the README's pictures and the drawing of the mark (`mark.svg`, `mark-small.svg`), which
`scripts/make-icon.ps1` turns into `static/icon.ico` and `static/mark.svg` (the app bar's mark). None of `docs/` is packaged.

When behaviour, layout or a convention these pages describe changes, update the page in the same change.
