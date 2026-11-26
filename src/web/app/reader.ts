// Capture-card actions: read the text region (by hand or auto-read) and describe the scene.
import {
  errorMessage,
  type DescribeRequest,
  type DescribeResult,
  type ErrorResponse,
  type OcrResult,
} from '../../shared/api.ts';
import { AutoOcr } from '../capture/auto-ocr.ts';
import {
  DESKTOP_SOURCE,
  canvasToBlob,
  type Capture,
} from '../capture/capture.ts';
import type { RegionSelector } from '../capture/region.ts';
import type { VideoTextLayer } from '../capture/video-text.ts';
import { flash, getJson, ok, postJson, store } from '../lib/util.ts';
import type { History } from '../panes/lines.ts';
import type { ScenePanel } from '../panes/scene.ts';
import type { DictionaryPopup } from '../text/popup.ts';
import type { StatusBar } from './status.ts';

/** A manual read upscales short crops to at least this height, which helps OCR with small text. */
const MANUAL_MIN_HEIGHT = 240;
/** Auto OCR upscales less: OCR time grows with pixel count, and lag matters more. */
const AUTO_MIN_HEIGHT = 160;
/** Long side of the frame kept for an Anki card's screenshot, and its JPEG quality. */
const CARD_FRAME_LONG = 1280;
const CARD_JPEG_QUALITY = 0.82;
/** Long side of the frame sent to Describe, and its JPEG quality. */
const DESCRIBE_LONG = 1568;
const DESCRIBE_JPEG_QUALITY = 0.85;
/** localStorage key for whether auto-read is on in camera mode. */
const AUTO_KEY = 'autoOcr:camera';

/** Shown when a read is asked for in fullscreen before a region exists (the region is dragged outside fullscreen). */
export const MARK_REGION_FULLSCREEN =
  'Mark the text region first (leave fullscreen with Esc)';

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
  buttons: {
    ocr: HTMLButtonElement;
    describe: HTMLButtonElement;
    auto: HTMLButtonElement;
  };
}

export class Reader {
  readonly auto: AutoOcr;
  readonly #d: ReaderDeps;
  #busyOcr = false;
  #busyDescribe = false;
  #lastFrame: HTMLCanvasElement | null = null;
  #autoPref = store.get<boolean>(AUTO_KEY, false);

  constructor(deps: ReaderDeps) {
    this.#d = deps;
    const { video, capture, regions, videoText, popup } = deps;
    this.auto = new AutoOcr(video, {
      region: () => regions.region,
      thumbnail: r => capture.thumbnail(r),
      onChanging: () => {
        videoText.clear();
        popup.hide();
      },
      onSettled: () => this.read(true),
    });
    // Card screenshots exist for text read from the video (not for old lines in the Lines pane).
    popup.screenshot = block =>
      block.closest('#video-text') && this.#lastFrame
        ? this.#lastFrame
            .toDataURL('image/jpeg', CARD_JPEG_QUALITY)
            .split(',')[1]
        : undefined;
  }

  /** Read the saved region. `quiet` (auto OCR) skips the "no text" / "same text" messages and the busy button state. */
  async read(quiet = false): Promise<void> {
    if (this.#busyOcr) return;
    const { capture, regions, videoText, history, status, buttons } = this.#d;
    const region = regions.region;
    if (!region) {
      if (!quiet)
        flash(
          inFullscreen()
            ? MARK_REGION_FULLSCREEN
            : 'Drag on the video to mark the text region first',
        );
      return;
    }
    this.#busyOcr = true;
    if (!quiet) buttons.ocr.disabled = true;
    const generation = this.auto.generation;
    try {
      const t0 = performance.now();
      const canvas = capture.grab({
        crop: region,
        minHeight: quiet ? AUTO_MIN_HEIGHT : MANUAL_MIN_HEIGHT,
        maxLong: status.maxDim,
      });
      if (capture.source !== DESKTOP_SOURCE)
        this.#lastFrame = capture.grab({ maxLong: CARD_FRAME_LONG }); // the card screenshot: the frame the text was read from
      const png = await canvasToBlob(canvas, 'image/png');
      const t1 = performance.now();
      const out = ok(
        await getJson<OcrResult | ErrorResponse>('/api/ocr', {
          method: 'POST',
          body: png,
          headers: { 'Content-Type': 'image/png' },
        }),
      );
      const t2 = performance.now();
      // The text moved on (or the region changed) while we were reading: drop this result, the next settle reads again.
      if (
        quiet &&
        (generation !== this.auto.generation || regions.region !== region)
      )
        return;
      if (capture.source !== DESKTOP_SOURCE) videoText.show(out, region); // hover the text right on the video
      const timing = `${Math.round(t1 - t0)} ms capture · ${out.engineMs ?? '?'} ms OCR · ${Math.round(t2 - t0)} ms total`;
      if (!out.text) {
        if (!quiet) flash('No text found');
      } else if (out.text === history.lastText) {
        if (!quiet) flash('Same line as before');
      } else history.add(out.text, timing);
    } catch (e) {
      flash(errorMessage(e), true);
    } finally {
      this.#busyOcr = false;
      buttons.ocr.disabled = false;
    }
  }

  /** Send the whole frame (and the last line read) to Claude and show the description in the Scene panel. */
  async describe(): Promise<void> {
    if (this.#busyDescribe) return;
    const { capture, scene, history, buttons } = this.#d;
    this.#busyDescribe = true;
    buttons.describe.disabled = true;
    scene.loading();
    try {
      const dataUrl = capture
        .grab({ maxLong: DESCRIBE_LONG })
        .toDataURL('image/jpeg', DESCRIBE_JPEG_QUALITY);
      const body: DescribeRequest = {
        image: dataUrl.split(',')[1] ?? '',
        mediaType: 'image/jpeg',
        context: history.lastText,
      };
      const out = ok(
        await postJson<DescribeResult | ErrorResponse>('/api/describe', body),
      );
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
    this.auto.setActive(
      this.#autoPref &&
        capture.source !== null &&
        capture.source !== DESKTOP_SOURCE,
    );
  }

  /** Turn camera-mode auto-read on or off (remembered across launches). */
  toggleAuto(): void {
    this.#autoPref = !this.#autoPref;
    store.set(AUTO_KEY, this.#autoPref);
    this.syncAuto();
    flash(
      this.#autoPref
        ? this.#d.regions.region
          ? 'Auto-read on'
          : 'Auto-read on. Mark the text region first.'
        : 'Auto-read off',
    );
  }
}
