// The source picker: a capture card (camera) or Desktop, which hands reading over to the native overlay helper.
import type { ErrorResponse } from '../../shared/api.ts';
import { DESKTOP_SOURCE, type Capture } from '../capture/capture.ts';
import type { RegionSelector } from '../capture/region.ts';
import type { VideoTextLayer } from '../capture/video-text.ts';
import { errorMessage, esc, flash, ok, postJson } from '../lib/util.ts';
import type { DictionaryPopup } from '../text/popup.ts';
import type { Reader } from './reader.ts';
import type { Tabs } from './tabs.ts';

const DESKTOP_OPTION = `<option value="${DESKTOP_SOURCE}">🖥 Desktop (whole screen)</option>`;

async function setOverlay(enabled: boolean): Promise<void> {
  ok(
    await postJson<{ running: boolean } | ErrorResponse>('/api/overlay', {
      enabled,
    }),
  );
}

export interface SourcesDeps {
  select: HTMLSelectElement;
  capture: Capture;
  regions: RegionSelector;
  videoText: VideoTextLayer;
  popup: DictionaryPopup;
  reader: Reader;
  tabs: Tabs;
}

export class Sources {
  readonly #d: SourcesDeps;

  constructor(deps: SourcesDeps) {
    this.#d = deps;
    deps.select.addEventListener('change', () => {
      void this.select(deps.select.value);
    });
  }

  /** Start in Desktop mode, then list the capture cards so one can be picked from the dropdown. */
  async init(): Promise<void> {
    const { select, capture } = this.#d;
    select.innerHTML = DESKTOP_OPTION;
    const started = this.select(DESKTOP_SOURCE);
    let cameras: MediaDeviceInfo[] = [];
    try {
      cameras = await capture.listCameras();
    } catch (e) {
      flash(`Camera permission denied: ${errorMessage(e)}`, true);
    }
    select.innerHTML = [
      DESKTOP_OPTION,
      ...cameras.map(
        (d, i) =>
          `<option value="${esc(d.deviceId)}">${esc(d.label || `Camera ${i + 1}`)}</option>`,
      ),
    ].join('');
    await started;
    select.value = capture.source ?? DESKTOP_SOURCE; // rebuilding the options reset the selection
  }

  /** Switch to a capture card (its deviceId) or to Desktop mode. On failure the previous source stays selected. */
  async select(source: string): Promise<void> {
    const { select, capture, regions, videoText, popup, reader, tabs } =
      this.#d;
    const previous = capture.source;
    const camera = source !== DESKTOP_SOURCE;
    try {
      if (camera) {
        await setOverlay(false); // camera mode: page-level keys, no global hotkeys
        await capture.useCamera(source);
      } else {
        capture.useDesktop();
        await setOverlay(true); // global hotkeys + the transparent hover overlay
      }
      select.value = source;
      videoText.clear();
      popup.hide();
      regions.setSource(source);
      document.body.classList.toggle('desktop-mode', !camera); // swaps the stage for the Desktop hint, hides camera-only controls
      if (!camera && document.fullscreenElement) void document.exitFullscreen();
      reader.syncAuto();
      reader.syncAudio(); // a capture card's audio is recorded for card clips; Desktop mode's helper records its own
      tabs.show(camera ? tabs.cameraTab : 'lookups'); // Desktop reads whole screens, so Lines would only collect noise
    } catch (e) {
      flash(`Could not open source: ${errorMessage(e)}`, true);
      select.value = previous ?? '';
    }
  }
}
