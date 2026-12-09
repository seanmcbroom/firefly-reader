# Settings: config.json and the data folder

`config.json` sits in the data folder (`--data`; `%APPDATA%\Firefly` for the packaged app, the repo root for a checkout,
where it is gitignored). Missing keys take their defaults (`DEFAULTS` in `src/server/config.ts`); a value that isn't
allowed is replaced by its default with a `[config]` warning; malformed JSON stops the server rather than lose the file.
Every change from the page goes through a route and `saveConfig`, which writes only the keys that changed. The allowed values
are the `as const` lists in `src/shared/api.ts`, shared with the routes' validators.

## Keys

| Key | Default | Changed by | Read by |
| --- | --- | --- | --- |
| `port` | `7272` | hand only | the server (`listen`) |
| `openBrowser` | `true` | hand only | `main.ts`: open an Edge `--app` window at start (`--no-browser` also skips it) |
| `ocrLanguage` | `"ja"` | hand only | the Windows OCR worker (a Windows language tag) |
| `ocrEngine` | `"meiki"` | `POST /api/ocr/settings` `engine` | `OcrManager`: `meiki` or `windows` |
| `ocrDevice` | `"cpu"` | `POST /api/ocr/settings` `device` | MeikiOCR: `cpu` or `gpu` |
| `ocrVertical` | `false` | `POST /api/ocr/settings` `vertical` | MeikiOCR also reads vertical text (loads a third model) |
| `theme` | `"auto"` | `POST /api/theme` | the page, the native popups, the app window's first colour: `auto`, `light`, `cocoa`, `dark`, `hanami` |
| `hotkeys` | see below | `POST /api/hotkeys` | the page; the helper (`describe`, `hold`) |
| `freeCursor` | `"auto"` | `POST /api/overlay/settings` | the helper: `auto`, `always`, `off` |
| `readHeight` | `120` | `POST /api/overlay/settings` | the helper: on the desktop (never in a game), the height of the strip read through the cursor, and with vertical text on the width of a column read too (0 = the whole screen; at most 2000) |
| `desktopKey` | `"off"` | `POST /api/overlay/settings` | the helper: `off`, `shift`, `ctrl` |
| `desktopKeyIgnore` | `[]` | `POST /api/overlay/settings` | the helper: programs (lower case, `.exe`) where the desktop key does nothing |
| `dictionary` | see below | `POST /api/dicts/settings` | lookups (`popupEntries`), both popups |
| `dicts` | `[]` | `POST /api/dicts/order` (and adding or removing one) | `Dictionary`: order and on/off |
| `anki` | see below | `POST /api/anki/settings` | `Anki`; the page and the helper show **+** once it is configured |
| `describe` | see below | hand only | scene descriptions |

### `hotkeys`

Combos are modifiers then a `KeyboardEvent.code` without `Key`/`Digit` (`"Alt+Q"`, `"Ctrl+Shift+F8"`, `"Alt+Backquote"`).
Each action needs its own key.

| Key | Default | Action |
| --- | --- | --- |
| `ocr` | `Alt+Q` | read the capture card's text region |
| `describe` | `Alt+W` | describe the scene (global in Desktop mode) |
| `hold` | `Alt+E` | hold to read (global in Desktop mode) |
| `selectRegion` | `Alt+R` | draw the capture card's text region |
| `autoOcr` | `Alt+A` | turn Auto-read on or off |

### `dictionary` (the popups)

| Key | Default | Allowed | Meaning |
| --- | --- | --- | --- |
| `examples` | `true` | bool | show Jitendex's example sentences |
| `forms` | `true` | bool | show the forms table |
| `furigana` | `true` | bool | readings over each kanji of the headword instead of above the whole word |
| `pitch` | `true` | bool | pitch accent from installed pitch dictionaries |
| `textSize` | `100` | 50–200 | percent; scales the whole popup |
| `width` | `"normal"` | `narrow`, `normal`, `wide` | 0.8×, 1×, 1.3× |
| `maxHeight` | `60` | 20–95 | percent of the screen (or window) before it scrolls |
| `entries` | `10` | 1–10 | words listed at most |

Parts that are off are left out of the lookup answer (`trimForDisplay`), and a change sends a `dict-settings` event so the
page drops its cached lookups.

### `dicts`

`[{ "id": "<zip name>", "enabled": true }]`, first shown first. A zip in `dict/` that isn't listed is on and comes last. A
dictionary that is off isn't loaded at all.

### `anki`

| Key | Default | Meaning |
| --- | --- | --- |
| `url` | `http://127.0.0.1:8765` | AnkiConnect |
| `deck`, `model` | `""` | the deck and note type cards go to |
| `fields` | `{}` | note field → template (`"{expression}"`, `"{glossary}"`…; [anki.md](anki.md)) |
| `tags` | `["firefly"]` | tags on every card; the backfill only touches notes with all of them |
| `allowDuplicates` | `false` | add a word that is already in the deck |
| `compactGlossaries` | `false` | `{glossary…}`: a row's several glosses on one line, separated by ` \| ` ([anki.md](anki.md#the-yomitan-glossary-glossaryts)) |

Anki counts as configured (`ankiConfigured`) once a deck, a note type and at least one field template are set.

### `describe`

| Key | Default | Meaning |
| --- | --- | --- |
| `model` | `claude-opus-5-5` | the model asked (a key is checked against it) |
| `effort` | `low` | `low`, `medium`, `high`, `xhigh`, `max` |
| `maxTokens` | `4000` | the answer's limit; a cut-off answer ends in "…(cut off)" |
| `prompt` | "Describe what is happening in this video game scene for a Japanese learner." | the text of the last read is appended |

The API key is **not** here: it is in `data/anthropic-key` ([server.md](server.md#scene-description-describe)).

## Renaming a key

There is no migration step: an old name left in `config.json` is ignored (`updateConfig` keeps it in the file, harmlessly)
and the setting starts from its default. Rename a key only when it is worth that, and say so in the release notes.

## The rest of the data folder

| Path | Written by | What |
| --- | --- | --- |
| `data/lookups.json` | `LookupStore` | the lookup history: a list of `LookupItem` |
| `data/anthropic-key` | `ApiKeyStore` | the Claude API key saved in Settings |
| `dict/<name>.zip` | uploads, downloads | installed dictionaries (the id is the zip's name) |
| `dict/.cache/<name>/` | the build worker | each dictionary's cache ([dictionary.md](dictionary.md#the-cache)) |
| `logs/firefly.log`, `firefly.1.log` | the tray launcher | the server's output (packaged app), and the previous run's |
| `logs/tray-tip-shown` | the tray launcher | marks that the "still running in the tray" tip was shown once |
| `window.txt` | the app window | `x y width height maximized` of the restored window |
| `webview/` | WebView2 | the window's browser profile (camera permission, `localStorage`) |

The page also keeps a few things in `localStorage` (in the WebView2 profile, or Edge's for `npm start`), through `store` in
`src/web/lib/util.ts`: `theme` (so the first paint, before the server answers, has the right colours), each capture card's
region (`region:<sourceId>`), whether Auto-read is on (`autoOcr:camera`) and the tab capture-card mode last showed (`tab`).
