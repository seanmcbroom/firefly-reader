# OCR: reading text from the screen

`src/server/ocr/`. Two engines read Japanese text and return one box per character; `OcrManager` holds both and passes
reads to the one chosen in Settings > Text reader (`config.json` `ocrEngine`), switching live without a restart.

## Where images come from

- **Capture card** (the page): the text region is cropped from the `<video>`, upscaled so it is at least 240 px high (160 px
  for Auto-read, where speed matters more; never past the engine's `maxDim`), and sent as a PNG body to `POST /api/ocr`
  (`src/web/app/reader.ts`, `capture/capture.ts`).
- **Desktop mode** (the helper): the screen under the cursor (in a game), or on the desktop a `readHeight` strip through it
  (plus a column with vertical text on: [desktop-mode.md](desktop-mode.md#the-read-area)), is written as raw 8-bit gray to
  `%TEMP%\firefly-<pid>-<n>.gray`, one file per part, and announced with `{type:"ocr", seq, frames}`. `overlay.ts` reads each
  (only files named like that, then deletes it) into a `Raster` (`image.ts` `grayRaster`): a quarter of the bytes of a
  colour frame. A two-part read is recognized one part after the other.

`image.ts` has no dependencies: `decodePng` (8-bit RGB/RGBA, through the built-in zlib) for MeikiOCR, and `encodeGrayBmp`,
which turns a gray raster into an 8-bit palette BMP for the Windows worker.

## The engine interface (`engine.ts`)

```ts
interface OcrEngine {
  ready: boolean; error: string | null; maxDim: number;
  onChange: (() => void) | null;          // ready or error changed
  start(): void; stop(): void;
  recognize(image: Buffer | Raster, signal?: AbortSignal): Promise<OcrResult | ErrorResponse>;
}
```

A result (`OcrResult` in `api.ts`) is the text (lines joined by `\n`), `boxes` (per line, per character: `{ c, x, y, w, h }`
in pixels of the submitted image), the image size, `ms` and, when known, `engineMs`. Errors are values, not throws; a read
stopped through its signal answers `{ error: CANCELLED }`.

## OcrManager (`manager.ts`)

Looks like an engine itself, so the rest of the server just calls `ocr.recognize(...)`.

- `use(engine)` stops the old engine (freeing its memory: MeikiOCR's models, the worker process) and starts the new one.
- `useDevice(device)` moves MeikiOCR between CPU and GPU (now, if it is the engine in use).
- `onChange` fires when the engine changes or the one in use becomes ready or fails; `main.ts` turns that into the `ocr`
  event, so the page never polls for it. `status()` is what `/api/status` and the event carry.
- `meikiStatus()` says whether MeikiOCR can run: its runtime is installed and its models are there.

## Windows OCR (`windows.ts`, `native/ocr.ps1`)

The lighter alternative. Windows' own `Windows.Media.Ocr`, driven from one long-lived PowerShell 5.1 process
(`powershell -File native/ocr.ps1 <lang>`, started through `spawnJsonLines`). Idle, no dictionary: the server ~72 MB plus
the worker ~82 MB, against ~249 MB for the server with MeikiOCR loaded on the CPU (working sets, Ryzen 5 1600).

- **Protocol**: the worker's first line is its status: `{"ready":true,"lang","maxDim"}`, or `{"ready":false,"error"}` when
  the Windows language pack isn't installed. Then one base64 image (PNG or BMP) per line on stdin gets one JSON line back:
  `{width, height, lines:[{text, words:[{t,x,y,w,h}]}], engineMs}` or `{error}`. Answers are matched to requests **in order**
  (FIFO), per worker.
- **Clean-up on the server**: Windows puts spaces between Japanese characters; `cleanLine` removes spaces next to CJK
  characters (Latin spacing stays). `charBoxes` splits each word box evenly into per-character boxes and gives every box the
  line's full height, so the hover boxes are even.
- **Can't be stopped part way**: a request sent to the worker runs to the end, so this engine ignores the abort signal.
- **Crashes**: pending reads fail with "OCR worker crashed" and the worker restarts after 1 s. After 3 exits in a row within
  10 s of starting, it stops restarting and says so (`error`), instead of looping forever.
- Test it alone: pipe one base64 PNG per line into `powershell -File native/ocr.ps1 ja`.

## MeikiOCR (`meiki.ts`, `layout.ts`, `resample.ts`)

The default. [MeikiOCR](https://github.com/rtr46/meikiocr): a line detector plus a character recognizer for Japanese
screen text, run with `onnxruntime-node`. Better than Windows OCR on large outlined dialogue over busy backgrounds. Reads
horizontal text, and vertical text too when that is turned on ([below](#vertical-text-configjson-ocrvertical)).

- **Files**: `meiki.ts` loads and runs the models; `layout.ts` turns the detector's map into lines, pieces, reading order
  and characters; `resample.ts` scales pixels into the models' inputs. The last two are plain numbers, with unit tests.
- **Lazy**: `onnxruntime-node` is loaded only when MeikiOCR starts (`loadRuntime()`); the server runs without it, and
  Settings checks it is there without loading it (`meikiRuntimeInstalled()`: `require.resolve`).
- **Loaded with `require`, not `import()`**: Node keeps a failed `import()` of a CommonJS package and gives every later one
  the same error until a restart; a failed `require` is tried afresh. A load that fails (its native library couldn't be
  opened) logs the full error, shows "Could not load the MeikiOCR runtime: …", and **the next read tries again**
  (`#retryLoad`), so it recovers without a restart once the cause is gone. A load that fails with "not a valid Win32
  application" picked up Windows' own `onnxruntime.dll` stub: see
  [packaging.md](packaging.md#the-installer-installerfireflyiss-inno-setup-6).
- **Models** (LGPL-3.0, committed and packaged) in `models/meiki-desktop/` (~19 MB): trained in the meikiocr lab
  ([seanmcbroom/meikiocr](https://github.com/seanmcbroom/meikiocr)) with rtr46's own models as teachers. A segmentation
  detector (`detect.onnx`), a row reader (`recognize.onnx`, up to 960×32) and, for vertical text only, a column reader
  (`recognize-vertical.onnx`, 32 wide; `installed` asks for it only while vertical text is on). They can't be downloaded,
  so a missing file asks for a reinstall.
  - Against rtr46's models (the lab's
    [benchmark](https://github.com/seanmcbroom/meikiocr/blob/main/docs/benchmark.md), which has the details): everyday
    desktop pages, page error rate 0.145 → 0.071; game frames of three games, two never trained on, 0.267 → 0.185. The
    detector was fine-tuned on real game frames (it leaves HUD icons, counters and furigana alone, as rtr46's does), the
    row reader on 34 fonts, real game lines, Wikipedia-style citation marks and full lines of English. Taiko no Tatsujin's stylized song lists
    read worse (0.689 → 0.723).
- **A read**, queued one at a time:
  1. `#detect`: the whole image goes into the detector (below), and its text map becomes lines in image pixels, sorted
     top to bottom. With vertical text on, `layoutLines` then decides which are columns and puts them in reading order.
  2. `#readLines`: each line is cut into pieces of at most 40 characters' width (more are squeezed too thin), with
     half a line-height of overlap, and the pieces go through the recognizer in batches (`REC_BATCH`: 8 on the CPU, 32 on the
     GPU). `planBatches` groups pieces of about the same length: each is read at the narrowest of `REC_WIDTHS` (160, 320, 480,
     640, 960) that holds it, because text fills only 25-40% of 960 on real screens and a run's time grows with its width.
     This needs models exported with a dynamic input length. On the GPU a run costs ~8 ms however small it is
     (`REC_RUN_COST`), so there short pieces join longer ones when that saves a run. The abort signal is checked **between batches**: a released key stops the read and it answers `CANCELLED`.
     A piece scaled up (small text) is resampled bicubically (`resizeCubicInto`, OpenCV's INTER_CUBIC), one scaled down
     bilinearly (lab, mostly small text: line error rate 0.167 → 0.158).
  3. Characters with confidence ≥ 0.1 are kept. `lineChars` then drops any character overlapping a more confident one by
     more than 30% of its width (the same character read twice where pieces overlap), and gives every box the line's top
     and height, the same shape as the Windows engine's boxes.
- **The detector**: `detect.onnx` has a single output, a map of text "kernels". It takes the screen at up to 1600 on its
  long side (one under 960 is enlarged to 960; sides multiples of 32; area-averaged when shrunk), so small text on large
  screens stays readable, and it has no limit on lines. `linesFromTextMap` turns the map into lines: 4-connected regions
  above 0.3 whose mean is at least 0.7, cut into their rows where the rows of dense dialogue touch (`splitBands`: at a row
  whose summed probability is under 0.65 of the fullest row on each side), grown back by the 0.2 shrink the model was
  trained with. `mergeRowFragments` joins pieces of one line that faint or dithered glyphs broke apart (sharing 60% of
  their height, at most half a line height apart). Lab, 15 hand-labelled game screenshots: line error rate 0.496 → 0.247
  with the cut, the join and the 0.7 threshold. On the GPU it reads the same text as on the CPU. The file is the same detector
  as before, exported in a form the CPU runs about a quarter faster (lab, `training/det/export.py`).
- **Shrinking the screen** (`resizeAreaInto`): a color screen shrunk to no less than half, as 1080p and 1440p are, takes
  `shrinkALittle`, the same sums without inner loops: 1080p 49 → 34 ms, 1440p 62 → 40 ms, every value the same.
- **Warm-up**: the first inference is slow (setup; shader compiles on the GPU, for each input size), so at load time it
  runs the detector at a 1080p screen's size and one full batch of each recognizer at each of its input lengths. "Ready" is announced after that.
- **Buffers**: the detector's input and the region labels are kept between reads of the same size, not allocated anew.

### Vertical text (`config.json` `ocrVertical`)

Off by default (Settings > Text reader > Read vertical text), and then nothing changes: the third model isn't loaded and reads
are exactly as without the feature. Turned on, the models reload with it (warm-up took ~9 s on a GTX 1070's GPU):

- `layoutLines`: a line taller than it is wide is a **column**. A nearly square box (within 1.5×: one or two characters)
  takes the shape of the closest clearly shaped line of about the same text size (within 3 sizes), or is a row.
- `orderLines`: rows stay top to bottom, then left to right. Columns that overlap in height and stand at most 1.5 column
  widths apart form a block, read **right to left**; blocks are placed among the rows by their top-left corner. This order is
  what lets a lookup run on from the end of one column into the next.
- `planVerticalPieces`: a column is scaled to 32 wide. If it is then at most 320 high it is read whole; otherwise in segments
  of 320 (scaled) overlapping by 64, the last one ending at the column's bottom. The recognizer reads short inputs much better
  than long ones, so its inputs are 160 or 320 high (`VREC_HEIGHTS`). Rows are read first, then columns, each in `REC_BATCH` batches.
- A column's characters run along y: one starting in the padding below the column is dropped, the same 30% overlap rule
  removes doubles, and every box gets the **column's left and width** with the character's own top and height.
- The result marks a column with `vertical: true` (`OcrLine`), and its `chars` run top to bottom.

Lab, synthetic game-like screens with vertical lines (CPU): vertical character error rate 1.48 → 0.25 (it read columns
as rows before), horizontal lines unchanged, ~4 ms slower per read.

### CPU or GPU (`config.json` `ocrDevice`)

- **CPU** (default): 4 threads (`intraOpNumThreads`), so a read doesn't starve the game.
- **GPU**: ONNX Runtime's **WebGPU** provider (Dawn on Direct3D 12), which needs `dxcompiler.dll` beside `onnxruntime.dll`
  (the package keeps it). **Not DirectML**: with rtr46's models DirectML found no lines and misread characters, at every
  optimization level, so the package deletes `DirectML.dll`.
- A GPU that can't start (no D3D12 adapter, a missing DLL) loads on the CPU instead and reports why as `gpuFallback`
  (Settings shows it).
- A GPU run can't be cancelled, so one that takes over 15 s (60 s during warm-up) is taken as stuck: the read fails with "The
  GPU stopped responding: MeikiOCR moved to the CPU", and MeikiOCR reloads on the CPU. The stuck session isn't released (it
  may still be running).
- On the lab's 20 real screenshots (vertical text on, medians), GPU / CPU: a game screen 71 / 168 ms, a desktop page
  114 / 298 ms (before the faster detector file and `shrinkALittle`); about 1.4 GB of GPU memory. The models are about half of a GPU read; the rest is mostly the scaling in
  `resample.ts`.

## Testing OCR

See [development.md](development.md#ocr). A MeikiOCR change should give identical text and boxes before and after unless it
means to change them.
