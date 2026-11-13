// Runs the native/overlay/ helper (compiled with Windows' own csc.exe): transparent click-through hover overlay over the desktop,
// plus global hotkeys and screen capture. Talks JSON lines over stdin/stdout, like WindowsOcr.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  isError,
  type AnkiCardRequest,
  type DictSettings,
  type FreeCursorMode,
  type Hotkeys,
  type ThemeMode,
} from '../../shared/api.ts';
import { ankiState, type Anki } from '../anki/anki.ts';
import type { Config } from '../config.ts';
import type { Dictionary } from '../dictionary/dictionary.ts';
import { trimForDisplay } from '../dictionary/jitendex.ts';
import { mergeByHeadword } from '../dictionary/merge.ts';
import type { Events } from '../events.ts';
import type { LookupStore } from '../lookups/store.ts';
import { CANCELLED, type OcrEngine } from '../ocr/engine.ts';
import type { Raster } from '../ocr/image.ts';
import type { Tutor } from '../tutor/tutor.ts';
import { compileOverlay, csSources } from './compile.ts';
import { readClip, readFrame } from './helper-files.ts';

type Msg = Record<string, unknown> & { type: string };

/** How often, at most, a read reminds you that no dictionary is installed. */
const DICT_WARN_MS = 60_000;
/** The texts of the latest reads kept for the tutor's questions (the settings send up to this many). */
const RECENT_READS = 10;

interface OverlayDeps {
  root: string;
  config: Config;
  ocr: OcrEngine;
  dict: Dictionary;
  events: Events;
  lookups: LookupStore;
  anki: Anki;
  tutor: Tutor;
}

export class Overlay {
  readonly #deps: OverlayDeps;
  #proc: ChildProcessWithoutNullStreams | null = null;
  /** What the latest reads found, oldest first, each text once: the lines a tutor question sends. */
  #recent: string[] = [];
  #lastDictWarn = 0;
  /** The helper's latest tutor question (its seq) and the answer it got. */
  #tutorAsked: { seq: unknown; id: number } | null = null;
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
    this.setTutor(); // and the hotkeys
    this.refreshAnki();
    this.setTheme(this.#deps.config.theme);
    this.setFreeCursor(this.#deps.config.freeCursor);
    this.setReadHeight(this.#deps.config.readHeight);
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

  /** The global hotkeys. The tutor key is left out ("") while tutor mode is off, so games keep it. */
  setHotkeys(hotkeys: Hotkeys): void {
    this.#send({
      type: 'hotkeys',
      hotkeys: this.#deps.tutor.on ? hotkeys : { ...hotkeys, describe: '' },
    });
  }

  /** Tutor mode on or off (and whether a question sends the screen): the helper's tutor key goes with it. */
  setTutor(): void {
    const { on, screenshot } = this.#deps.tutor.state();
    this.#send({ type: 'tutorConfig', enabled: on, screenshot });
    this.setHotkeys(this.#deps.config.hotkeys);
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

  /** The popup's size: text size and max height in percent, width narrow / normal / wide (from the next lookup on). */
  setPopupStyle(s: DictSettings): void {
    this.#send({
      type: 'popupStyle',
      size: s.textSize,
      width: s.width,
      maxHeight: s.maxHeight,
    });
  }

  /** Tell the helper whether its popup should show add-to-Anki buttons, and whether to keep what you hear for clips. */
  refreshAnki(): void {
    const { configured, clip } = ankiState(this.#deps.config.anki);
    this.#send({ type: 'ankiConfig', enabled: configured, clip });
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
    const { ocr, dict, events, config, lookups, anki, tutor } = this.#deps;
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
        if (out.text) {
          // Context for the tutor: the same screen read again moves to the end instead of counting twice.
          this.#recent = [
            ...this.#recent.filter(t => t !== out.text),
            out.text,
          ].slice(-RECENT_READS);
        }
        if (!dict.loaded && Date.now() - this.#lastDictWarn > DICT_WARN_MS) {
          this.#lastDictWarn = Date.now();
          this.#send({
            type: 'toast',
            msg: dict.installedCount
              ? 'Every dictionary is turned off: hover lookups find nothing. Turn one on in the Yomiberry window.'
              : 'No dictionary installed: hover lookups are off. Download Jitendex in the Yomiberry window.',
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
      case 'tutor': {
        // The tutor key: the answer streams to the helper's panel (and, as for every answer, to the page's Tutor tab).
        const seq = m.seq;
        const answer = tutor.ask(
          {
            image: typeof m.jpeg === 'string' ? m.jpeg : undefined,
            lines: this.#recent,
          },
          a => {
            const error =
              a.error ??
              (a.stopped
                ? 'Stopped: another question was asked meanwhile.'
                : '');
            this.#send({
              type: 'tutorText',
              seq,
              title: a.prompt,
              text: a.text,
              done: a.done,
              ...(error ? { error } : {}),
            });
          },
        );
        this.#tutorAsked = { seq, id: answer.id };
        return;
      }
      case 'tutorClose': {
        // The panel was closed before the answer was finished: stop it.
        const asked = this.#tutorAsked;
        if (asked && asked.seq === m.seq) tutor.cancel(asked.id);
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
          const card = m.card as AnkiCardRequest;
          // The game's audio for the line, when a field uses {sentence-audio}: {raw} is a temp file of samples.
          const clip = m.clip as { raw?: unknown } | undefined;
          if (typeof clip?.raw === 'string')
            try {
              card.audio = await readClip(clip.raw);
            } catch (e) {
              console.error('[overlay] clip:', (e as Error).message);
            }
          const { warning } = await anki.add(card);
          this.#send({
            type: 'ankiResult',
            id: m.id,
            ok: true,
            ...(warning ? { warning } : {}),
          });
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
