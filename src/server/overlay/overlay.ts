// Runs the native/overlay/ helper (compiled with Windows' own csc.exe): transparent click-through hover overlay over the desktop,
// plus global hotkeys and screen capture. Talks JSON lines over stdin/stdout, like OcrWorker.
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AnkiCardRequest, FreeCursorMode, Hotkeys, ThemeMode } from '../../shared/api.ts';
import { ankiConfigured, type Anki } from '../anki/anki.ts';
import type { Config } from '../config.ts';
import { describeScene } from '../describe/describe.ts';
import type { Dictionary } from '../dictionary/dictionary.ts';
import { mergeByHeadword } from '../dictionary/merge.ts';
import type { Events } from '../events.ts';
import type { LookupStore } from '../lookups/store.ts';
import type { OcrEngine } from '../ocr/engine.ts';

type Msg = Record<string, unknown> & { type: string };

export interface OverlayDeps {
  root: string;
  config: Config;
  ocr: OcrEngine;
  dict: Dictionary;
  events: Events;
  lookups: LookupStore;
  anki: Anki;
}

export class Overlay {
  readonly #d: OverlayDeps;
  #proc: ChildProcessWithoutNullStreams | null = null;
  #lastText = '';
  #lastDictWarn = 0;

  constructor(deps: OverlayDeps) {
    this.#d = deps;
  }

  get running(): boolean { return this.#proc !== null; }

  /** Compile the helper if needed, then launch it. Throws with a readable message on failure. */
  start(): void {
    if (this.#proc) return;
    const exe = this.#build();
    const proc = spawn(exe, [], { windowsHide: true });
    this.#proc = proc;
    let buf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try { void this.#onMessage(JSON.parse(line) as Msg); } catch (e) { console.error('[overlay] bad message:', (e as Error).message); }
      }
    });
    proc.stderr.on('data', (d: Buffer) => console.error('[overlay stderr]', d.toString().trim()));
    proc.on('exit', (code) => {
      if (this.#proc === proc) this.#proc = null;
      console.log(`[overlay] stopped (${code})`);
      this.#d.events.emit({ type: 'overlay', running: false });
    });
    this.setHotkeys(this.#d.config.hotkeys);
    this.refreshAnki();
    this.setTheme(this.#d.config.theme);
    this.setFreeCursor(this.#d.config.freeCursor);
    this.setReadHeight(this.#d.config.readHeight);
    console.log('[overlay] started');
    this.#d.events.emit({ type: 'overlay', running: true });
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

  /** The popup follows the page's theme (light, dark, or auto = Windows' setting). */
  setTheme(mode: ThemeMode): void {
    this.#send({ type: 'theme', mode });
  }

  setReadHeight(px: number): void {
    this.#send({ type: 'readHeight', px });
  }

  setFreeCursor(mode: FreeCursorMode): void {
    this.#send({ type: 'freeCursor', mode });
  }

  /** Tell the helper whether its popup should show add-to-Anki buttons. */
  refreshAnki(): void {
    this.#send({ type: 'ankiConfig', enabled: ankiConfigured(this.#d.config.anki) });
  }

  #build(): string {
    const dir = path.join(this.#d.root, 'native', 'overlay');
    const sources = fs.readdirSync(dir).filter((f) => f.endsWith('.cs')).sort().map((f) => path.join(dir, f));
    const manifest = path.join(dir, 'Overlay.manifest');
    const exe = path.join(this.#d.root, 'bin', 'overlay.exe');
    const newest = Math.max(...[...sources, manifest].map((f) => fs.statSync(f).mtimeMs));
    if (fs.existsSync(exe) && fs.statSync(exe).mtimeMs >= newest) return exe;
    const csc = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    if (!fs.existsSync(csc)) throw new Error('csc.exe (.NET Framework 4) not found; cannot build the overlay helper');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    console.log(`[overlay] compiling native/overlay/ (${sources.length} files)…`);
    try {
      execFileSync(csc, [
        '/nologo', '/target:winexe', '/optimize+', `/out:${exe}`, `/win32manifest:${manifest}`,
        '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll', ...sources,
      ], { encoding: 'utf8' });
    } catch (e) {
      throw new Error(`overlay helper failed to compile: ${((e as { stdout?: string }).stdout ?? '').trim()}`, { cause: e });
    }
    return exe;
  }

  #send(msg: Msg): void {
    if (this.#proc?.stdin.writable) this.#proc.stdin.write(JSON.stringify(msg) + '\n');
  }

  async #onMessage(m: Msg): Promise<void> {
    const { ocr, dict, events, config, lookups, anki } = this.#d;
    switch (m.type) {
      case 'ocr': {
        const out = await ocr.recognize(String(m.img));
        if ('error' in out) { this.#send({ type: 'toast', msg: `OCR failed: ${out.error}` }); return; }
        console.log(`[overlay] ocr ${out.ms} ms (engine ${out.engineMs ?? '?'} ms), ${out.boxes.length} lines`);
        if (out.text) this.#lastText = out.text; // context for Describe
        if (!dict.loaded && Date.now() - this.#lastDictWarn > 60_000) {
          this.#lastDictWarn = Date.now();
          this.#send({ type: 'toast', msg: 'No dictionary installed: hover lookups are off. Add one in the Blueberry window.' });
        }
        this.#send({ type: 'boxes', scale: m.scale, seq: m.seq, lines: out.boxes.map((l) => ({ chars: l.chars })) });
        return;
      }
      case 'lookup': {
        const res = dict.lookup(String(m.q));
        // Same headword and reading in several dictionaries: one entry with a section per dictionary.
        this.#send({ type: 'lookupResult', id: m.id, length: res.length, entries: mergeByHeadword(lookups.annotate(res.entries)) });
        return;
      }
      case 'describe': {
        try {
          const out = await describeScene({ image: String(m.jpeg), mediaType: 'image/jpeg', context: this.#lastText }, config.describe);
          events.emit({ type: 'scene', text: out.text + (out.truncated ? '\n…(cut off)' : '') });
          this.#send({ type: 'toast', msg: 'Scene description is in the Blueberry window' });
        } catch (e) {
          this.#send({ type: 'toast', msg: `Describe failed: ${(e as Error).message}` });
        }
        return;
      }
      case 'ankiCheck': {
        // Which of the popup's words are already in Anki? (The helper marks those buttons as added.)
        try {
          const words = (m.items as { term: string; reading: string }[]).map((w) => ({ term: String(w.term), reading: String(w.reading) }));
          this.#send({ type: 'ankiChecked', id: m.id, canAdd: await anki.canAdd(words) });
        } catch { /* Anki closed: leave the buttons as they are */ }
        return;
      }
      case 'anki': {
        try {
          await anki.add(m.card as AnkiCardRequest);
          this.#send({ type: 'ankiResult', id: m.id, ok: true });
        } catch (e) {
          this.#send({ type: 'ankiResult', id: m.id, ok: false, error: (e as Error).message });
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
          this.#send({ type: 'seenCount', term: item.term, reading: item.reading, count: item.count }); // the open popup shows it
        }
        return;
      }
      case 'log':
        console.log('[overlay]', m.msg);
        return;
    }
  }
}
