// Capture-card actions: read the text region (by hand or auto-read) and ask the tutor about the scene. Also starts and stops
// the recording of the capture card's audio for card clips, and marks each read's clip.
import type {
  ErrorResponse,
  OcrResponse,
  TutorAskResponse,
  TutorRequest,
} from '../../shared/api.ts';
import { AutoOcr } from '../capture/auto-ocr.ts';
import {
  DESKTOP_SOURCE,
  canvasToBlob,
  type Capture,
} from '../capture/capture.ts';
import type { CardClips } from '../capture/clips.ts';
import type { GameAudio } from '../capture/game-audio.ts';
import type { RegionSelector } from '../capture/region.ts';
import type { TutorPanel } from '../capture/tutor-panel.ts';
import type { VideoTextLayer } from '../capture/video-text.ts';
import {
  errorMessage,
  flash,
  getJson,
  ok,
  postJson,
  store,
} from '../lib/util.ts';
import type { History } from '../panes/lines.ts';
import type { DictionaryPopup } from '../text/popup.ts';
import type { StatusBar } from './status.ts';

/** A manual read upscales short crops to at least this height, which helps OCR with small text. */
const MANUAL_MIN_HEIGHT = 240;
/** Auto OCR upscales less: OCR time grows with pixel count, and lag matters more. */
const AUTO_MIN_HEIGHT = 160;
/** Long side of the frame kept for an Anki card's screenshot, and its JPEG quality. */
const CARD_FRAME_LONG = 1280;
const CARD_JPEG_QUALITY = 0.82;
/** Long side of the frame a tutor question sends, and its JPEG quality. */
const TUTOR_LONG = 1568;
const TUTOR_JPEG_QUALITY = 0.85;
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
  /** The tutor's answer over the video. */
  tutorPanel: TutorPanel;
  videoText: VideoTextLayer;
  popup: DictionaryPopup;
  status: StatusBar;
  /** The capture card's audio, and the clip of each read a card gets ({sentence-audio}). */
  gameAudio: GameAudio;
  clips: CardClips;
  buttons: {
    ocr: HTMLButtonElement;
    auto: HTMLButtonElement;
  };
}

export class Reader {
  readonly auto: AutoOcr;
  /** Whether a tutor question sends the frame (Settings > Claude). */
  tutorScreenshot = true;
  readonly #d: ReaderDeps;
  #busyOcr = false;
  #lastFrame: HTMLCanvasElement | null = null;
  #autoPref = store.get<boolean>(AUTO_KEY, false);
  /** A card field uses {sentence-audio}: record the capture card's audio while one is open. */
  #clipOn = false;

  constructor(deps: ReaderDeps) {
    this.#d = deps;
    const { video, capture, regions, videoText, popup, clips } = deps;
    this.auto = new AutoOcr(video, {
      region: () => regions.region,
      thumbnail: r => capture.thumbnail(r),
      onChanging: () => {
        videoText.clear();
        popup.hide();
        clips.lineChanging();
      },
      onSettled: () => this.read(true),
    });
    // Card screenshots and clips exist for text read from the video (not for old lines in the Lines pane).
    popup.screenshot = block =>
      block.closest('#video-text') && this.#lastFrame
        ? this.#lastFrame
            .toDataURL('image/jpeg', CARD_JPEG_QUALITY)
            .split(',')[1]
        : undefined;
    popup.clip = block =>
      block.closest('#video-text') ? clips.wav() : Promise.resolve(undefined);
  }

  /** Whether a card field uses {sentence-audio} (the server's Anki state). */
  set clipOn(on: boolean) {
    this.#clipOn = on;
    this.syncAudio();
  }

  /** Record the capture card's audio only while one is open and a card can use it. */
  syncAudio(): void {
    const { capture, gameAudio } = this.#d;
    const camera =
      capture.source !== null && capture.source !== DESKTOP_SOURCE
        ? capture.source
        : null;
    void gameAudio.set(this.#clipOn ? camera : null);
  }

  /** Read the saved region. `quiet` (auto OCR) skips the "no text" / "same text" messages and the busy button state. */
  async read(quiet = false): Promise<void> {
    if (this.#busyOcr) return;
    const { capture, regions, videoText, history, status, buttons, clips } =
      this.#d;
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
      const at = clips.now(); // the card clip is fitted around this moment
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
        await getJson<OcrResponse>('/api/ocr', {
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
      if (capture.source !== DESKTOP_SOURCE) {
        videoText.show(out, region); // hover the text right on the video
        clips.read(at, quiet, out.text === history.lastText);
      }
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

  /**
   * The tutor key: ask about the frame (when the setting sends it) and the lines read lately, with the answer in the panel
   * over the video. Pressed while the panel is open, it closes it instead (stopping an answer still being written).
   */
  async tutor(): Promise<void> {
    const { capture, tutorPanel, history } = this.#d;
    if (tutorPanel.open) {
      tutorPanel.close();
      return;
    }
    tutorPanel.asking();
    try {
      const body: TutorRequest = {
        image: this.tutorScreenshot
          ? capture
              .grab({ maxLong: TUTOR_LONG })
              .toDataURL('image/jpeg', TUTOR_JPEG_QUALITY)
              .split(',')[1]
          : undefined,
        lines: history.recent(),
      };
      const out = ok(
        await postJson<TutorAskResponse | ErrorResponse>('/api/tutor', body),
      );
      tutorPanel.follow(out.id);
    } catch (e) {
      tutorPanel.failed(errorMessage(e));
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
