<p align="center"><img src="docs/images/mark.svg" width="175" alt=""></p>
<h1 align="center">Firefly Reader</h1>
<p align="center"><b>Look up any Japanese word on your screen.</b></p>

Firefly Reader (蛍) is a popup dictionary for your whole Windows desktop. Hold <kbd>Alt</kbd>+<kbd>E</kbd>, point at a Japanese word anywhere on screen, and its entry pops up right beside it. It reads the screen with OCR, so it doesn't matter whether the text can be selected: a PDF, an image, a video, a chat app or a game all work the same.

https://github.com/user-attachments/assets/b78ef0ff-aea2-4706-be93-6f6d67fa6d86

<p align="center">
  <img src="docs/images/popup-light.png" width="49%" alt="The popup for 食べたかった in the light theme">
  <img src="docs/images/popup-dark.png" width="49%" alt="The same popup in the dark theme">
</p>
<p align="center"><sub>食べたかった is found as 食べる (past ← want to), with example sentences.</sub></p>

## What it does

Browser popup dictionaries are great until the Japanese isn't on a web page. Firefly brings the same point-and-read habit to the rest of your PC:

- **Any app:** PDF readers, video players, chat apps, emulators, remote desktops, games. There's one hotkey for all of them, with nothing to install per app.
- **Text that isn't text:** scans, screenshots, video frames, burned-in subtitles, game screens. If you can see it, you can look it up, without copying, text hookers or clipboard tricks.
- **A full dictionary:** Jitendex, a free Japanese–English dictionary, one click away on first start along with KANJIDIC (kanji) and Jiten's word frequencies, with grouped senses, notes, example sentences, other spellings and pitch accent (with a pitch dictionary). Conjugated words are found too.
- **The dictionaries you already have:** Firefly reads Yomitan's dictionary `.zip` files: word dictionaries, bilingual or Japanese–Japanese, and kanji, frequency and pitch-accent dictionaries. Put them in your order and turn them on or off.
- **Words inside the popup:** hold the key over a popup and point at its Japanese to look those words up too.
- **One-click Anki cards:** the **+** on an entry adds a card with the word, its reading and meaning, the sentence from the screen and a screenshot. The field markers you know (`{expression}`, `{reading}`, `{furigana}`, `{glossary}`, `{sentence}`…), so your note types keep working. `{glossary}` looks like the popup and follows its settings (with or without example sentences…); `{glossary-yomitan}` is Yomitan's layout.
- **A lookup history** that counts how often you've looked up each word, so the ones that keep coming back stand out.
- **Games and consoles too:** two text readers (MeikiOCR, trained on game and desktop text, on the CPU or GPU, and Windows' own), a free mouse in games that lock it, and a capture-card mode for console games.
- Five themes: Light, Cocoa, Dark, Hanami, and Auto (follows Windows).

## Light on your PC

Firefly is built to sit next to a 3D game without costing it frames:

- **Idle means idle.** There's no polling and no background work. With no key held, the app used 0.000 s of CPU over a 30-second sample.
- **No Electron.** The window is the Edge engine Windows already has, and the only thing added is about 0.9 MB of Microsoft's SDK DLLs.
- **Pay only for what you pick.** Only the text reader you choose is loaded (MeikiOCR by default; Windows' reader is the lighter one), and your graphics card is used only if you set **Runs on: GPU**.

| Measured                                     | Result                                         |
| -------------------------------------------- | ---------------------------------------------- |
| Memory, idle, no dictionary, MeikiOCR (CPU)  | about 250 MB                                   |
| Memory, idle, no dictionary, Windows' reader | about 155 MB (70 MB server, 80 MB OCR worker)  |
| Jitendex loaded                              | about 90 MB more (160 MB more while loading)   |
| Reading a 4-line screen, Windows' reader     | about 35 ms                                    |
| Reading a game screen, MeikiOCR              | about 250 ms on CPU, 75 ms on GPU              |
| Reading a desktop page, MeikiOCR             | about 0.58 s on CPU, 0.16 s on GPU             |

<sub>Measured on a Ryzen 5 1600 with a GTX 1070. MeikiOCR: the median over 15 game screenshots and 5 desktop pages (14-54 lines each), vertical text on.</sub>

## Install

Windows 10 or 11 (64-bit). Download the latest version from [Releases](https://github.com/seanmcbroom/firefly-reader/releases/latest):

- **Installer** (`Firefly-<version>-setup.exe`) installs for your user only, with no admin rights needed.
- **Portable** (`Firefly-<version>-portable.zip`): unzip it anywhere and run `Firefly.exe`.

On first start, click **Download all** for the three free dictionaries (about 50 MB), or pick the ones you want: Jitendex (words), KANJIDIC (kanji) and Jiten (how common a word is). Firefly lives in the tray: closing its window keeps the hotkeys working. Right-click its tray icon to quit.

## Use it

**On your screen:** hold <kbd>Alt</kbd>+<kbd>E</kbd> and point at a word. The popup stays until you click somewhere else. Click a "See also" word to open it, and the **+** to send the word to Anki.

**Capture card:** select it from the list under the video, drag over the text region once, then press <kbd>Alt</kbd>+<kbd>Q</kbd> to read it (or <kbd>Alt</kbd>+<kbd>A</kbd> to read new text automatically as it appears). Look words up by pointing at the recognized text in the sidebar, or hold <kbd>Alt</kbd>+<kbd>E</kbd> over the video, in fullscreen too.

| Hotkey                                          | Does                                                       |
| ----------------------------------------------- | ---------------------------------------------------------- |
| <kbd>Alt</kbd>+<kbd>E</kbd>                     | Hold to read the screen and look up words                  |
| <kbd>Shift</kbd> or <kbd>Ctrl</kbd> (optional)  | Hold on its own to read in desktop apps, as in Yomitan     |
| <kbd>Alt</kbd>+<kbd>Q</kbd>                     | Read text (capture card)                                   |
| <kbd>Alt</kbd>+<kbd>A</kbd>                     | Auto-read on/off (capture card)                            |
| <kbd>Alt</kbd>+<kbd>R</kbd>                     | Pick the text region (capture card)                        |

Change them under **Hotkeys**. They can be mouse side buttons too, and hold to read can be a controller button.

<p align="center"><img src="docs/images/app.png" alt="The Firefly Reader window with the lookup history"></p>

### Tips

- **Faster reads:** on the desktop, Firefly reads only a strip through the cursor (**Settings > Hold to read > Desktop area**), much quicker than the whole screen; point at the text before you press. Games are always read whole, and Firefly tells them apart by itself.
- **Shift on the desktop, like Yomitan:** **Hotkeys > Hold to read in desktop apps** adds the second hold key, <kbd>Shift</kbd> or <kbd>Ctrl</kbd> held on its own. It still types normally and does nothing in games (or in the apps you list under **Not in**), so it won't clash with a game's own Shift.
- **A mouse or controller button as the hold key:** the program in front gets the press too, so in a game pick one it doesn't use. A side button still goes back or forward in a browser.
- **Updating:** **Check for updates** is at the bottom of **Settings**. The installed app updates itself and restarts.
- **Text reader:** MeikiOCR is the default: it reads game fonts, web pages, documents and small text, and **Runs on: GPU** makes it faster but shares your graphics card. Windows' reader uses less memory (see [Light on your PC](#light-on-your-pc)).
- **Windows' reader needs Japanese:** if the status bar says it's missing, switch to MeikiOCR or run this in an admin PowerShell:
  ```powershell
  Add-WindowsCapability -Online -Name "Language.OCR~~~ja-JP~0.0.1.0"
  ```
- **Anki:** install the AnkiConnect add-on and keep Anki open. Under **Settings > Anki**, pick a deck and a note type, and give each field you want filled a template such as `{expression}`, `{glossary}` or `{sentence}`. The **+** shows up once one is set.
- **More dictionaries:** drop their `.zip` files into the **Dictionaries** panel. Each one that's on stays loaded (Jitendex adds about 90 MB), so turn off the ones you don't use. KANJIDIC and Jiten's frequencies add only about 3 MB together.
- **Fullscreen games:** use borderless or windowed mode rather than exclusive fullscreen.
- Your settings, history and dictionaries live in `%APPDATA%\Firefly`. Upgrading or uninstalling leaves them alone.

## Build from source

Install [Node.js](https://nodejs.org) 24+, then `npm ci` and `npm start`. From a checkout, Firefly keeps `config.json`, `data/` and `dict/` in the repo folder. `npm run package` builds the portable zip and, with [Inno Setup 6](https://jrsoftware.org/isinfo.php), the installer.

How it all fits together is in [docs/](docs/README.md); how to contribute is in [CONTRIBUTING](.github/CONTRIBUTING.md).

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
