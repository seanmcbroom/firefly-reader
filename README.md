<p align="center"><img src="docs/mark.svg" width="72" alt=""></p>
<h1 align="center">Yomiberry</h1>
<p align="center"><b>Look up any Japanese word on your screen.</b></p>

Yomiberry is a popup dictionary for your whole PC. Hold <kbd>Alt</kbd>+<kbd>E</kbd>, point at a word in a game, a video, a PDF or any app, and its dictionary entry pops up right beside it. It reads the screen with OCR, so it works anywhere you can see Japanese, even when the text is only pixels.

<!-- Demo clip (record later): hold Alt+E over a game and move across a line of text, the popup following the mouse.
<p align="center"><img src="docs/demo.gif" alt="Holding Alt+E over a game and pointing at words"></p>
-->

<p align="center">
  <img src="docs/popup-light.png" width="49%" alt="The popup for 食べたかった in the light theme">
  <img src="docs/popup-dark.png" width="49%" alt="The same popup in the dark theme">
</p>
<p align="center"><sub>食べたかった is found as 食べる (past ← want to), with example sentences.</sub></p>

## What it does

- **Works on anything on screen:** games, visual novels, videos, streams, PDFs, images, apps. No copying text, no browser needed.
- **A full dictionary:** Jitendex, a free Japanese–English dictionary, downloads on first start, with grouped senses, notes, example sentences and other spellings. Conjugated words are found too. You can add more dictionaries, bilingual or Japanese–Japanese, and choose their order.
- **One-click Anki cards:** the **+** on an entry adds a card with the word, its reading and meaning, the sentence you found it in and a screenshot.
- **A lookup history** of every word you looked up, and how often.
- **Made to run beside games:** nothing runs until you press the key. There are two text readers: Windows' own, and MeikiOCR, trained on game text (CPU or GPU). Yomiberry can free the mouse in games that lock it, and reads console games through a capture card.
- **Scene descriptions** (optional): press <kbd>Alt</kbd>+<kbd>W</kbd> and Claude describes what's on screen, with your own API key.
- Light and dark themes.

<!-- Screenshot (record later): the popup over a video or stream with Japanese subtitles.
<p align="center"><img src="docs/video.png" alt="Looking up a word in a video's subtitles"></p>
-->

## Install

Windows 10 or 11 (64-bit). Download the latest version from [Releases](https://github.com/seanmcbroom/blueberry/releases/latest):

- **Installer** (`Yomiberry-<version>-setup.exe`) installs for your user only, with no admin rights needed.
- **Portable** (`Yomiberry-<version>-portable.zip`): unzip it anywhere and run `Yomiberry.exe`.

On first start, click **Download Jitendex** (about 40 MB). Yomiberry lives in the tray: closing its window keeps the hotkeys working. Right-click the blueberry to quit.

## Use it

**On your screen:** hold <kbd>Alt</kbd>+<kbd>E</kbd> and point at a word. The popup stays until you click somewhere else. Click a "See also" word to open it, and the **+** to send the word to Anki.

**Capture card (consoles):** pick it from the list under the video, drag over the text box once, then press <kbd>Alt</kbd>+<kbd>Q</kbd> to read it (or <kbd>Alt</kbd>+<kbd>A</kbd> to read new text as it appears). The text shows beside the video. Point at it to look words up.

| Hotkey                      | Does                                       |
| --------------------------- | ------------------------------------------ |
| <kbd>Alt</kbd>+<kbd>E</kbd> | Hold to read the screen and look up words  |
| <kbd>Alt</kbd>+<kbd>W</kbd> | Describe the scene                         |
| <kbd>Alt</kbd>+<kbd>Q</kbd> | Read text (capture card)                   |
| <kbd>Alt</kbd>+<kbd>A</kbd> | Auto-read on/off (capture card)            |
| <kbd>Alt</kbd>+<kbd>R</kbd> | Pick the text region (capture card)        |

Change them under **Hotkeys**.

<p align="center"><img src="docs/app.png" alt="The Yomiberry window with the lookup history"></p>

<!-- Screenshot (record later): a card Yomiberry added, open in Anki.
<p align="center"><img src="docs/anki.png" alt="A card made with Yomiberry, in Anki"></p>
-->

### Tips

- **Faster reads:** under **Settings > Hold to read > Area**, a strip at the cursor is much quicker than the whole screen.
- **Text reader:** MeikiOCR reads game text best. **Runs on: GPU** is faster but shares your graphics card with the game.
- **Windows' reader needs Japanese:** if the status bar says it's missing, switch to MeikiOCR or run this in an admin PowerShell:
  ```powershell
  Add-WindowsCapability -Online -Name "Language.OCR~~~ja-JP~0.0.1.0"
  ```
- **Anki:** install the AnkiConnect add-on, then pick a deck and note type under **Settings > Anki**.
- **Games:** use borderless or windowed mode rather than exclusive fullscreen.
- **More dictionaries:** drop their `.zip` files into the **Dictionaries** panel.
- Your settings, history and dictionaries live in `%APPDATA%\Yomiberry`. Upgrading or uninstalling leaves them alone, and that includes upgrading from Blueberry, its old name.

## Development

Install [Node.js](https://nodejs.org) 24+, then run `npm install` and `npm start`. Run from a checkout, Yomiberry keeps `config.json`, `data/` and `dict/` in the repo folder.

| Command             | What it does                                                                     |
| ------------------- | -------------------------------------------------------------------------------- |
| `npm start`         | Build the web client and start the server (`-- --no-browser` to skip the window) |
| `npm run build`     | Compile `src/web` into `dist/`                                                   |
| `npm run typecheck` | Type-check the server and the web client                                         |
| `npm run lint`      | ESLint (typescript-eslint, type-aware) with Prettier                             |
| `npm run package`   | Build the portable zip and, with [Inno Setup 6](https://jrsoftware.org/isinfo.php), the installer |

How it fits together, and how to check a change: [CLAUDE.md](CLAUDE.md).

## Credits

- [Jitendex](https://jitendex.org) by Stephen Kraus, CC BY-SA 4.0. It's downloaded on first start, not bundled.
- MeikiOCR models, LGPL-3.0.
- Noto Serif JP, SIL Open Font License.
