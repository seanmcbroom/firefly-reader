# Look and feel: "the study desk"

The page and the native popups look like a study desk: paper and ink, a red pen for errors and marks, a highlighter for the
word you are on. `static/style.css` (the page), `src/web/app/theme.ts` (the theme button), `native/overlay/Theme.cs` (the
native palettes).

## Rules

- **Every colour is a token** (`--paper`, `--page`, `--ink`, `--red`, `--hl`…). Never write a colour or a radius in a rule.
- Corners at most 2px (`--r`). No pills, no blurred shadows: the shadow is a hard offset (`--shadow: 3px 3px 0 …`).
- Brick red (`--red`) marks errors; the highlighter (`--hl`) marks the hovered word and the newest line.
- Anything visible in both popups changes in `style.css` **and** `Theme.cs` together.
- **The popup's text sizes are a scale**: `--fs-xs` 10.5, `--fs-s` 12, `--fs-m` 13.5 (the body), `--fs-l` 15, `--fs-xl` 26 (the
  headword), plus `--fs-ruby` 9.5 (furigana over small text) and `--fs-glyph` 64 (the kanji view's character), set on `.popup`.
  The native popup's fonts use the same sizes (`FsXs`…`FsGlyph` in `PopupWindow.cs`). A new style picks one; it doesn't add a
  size. Glosses are `--ink`; an example sentence sits a step under its gloss (`--fs-m`, `--ink-2`).

## Themes

| Theme | Character |
| --- | --- |
| Light | white paper, graphite ink (the default, and Auto's light side) |
| Cocoa | latte paper, cocoa ink |
| Dark | "ink at night": warm near-black paper, no orange or brown |
| Hanami | cherry blossom pink, plum ink |
| Auto | Light or Dark, following Windows (`prefers-color-scheme`) |

- The theme button steps through `THEME_MODES` (`auto, light, cocoa, dark, hanami`, in `src/shared/api.ts`). Auto leaves
  `data-theme` off the `<html>` element; the others set it.
- The choice is kept in `localStorage` (an inline script in `index.html` applies it before first paint) **and** in
  `config.json` `theme` (`POST /api/theme`), so the native popup and the app window's first colour follow it.
- In CSS, `:root` holds the theme-independent tokens (tag chips, the video well, the video highlighter) and the Light set;
  each other theme is a `:root[data-theme="…"]` block. **The dark set exists twice**: `:root[data-theme="dark"]` and a copy
  under `@media (prefers-color-scheme: dark) { :root:not([data-theme]) … }` for Auto. Keep the two identical.
- Cocoa and Hanami share Light's sense-box colours (`--box-*`); only Dark has its own.

## The native mirror (`Theme.cs`)

`Palette.Light`, `Cocoa`, `Dark`, `Hanami` hold **the same values** as the CSS tokens (field names follow the tokens';
some groups say which in a comment). `Theme.Mode` is set from the server's `theme` message; `Theme.Current()` resolves `auto` from Windows'
`AppsUseLightTheme`. Kept in step by hand:

- the paper, ink, rule and highlighter colours, `Primary`/`OnPrimary` (the **+** under the mouse), `RedWash` (a failed **+**);
- `Tag*` (Jitendex's tag colours: the same in every theme, `--tag-*` and `--on-tag`);
- `Box*` (sense boxes), `Band` (between merged sections), `Thumb` (the scrollbar);
- `VtHl`/`VtHlWash`: the desktop hover layer's highlighter, the page's `--vt-hl`.

`Theme.cs` is also compiled into the tray launcher, whose window opens in `Theme.Current().Page` (`--page`).

## Contrast

After touching any colour token, re-run a contrast audit for every theme: **AA** for text (4.5:1, 3:1 for large text) and
**3:1** for borders and chips against what they sit on. Check both copies of the dark set.

## Fonts

- **Noto Serif JP** (SIL OFL) for headings, Japanese text and popup entries: `static/fonts/NotoSerifJP-subset.woff2`, a
  variable subset (weights 400–700), credited in the Credits sheet. **Segoe UI** (Windows' own) for the interface.
- GDI+ can load neither woff2 nor variable fonts, so the native popup uses two static TTFs made from the woff2:
  `NotoSerifJP-Regular.ttf` and `NotoSerifJP-Bold.ttf`, by `python scripts/make-popup-fonts.py` (needs `fonttools` and
  `brotli`). **Rerun it whenever the woff2 changes.** Regular is instanced at 500 (the page's weight for readings and
  examples; 400 reads too thin in GDI+) and Bold at 700; it drops the STAT table and rewrites the name tables so GDI+ sees one
  family. The popup falls back to Yu Mincho and Segoe UI when the files are missing.

## Name and mark

- The app bar shows the mark at 24 px and the name "Firefly Reader" in Noto Serif JP (`.brand`).
- **The mark**: a red book with 蛍 (firefly) debossed on its cover. It is the window, taskbar and tray icon, the app bar's
  mark and the README's picture.
  - `docs/images/mark.svg` is the drawing (256 px and the README); `docs/images/mark-small.svg` is the version for every
    size below 256 px (16 to 48, so the taskbar at any scaling) and the app bar. It keeps mark.svg's book (gradients,
    crease, sheen) without the blurred shadow and page lines, and fills more of the square. Its 蛍 is not the font's: the
    serifs and hooks smudge when small, so it is drawn by hand as simple round strokes on the 16 px grid (a whole pixel
    wide at 16, 32 and 48 px), debossed like mark.svg's but a little darker. The SVG's comment has the grid.
  - `powershell -File scripts/make-icon.ps1 [preview.png]` renders both with headless Edge into `static/icon.ico` (16, 24, 32,
    48 and 256 px) and copies mark-small.svg to `static/mark.svg`. Rerun it after changing either SVG.
  - The page's favicon (the taskbar icon of an `npm start` Edge window) is `/icon.ico?v=N` in `index.html`, and the app
    bar's mark `/mark.svg?v=N`: **bump `N` in both when the icon changes**, or Edge keeps showing the old one.
  - **No `--` inside SVG comments**: it is invalid XML and the file stops rendering.
- Naming: **Firefly Reader** in titles (window, `<title>`, installer, Start menu, About, release titles); **Firefly** in running
  text and everything behind the scenes (`Firefly.exe`, `%APPDATA%\Firefly`, the Run value, logs, temp files, the default Anki
  tag).
