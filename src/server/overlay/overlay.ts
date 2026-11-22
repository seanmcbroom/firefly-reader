// Runs the native/overlay/ helper (compiled with Windows' own csc.exe): transparent click-through hover overlay over the desktop,
// plus global hotkeys and screen capture. Talks JSON lines over stdin/stdout, like WindowsOcr.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  isError,
  type AnkiCardRequest,
  type DesktopKey,
  type DictSettings,
  type FreeCursorMode,
  type Hotkeys,
  type ThemeMode,
} from '../../shared/api.ts';
import { ankiConfigured, type Anki } from '../anki/anki.ts';
import type { Config } from '../config.ts';
import type { ApiKeyStore } from '../describe/api-key.ts';
import { describeScene } from '../describe/describe.ts';
import type { Dictionary } from '../dictionary/dictionary.ts';
import { trimForDisplay } from '../dictionary/jitendex.ts';
import { mergeByHeadword } from '../dictionary/merge.ts';
import type { Events } from '../events.ts';
import type { LookupStore } from '../lookups/store.ts';
import { CANCELLED, type OcrEngine } from '../ocr/engine.ts';
import { grayRaster, type Raster } from '../ocr/image.ts';
import { compileOverlay, csSources } from './compile.ts';

type Msg = Record<string, unknown> & { type: string };

/** The helper's frames: %TEMP%\hotaru-<pid>-<seq>.gray. Only files named like that are read (and then deleted). */
const FRAME_FILE = /^hotaru-\d+-\d+\.gray$/;

/** Read and delete a frame the helper wrote: w*h gray bytes, row by row from the top. */
async function readFrame(file: string, w: number, h: number): Promise<Raster> {
  if (!path.isAbsolute(file) || !FRAME_FILE.test(path.basename(file)))
    throw new Error('unexpected frame file');
  try {
    return grayRaster(w, h, await fs.promises.readFile(file));
  } finally {
    await fs.promises.rm(file, { force: true });
  }
}

/** How often, at most, a read reminds you that no dictionary is installed. */
const DICT_WARN_MS = 60_000;

interface OverlayDeps {
  root: string;
  config: Config;
  ocr: OcrEngine;
  dict: Dictionary;
  events: Events;
  lookups: LookupStore;
  anki: Anki;
  apiKey: ApiKeyStore;
}

export class Overlay {
  readonly #deps: OverlayDeps;
  #proc: ChildProcessWithoutNullStreams | null = null;
  #lastText = '';
  #lastDictWarn = 0;
  /** The read in flight: released before its boxes came back (ocrCancel), or replaced by a new read, it stops between batches. */
  #reading: { seq: unknown; stop: AbortController } | null = null;

  constructor(deps: OverlayDeps) {
    this.#deps = deps;
  }

  get running(): boolean {
    return this.#proc !== null;
  }

  /** Compile the helper if needed, then launch it. Throws with a readable message on failure. */
  start(): void {
    if (this.#proc) return;
    const exe = this.#build();
    const proc = spawn(exe, [], { windowsHide: true });
    this.#proc = proc;
    readline.createInterface({ input: proc.stdout }).on('line', raw => {
      const line = raw.trim();
      if (!line) return;
      let msg: Msg;
      try {
        msg = JSON.parse(line) as Msg;
      } catch (e) {
        console.error('[overlay] bad message:', (e as Error).message);
        return;
      }
      // A failing handler must not become an unhandled rejection, which would stop the server.
      this.#onMessage(msg).catch((e: unknown) =>
        console.error(`[overlay] ${msg.type} failed:`, (e as Error).message),
      );
    });
    proc.stderr.on('data', (d: Buffer) =>
      console.error('[overlay stderr]', d.toString().trim()),
    );
    proc.on('exit', code => {
      if (this.#proc === proc) this.#proc = null;
      console.log(`[overlay] stopped (${code})`);
      this.#deps.events.emit({ type: 'overlay', running: false });
    });
    this.setHotkeys(this.#deps.config.hotkeys);
    this.refreshAnki();
    this.setTheme(this.#deps.config.theme);
    this.setFreeCursor(this.#deps.config.freeCursor);
    this.setReadHeight(this.#deps.config.readHeight);
    this.setDesktopKey(
      this.#deps.config.desktopKey,
      this.#deps.config.desktopKeyIgnore,
    );
    this.setPopupStyle(this.#deps.config.dictionary);
    console.log('[overlay] started');
    this.#deps.events.emit({ type: 'overlay', running: true });
  }

  stop(): void {
    const proc = this.#proc;
    this.#proc = null;
    proc?.stdin.end(); // the helper exits when stdin closes
    setTimeout(() => proc?.kill(), 500).unref();
  }

  setHotkeys(hotkeys: Hotkeys): void {
    this.#send({ type: 'hotkeys', hotkeys });
  }

  /** The popup follows the page's theme (auto follows Windows' setting: Light or Dark). */
  setTheme(mode: ThemeMode): void {
    this.#send({ type: 'theme', mode });
  }

  setReadHeight(px: number): void {
    this.#send({ type: 'readHeight', px });
  }

  setFreeCursor(mode: FreeCursorMode): void {
    this.#send({ type: 'freeCursor', mode });
  }

  /** The desktop hold key (off, shift, ctrl) and the programs it does nothing in. */
  setDesktopKey(key: DesktopKey, ignore: string[]): void {
    this.#send({ type: 'desktopKey', key, ignore });
  }

  /** The popup's size: text size and max height in percent, width narrow / normal / wide (from the next lookup on). */
  setPopupStyle(s: DictSettings): void {
    this.#send({
      type: 'popupStyle',
      size: s.textSize,
      width: s.width,
      maxHeight: s.maxHeight,
    });
  }

  /** Tell the helper whether its popup should show add-to-Anki buttons. */
  refreshAnki(): void {
    this.#send({
      type: 'ankiConfig',
      enabled: ankiConfigured(this.#deps.config.anki),
    });
  }

  #build(): string {
    const dir = path.join(this.#deps.root, 'native', 'overlay');
    const exe = path.join(this.#deps.root, 'bin', 'overlay.exe');
    if (!fs.existsSync(dir)) return exe; // packaged: the helper ships prebuilt, without its sources
    const sources = csSources(dir);
    const newest = Math.max(
      ...[...sources, path.join(dir, 'Overlay.manifest')].map(
        f => fs.statSync(f).mtimeMs,
      ),
    );
    if (fs.existsSync(exe) && fs.statSync(exe).mtimeMs >= newest) return exe;
    console.log(
      `[overlay] compiling native/overlay/ (${sources.length} files)…`,
    );
    compileOverlay(dir, exe);
    return exe;
  }

  #send(msg: Msg): void {
    if (this.#proc?.stdin.writable)
      this.#proc.stdin.write(JSON.stringify(msg) + '\n');
  }

  async #onMessage(m: Msg): Promise<void> {
    const { ocr, dict, events, config, lookups, anki, apiKey } = this.#deps;
    switch (m.type) {
      case 'ocr': {
        let image: Raster;
        try {
          image = await readFrame(String(m.raw), Number(m.w), Number(m.h));
        } catch (e) {
          this.#send({
            type: 'toast',
            msg: `OCR failed: ${(e as Error).message}`,
          });
          return;
        }
        this.#reading?.stop.abort(); // a new press: the previous read is no longer wanted
        const reading = { seq: m.seq, stop: new AbortController() };
        this.#reading = reading;
        const out = await ocr.recognize(image, reading.stop.signal);
        if (this.#reading === reading) this.#reading = null;
        if (isError(out)) {
          if (out.error === CANCELLED)
            console.log(
              `[overlay] read ${String(m.seq)} stopped (released or replaced)`,
            );
          else this.#send({ type: 'toast', msg: `OCR failed: ${out.error}` });
          return;
        }
        console.log(
          `[overlay] ocr ${out.ms} ms (engine ${out.engineMs ?? '?'} ms), ${out.boxes.length} lines`,
        );
        if (out.text) this.#lastText = out.text; // context for Describe
        if (!dict.loaded && Date.now() - this.#lastDictWarn > DICT_WARN_MS) {
          this.#lastDictWarn = Date.now();
          this.#send({
            type: 'toast',
            msg: dict.installedCount
              ? 'Every dictionary is turned off: hover lookups find nothing. Turn one on in the Hotaru window.'
              : 'No dictionary installed: hover lookups are off. Download Jitendex in the Hotaru window.',
          });
        }
        this.#send({
          type: 'boxes',
          scale: m.scale,
          seq: m.seq,
          lines: out.boxes.map(l => ({ chars: l.chars })),
        });
        return;
      }
      case 'lookup': {
        // `exact` (with an optional `reading`) is a click on a cross-reference in the popup; `ref` is echoed back for it.
        const reading =
          typeof m.reading === 'string' && m.reading ? m.reading : undefined;
        const res = m.exact
          ? dict.lookupExact(String(m.q), reading)
          : dict.lookup(String(m.q));
        // Same headword and reading in several dictionaries: one entry with a section per dictionary, in the panel's order.
        const entries = mergeByHeadword(
          trimForDisplay(lookups.annotate(res.entries), config.dictionary),
        ).slice(0, config.dictionary.entries);
        this.#send({
          type: 'lookupResult',
          id: m.id,
          length: res.length,
          entries,
          ...(m.ref ? { ref: true } : {}),
        });
        return;
      }
      case 'describe': {
        try {
          const out = await describeScene(
            {
              image: String(m.jpeg),
              mediaType: 'image/jpeg',
              context: this.#lastText,
            },
            config.describe,
            apiKey,
          );
          events.emit({
            type: 'scene',
            text: out.text + (out.truncated ? '\n…(cut off)' : ''),
          });
          this.#send({
            type: 'toast',
            msg: 'Scene description is in the Hotaru window',
          });
        } catch (e) {
          this.#send({
            type: 'toast',
            msg: `Describe failed: ${(e as Error).message}`,
          });
        }
        return;
      }
      case 'ankiCheck': {
        // Which of the popup's words are already in Anki? (The helper marks those buttons as added.)
        try {
          const words = (m.items as { term: string; reading: string }[]).map(
            w => ({ term: String(w.term), reading: String(w.reading) }),
          );
          this.#send({
            type: 'ankiChecked',
            id: m.id,
            canAdd: await anki.canAdd(words),
          });
        } catch {
          /* Anki closed: leave the buttons as they are */
        }
        return;
      }
      case 'anki': {
        try {
          await anki.add(m.card as AnkiCardRequest);
          this.#send({ type: 'ankiResult', id: m.id, ok: true });
        } catch (e) {
          this.#send({
            type: 'ankiResult',
            id: m.id,
            ok: false,
            error: (e as Error).message,
          });
        }
        return;
      }
      case 'seen': {
        // The helper's popup stayed up long enough to count as a lookup.
        const item = lookups.record({
          term: typeof m.term === 'string' ? m.term : '',
          reading: typeof m.reading === 'string' ? m.reading : '',
          gloss: typeof m.gloss === 'string' ? m.gloss : '',
        });
        if (item) {
          console.log(`[overlay] counted ${item.term} (${item.count}×)`);
          events.emit({ type: 'lookup', item });
        }
        return;
      }
      case 'ocrCancel':
        // The key was released before the boxes came back: they would never be shown.
        if (this.#reading && this.#reading.seq === m.seq)
          this.#reading.stop.abort();
        return;
      case 'log':
        console.log('[overlay]', m.msg);
        return;
    }
  }
}
