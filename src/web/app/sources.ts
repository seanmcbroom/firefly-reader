// The source picker: a capture card (camera) or Desktop, which hands reading over to the native overlay helper.
import { isError, type ErrorResponse } from '../../shared/api.ts';
import { DESKTOP_SOURCE, type Capture } from '../capture/capture.ts';
import type { RegionSelector } from '../capture/region.ts';
import type { VideoTextLayer } from '../capture/video-text.ts';
import { errorMessage, esc, flash, getJson, store } from '../lib/util.ts';
import type { DictionaryPopup } from '../text/popup.ts';
import type { Reader } from './reader.ts';
import type { Tabs } from './tabs.ts';

const DESKTOP_OPTION = `<option value="${DESKTOP_SOURCE}">🖥 Desktop (whole screen)</option>`;

async function setOverlay(enabled: boolean): Promise<void> {
  const out = await getJson<{ running: boolean } | ErrorResponse>('/api/overlay', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
  });
  if (isError(out)) throw new Error(out.error);
}

export interface SourcesDeps {
  select: HTMLSelectElement;
  stage: HTMLElement;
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
    deps.select.addEventListener('change', () => { void this.select(deps.select.value); });
  }

  /** List the cameras and open the saved one (or the first, or Desktop when there is none). */
  async init(): Promise<void> {
    const { select, capture } = this.#d;
    select.innerHTML = DESKTOP_OPTION;
    let cameras: MediaDeviceInfo[] = [];
    try {
      cameras = await capture.listCameras();
    } catch (e) {
      flash(`Camera permission denied: ${errorMessage(e)}`, true);
    }
    select.innerHTML = [
      DESKTOP_OPTION,
      ...cameras.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || `Camera ${i + 1}`)}</option>`),
    ].join('');
    const saved = store.get<string | null>('deviceId', null);
    const initial = cameras.find((d) => d.deviceId === saved) ?? cameras[0];
    await this.select(initial?.deviceId ?? DESKTOP_SOURCE);
  }

  async select(source: string): Promise<void> {
    const { select, stage, capture, regions, videoText, popup, reader, tabs } = this.#d;
    const previous = capture.source;
    try {
      if (source === DESKTOP_SOURCE) {
        capture.useDesktop();
        await setOverlay(true); // global hotkeys + the transparent hover overlay
      } else {
        await setOverlay(false); // camera mode: page-level keys, no global hotkeys
        await capture.useCamera(source);
        store.set('deviceId', source);
      }
      select.value = source;
      stage.classList.toggle('desktop-mode', source === DESKTOP_SOURCE);
      videoText.clear();
      popup.hide();
      regions.setSource(source);
      const camera = source !== DESKTOP_SOURCE;
      document.body.classList.toggle('desktop-mode', !camera); // hides the camera-only controls
      if (!camera && document.fullscreenElement) void document.exitFullscreen();
      reader.syncAuto();
      tabs.show(camera ? tabs.cameraTab : 'lookups'); // Desktop reads whole screens, so Lines would only collect noise
    } catch (e) {
      flash(`Could not open source: ${errorMessage(e)}`, true);
      select.value = previous ?? '';
    }
  }
}
