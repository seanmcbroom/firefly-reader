<p align="center"><img src="docs/images/mark.svg" width="175" alt=""></p>
<h1 align="center">Firefly Reader</h1>
<p align="center">A popup dictionary for Japanese anywhere on your screen</p>

Firefly Reader (蛍) is an open-source popup dictionary for Windows. Hold <kbd>Alt</kbd>+<kbd>E</kbd>, point at a Japanese word anywhere on screen, and its dictionary entry appears next to it.

It does what [Yomitan](https://github.com/yomidevs/yomitan) does in a browser, but reads the screen with OCR, so it also works on text that can't be selected: games, videos, images, scanned PDFs. It is deliberately minimal: staying lightweight is the main design rule.

https://github.com/user-attachments/assets/b78ef0ff-aea2-4706-be93-6f6d67fa6d86

<p align="center">
  <img src="docs/images/popup-light.png" width="49%" alt="The popup for 食べたかった in the light theme">
  <img src="docs/images/popup-dark.png" width="49%" alt="The same popup in the dark theme">
</p>
<p align="center"><sub>食べたかった is found as 食べる (past ← want to), with example sentences.</sub></p>

## Features

- **Lookups anywhere:** one hotkey for every program, with nothing to set up per app. Conjugated words are found by their dictionary form, and holding the key over a popup looks up the words inside it.
- **Yomitan dictionaries:** it reads Yomitan's `.zip` files (word, kanji, frequency and pitch accent). Jitendex, KANJIDIC and Jiten's word frequencies can be downloaded on first start.
- **Anki cards:** the **+** on an entry adds the word, reading, meaning, sentence and a screenshot through AnkiConnect, using Yomitan-style field markers (`{expression}`, `{reading}`, `{furigana}`, `{glossary}`, `{sentence}`…).
- **Two text readers:** MeikiOCR, trained on game and desktop text, on the CPU or GPU; or the OCR built into Windows.
- **Games and consoles:** the cursor is freed in games that lock it, and a capture-card mode covers consoles.
- **Lookup history** that counts how often each word has come up.
- **Themes:** Light, Cocoa, Dark, Hanami, or Auto (follows Windows).

## Install

Windows 10 or 11 (64-bit). Get the latest version from [Releases](https://github.com/seanmcbroom/firefly-reader/releases/latest):

- **Installer** (`Firefly-<version>-setup.exe`) installs for your user only, with no admin rights needed.
- **Portable** (`Firefly-<version>-portable.zip`): unzip it anywhere and run `Firefly.exe`.

On first start, click **Download all** for the three free dictionaries (about 50 MB), or pick the ones you want: Jitendex (words), KANJIDIC (kanji) and Jiten (how common a word is). Closing the window leaves Firefly running in the tray, so the hotkeys keep working; right-click the tray icon to quit.

**Check for updates** is at the bottom of **Settings**. The installed version can update itself; the portable one opens the release page.

## Usage

**Desktop:** hold <kbd>Alt</kbd>+<kbd>E</kbd> and point at a word. The popup stays until you click somewhere else. Click a "See also" word to open it, and the **+** to send the word to Anki.

**Capture card:** select it from the list under the video, drag over the text region once, then press <kbd>Alt</kbd>+<kbd>Q</kbd> to read it (or <kbd>Alt</kbd>+<kbd>A</kbd> to read new text automatically as it appears). Look words up by pointing at the recognized text in the sidebar, or hold <kbd>Alt</kbd>+<kbd>E</kbd> over the video, in fullscreen too.

| Hotkey                                          | Does                                                       |
| ----------------------------------------------- | ---------------------------------------------------------- |
| <kbd>Alt</kbd>+<kbd>E</kbd>                     | Hold to read the screen and look up words                  |
| <kbd>Shift</kbd> or <kbd>Ctrl</kbd> (optional)  | Hold on its own to read in desktop apps, as in Yomitan     |
| <kbd>Alt</kbd>+<kbd>Q</kbd>                     | Read text (capture card)                                   |
| <kbd>Alt</kbd>+<kbd>A</kbd>                     | Auto-read on/off (capture card)                            |
| <kbd>Alt</kbd>+<kbd>R</kbd>                     | Pick the text region (capture card)                        |

Change them under **Hotkeys**. They can be mouse side buttons too, and hold to read can be a controller button.

<p align="center"><img src="docs/images/app.png" alt="The Firefly Reader window: the lookup history, and the entry for 約束"></p>

### Notes

- **What gets read:** on the desktop, only a strip through the cursor (**Settings > Hold to read > Desktop area**), which is much faster than the whole screen, so point at the text before pressing. Games are always read whole.
- **Shift or Ctrl as the hold key:** set under **Hotkeys > Hold to read in desktop apps**. It still types normally, and does nothing in games or in the apps listed under **Not in**.
- **Mouse and controller buttons:** the program in front gets the press too, so in a game pick one it doesn't use. A side button still goes back or forward in a browser.
- **Text reader:** MeikiOCR is the default. Windows' reader uses less memory (see [How it works](#how-it-works)).
- **Windows' reader needs the Japanese language feature:** if the status bar says it's missing, switch to MeikiOCR or run this in an admin PowerShell:
  ```powershell
  Add-WindowsCapability -Online -Name "Language.OCR~~~ja-JP~0.0.1.0"
  ```
- **Anki:** install the AnkiConnect add-on and keep Anki open. Under **Settings > Anki**, pick a deck and a note type, and give each field you want filled a template such as `{expression}`, `{glossary}` or `{sentence}`. The **+** shows up once one is set.
- **More dictionaries:** drop their `.zip` files into the **Dictionaries** panel. Each one that's on stays loaded (Jitendex adds about 90 MB), so turn off the ones you don't use. KANJIDIC and Jiten's frequencies add only about 3 MB together.
- **Fullscreen games:** use borderless or windowed mode rather than exclusive fullscreen.
- **Your data:** settings, history and dictionaries are in `%APPDATA%\Firefly`. Updating or uninstalling leaves them alone.

## How it works

While the key is held, a small native helper (C#) captures the screen and lays an invisible box over each character that was read. A local Node server (TypeScript) runs the OCR and the dictionary lookups, and the window is a plain web page in WebView2, which Windows already has. There is no Electron and no framework.

Everything is event driven: no polling and no background work while idle, so it can run next to a game. Only the text reader you choose is loaded, and the graphics card is used only if you set **Runs on: GPU**.

| Measured                                     | Result                                         |
| -------------------------------------------- | ---------------------------------------------- |
| CPU time while idle, over 30 seconds         | 0.000 s                                        |
| Memory, idle, no dictionary, MeikiOCR (CPU)  | about 250 MB                                   |
| Memory, idle, no dictionary, Windows' reader | about 155 MB (70 MB server, 80 MB OCR worker)  |
| Jitendex loaded                              | about 90 MB more (160 MB more while loading)   |
| Reading a 4-line screen, Windows' reader     | about 35 ms                                    |
| Reading a game screen, MeikiOCR              | about 250 ms on CPU, 75 ms on GPU              |
| Reading a desktop page, MeikiOCR             | about 0.58 s on CPU, 0.16 s on GPU             |

<sub>Measured on a Ryzen 5 1600 with a GTX 1070. MeikiOCR: the median over 15 game screenshots and 5 desktop pages (14-54 lines each), vertical text on.</sub>

[docs/](docs/README.md) goes through each part in detail.

## Building and contributing

Install [Node.js](https://nodejs.org) 24+, then run `npm ci` and `npm start`. From a checkout, Firefly keeps `config.json`, `data/` and `dict/` in the repo folder. `npm run package` builds the portable zip and, with [Inno Setup 6](https://jrsoftware.org/isinfo.php), the installer.

Issues and pull requests are welcome; [CONTRIBUTING](.github/CONTRIBUTING.md) explains how changes are made. Firefly is licensed under the [GPL-3.0](LICENSE).

## Credits

- [Jitendex](https://jitendex.org) by Stephen Kraus, CC BY-SA 4.0. It's downloaded on first start, not bundled.
- [JMdict](https://www.edrdg.org/jmdict/j_jmdict.html) by the [Electronic Dictionary Research and Development Group](https://www.edrdg.org) (EDRDG), CC BY-SA 4.0, the dictionary data Jitendex is built from.
- [KANJIDIC](https://www.edrdg.org/wiki/index.php/KANJIDIC_Project) by the EDRDG, CC BY-SA 4.0, packaged by [jmdict-yomitan](https://github.com/yomidevs/jmdict-yomitan), and [Jiten](https://jiten.moe)'s frequency list, CC BY-SA 4.0. Both are optional downloads, not bundled.
- [Tatoeba](https://tatoeba.org), CC BY 2.0 FR, the example sentences in Jitendex.
- [MeikiOCR](https://github.com/rtr46/meikiocr) by rtr46 (Apache-2.0): Firefly's text reader is a port of its pipeline. Its models are trained in [a fork of it](https://github.com/seanmcbroom/meikiocr), with rtr46's models as teachers, LGPL-3.0. They run with ONNX Runtime (MIT).
- [Yomitan](https://github.com/yomidevs/yomitan), GPL-3.0: Firefly reads its dictionary format and follows its Anki card fields and furigana splitting.
- Noto Serif JP, SIL Open Font License.
- Microsoft WebView2 SDK, BSD 3-clause.

The full list, with the app's version, is in Settings > Credits.
