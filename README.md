# Blueberry

A lightweight GameSentenceMiner-style tool for learning Japanese with console games on a capture card.

- Live preview of your capture card in a small Edge app window. No OBS or Electron needed.
- **PC games**: a transparent click-through overlay sits over the game. Press the OCR hotkey and every recognized character gets an invisible hover box exactly over the original text; hover for a popup dictionary (Yomitan format). The overlay is fully click-through, so clicks still reach the game. Global hotkeys work while the game is focused (use borderless-windowed, not exclusive fullscreen).
- **Capture card**: live preview in a small Edge window; OCR text shows in the side panel and is hoverable there.
- **Hotkeys are rebindable** (Keys button). Defaults: **Alt+Q** OCR, **Alt+W** describe the scene with Claude, **Alt+E** show/hide overlay, **Alt+R** pick the text region, **Alt+A** auto OCR on/off (re-reads the region by itself whenever its text changes).

Idle cost is close to zero. Nothing runs until you press a key.

## Setup

1. Install [Node.js](https://nodejs.org) 24+ and run `npm install`.
2. Make sure Windows has the Japanese OCR component. If the status bar says it's missing, run this in an **admin** PowerShell:
   ```powershell
   Add-WindowsCapability -Online -Name "Language.OCR~~~ja-JP~0.0.1.0"
   ```
3. Dictionary (optional): put one or more Yomitan dictionary `.zip` files (e.g. Jitendex, JMdict) in `./dict/`.
4. AI scene description (optional): set your Claude API key, then open a new terminal:
   ```powershell
   setx ANTHROPIC_API_KEY "sk-ant-..."
   ```
5. Run `npm start`. Add `-- --no-browser` if you don't want it to open the Edge window.

## Usage

1. Pick a source: **PC game (desktop overlay)** or your capture card.
2. PC game: press **Alt+R** and drag over the game's text box (saved in config.json), then press **Alt+Q** to OCR (or **Alt+A** for auto OCR) and hover the text in the game. The first run compiles `native/Overlay.cs` with the .NET Framework `csc.exe` that ships with Windows.
3. Capture card: drag a region on the video; each source remembers its own. Click OCR and hover the text in the side panel.
4. **Alt+W** (PC game) or the Describe button: scene description.

Settings (port, model, prompt) live in `config.json`.

## Development

| Command             | What it does                                       |
| ------------------- | -------------------------------------------------- |
| `npm start`         | Build the web client and start the server          |
| `npm run build`     | Compile `src/web` → `dist/`                        |
| `npm run typecheck` | Type-check server and web                          |
| `npm run lint`      | ESLint (typescript-eslint, type-aware)             |

The server is TypeScript run directly by Node's built-in type stripping, so it has no build step. The browser code is compiled by `tsc` to native ES modules, with no bundler.

```
config.json            user settings
scripts/ocr.ps1        persistent Windows OCR worker (stdin/stdout JSON lines)
static/                index.html, style.css
src/shared/api.ts      request/response types shared by server + web
src/server/            main, http routes, config, ocr worker, overlay launcher, events, zip + dictionary, Claude describe
native/Overlay.cs      desktop overlay helper (hotkeys, capture, hover layer, popup), built to bin/
src/web/               main wiring, capture (camera/desktop), region select, text panels, popup
```

## Notes

- Some capture cards can only be opened by one app at a time. If the device won't open, close OBS or use OBS's Virtual Camera as the source.
- PC-game hotkeys are global; capture-card mode uses page-level keys that only work while the Blueberry window is focused.
- The first start with a large dictionary builds a cache in `dict/.cache/` (about 12 s for Jitendex); later starts take about 2 s.
