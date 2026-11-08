// Capture-card actions: read the text region (by hand or auto-read) and describe the scene.
import { isError, type DescribeRequest, type DescribeResponse, type OcrResponse } from '../../shared/api.ts';
import { AutoOcr } from '../capture/auto-ocr.ts';
import { DESKTOP_SOURCE, canvasToBlob, type Capture } from '../capture/capture.ts';
import type { RegionSelector } from '../capture/region.ts';
import type { VideoTextLayer } from '../capture/video-text.ts';
import { errorMessage, flash, getJson, store } from '../lib/util.ts';
import type { History } from '../panes/lines.ts';
import type { ScenePanel } from '../panes/scene.ts';
import type { DictionaryPopup } from '../text/popup.ts';
import type { StatusBar } from './status.ts';

/** Auto OCR upscales short text less than a manual OCR (240 px): OCR time grows with pixel count, and lag matters more. */
const AUTO_MIN_HEIGHT = 160;

const inFullscreen = (): boolean => document.body.classList.contains('fs');

export interface ReaderDeps {
  video: HTMLVideoElement;
  capture: Capture;
  regions: RegionSelector;
  history: History;
  scene: ScenePanel;
  videoText: VideoTextLayer;
  popup: DictionaryPopup;
  status: StatusBar;
  buttons: { ocr: HTMLButtonElement; describe: HTMLButtonElement; auto: HTMLButtonElement };
}

export class Reader {
  readonly auto: AutoOcr;
  readonly #d: ReaderDeps;
  #busyOcr = false;
  #busyDescribe = false;
  #lastFrame: HTMLCanvasElement | null = null;
  #autoPref = store.get<boolean>('autoOcr:camera', false);

  constructor(deps: ReaderDeps) {
    this.#d = deps;
    const { video, capture, regions, videoText, popup } = deps;
    this.auto = new AutoOcr(video, {
      region: () => regions.region,
      thumbnail: (r) => capture.thumbnail(r),
      onChanging: () => { videoText.clear(); popup.hide(); },
      onSettled: () => this.read(true),
    });
    /** Card screenshots exist for text read from the video (not for old lines in the Lines pane). */
    popup.screenshot = (block) => (block.closest('#video-text') && this.#lastFrame ? this.#lastFrame.toDataURL('image/jpeg', 0.82).split(',')[1] : undefined);
  }

  /** Read the saved region. `quiet` (auto OCR) skips the "no text" / "same text" messages and the busy button state. */
  async read(quiet = false): Promise<void> {
    if (this.#busyOcr) return;
    const { capture, regions, videoText, history, status, buttons } = this.#d;
    const region = regions.region;
    if (!region) {
      if (!quiet) flash(inFullscreen() ? 'Mark the text region first (leave fullscreen with Esc)' : 'Drag on the video to mark the text region first');
      return;
    }
    this.#busyOcr = true;
    if (!quiet) buttons.ocr.disabled = true;
    const generation = this.auto.generation;
    try {
      const t0 = performance.now();
      const canvas = capture.grab({ crop: region, minHeight: quiet ? AUTO_MIN_HEIGHT : 240, maxLong: status.maxDim });
      if (capture.source !== DESKTOP_SOURCE) this.#lastFrame = capture.grab({ maxLong: 1280 }); // the card screenshot: the frame the text was read from
      const png = await canvasToBlob(canvas, 'image/png');
      const t1 = performance.now();
      const out = await getJson<OcrResponse>('/api/ocr', { method: 'POST', body: png, headers: { 'Content-Type': 'image/png' } });
      const t2 = performance.now();
      if (isError(out)) throw new Error(out.error);
      // The text moved on (or the region changed) while we were reading: drop this result, the next settle reads again.
      if (quiet && (generation !== this.auto.generation || regions.region !== region)) return;
      if (capture.source !== DESKTOP_SOURCE) videoText.show(out, region); // hover the text right on the video
      const timing = `${Math.round(t1 - t0)} ms capture · ${out.engineMs ?? '?'} ms OCR · ${Math.round(t2 - t0)} ms total`;
      if (!out.text) { if (!quiet) flash('No text found'); }
      else if (out.text === history.lastText) { if (!quiet) flash('Same line as before'); }
      else history.add(out.text, timing);
    } catch (e) {
      flash(errorMessage(e), true);
    } finally {
      this.#busyOcr = false;
      buttons.ocr.disabled = false;
    }
  }

  async describe(): Promise<void> {
    if (this.#busyDescribe) return;
    const { capture, scene, history, buttons } = this.#d;
    this.#busyDescribe = true;
    buttons.describe.disabled = true;
    scene.loading();
    try {
      const dataUrl = capture.grab({ maxLong: 1568 }).toDataURL('image/jpeg', 0.85);
      const body: DescribeRequest = { image: dataUrl.split(',')[1] ?? '', mediaType: 'image/jpeg', context: history.lastText };
      const out = await getJson<DescribeResponse>('/api/describe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (isError(out)) throw new Error(out.error);
      scene.show(out.text + (out.truncated ? '\n…(cut off)' : ''));
    } catch (e) {
      scene.error(errorMessage(e));
    } finally {
      this.#busyDescribe = false;
      buttons.describe.disabled = false;
    }
  }

  /** Auto OCR runs only for a capture card; the desktop overlay has its own. */
  syncAuto(): void {
    const { capture, buttons } = this.#d;
    buttons.auto.classList.toggle('on', this.#autoPref);
    buttons.auto.setAttribute('aria-checked', String(this.#autoPref));
    this.auto.setActive(this.#autoPref && capture.source !== null && capture.source !== DESKTOP_SOURCE);
  }

  toggleAuto(): void {
    this.#autoPref = !this.#autoPref;
    store.set('autoOcr:camera', this.#autoPref);
    this.syncAuto();
    flash(this.#autoPref ? (this.#d.regions.region ? 'Auto-read on' : 'Auto-read on. Mark the text region first.') : 'Auto-read off');
  }
}
