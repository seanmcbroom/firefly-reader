import {
  isError, type DescribeRequest, type DescribeResponse, type ErrorResponse, type OcrResponse, type ServerEvent, type StatusResponse,
} from '../shared/api.ts';
import { Capture, DESKTOP_SOURCE, canvasToBlob } from './capture.ts';
import { Keybinds, type Action } from './keys.ts';
import { DictionaryPopup } from './popup.ts';
import { RegionSelector } from './region.ts';
import { History, ScenePanel } from './text.ts';
import { $, errorMessage, esc, flash, getJson, store } from './util.ts';

const video = $<HTMLVideoElement>('#video');
const stage = $('#stage');
const sourceSel = $<HTMLSelectElement>('#source');
const statusEl = $('#status');
const btnOcr = $<HTMLButtonElement>('#btn-ocr');
const btnDescribe = $<HTMLButtonElement>('#btn-describe');

const capture = new Capture(video);
const regions = new RegionSelector($<HTMLCanvasElement>('#overlay'), $('#stage-hint'));
const history = new History($('#history'));
const scene = new ScenePanel($('#scene'));
const popup = new DictionaryPopup($('#popup'));
const keybinds = new Keybinds($('#keys-panel'));

let status: StatusResponse | null = null;

// ---------------- Status ----------------
async function refreshStatus(): Promise<void> {
  try {
    status = await getJson<StatusResponse>('/api/status');
  } catch {
    statusEl.innerHTML = '<span class="bad">server not reachable</span>';
    return;
  }
  const { ocr, dict, describe } = status;
  popup.enabled = dict.loaded;
  statusEl.innerHTML = [
    ocr.ready ? '<span class="ok">OCR ready</span>' : `<span class="bad">OCR: ${esc(ocr.error ?? 'starting…')}</span>`,
    dict.loaded ? `<span class="ok">${esc(dict.titles.join(', '))}</span>` : '<span class="bad">no dictionary loaded</span>',
    describe.available ? '<span class="ok">AI ready</span>' : '<span class="bad">no API key</span>',
  ].join(' · ');
  if (!ocr.ready && !ocr.error) setTimeout(() => { void refreshStatus(); }, 1000);
}

// ---------------- Sources ----------------
const DESKTOP_OPTION = `<option value="${DESKTOP_SOURCE}">🖥 PC game (desktop overlay)</option>`;

async function initSources(): Promise<void> {
  sourceSel.innerHTML = DESKTOP_OPTION;
  let cameras: MediaDeviceInfo[] = [];
  try {
    cameras = await capture.listCameras();
  } catch (e) {
    flash(`Camera permission denied: ${errorMessage(e)}`, true);
  }
  sourceSel.innerHTML = [
    DESKTOP_OPTION,
    ...cameras.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || `Camera ${i + 1}`)}</option>`),
  ].join('');
  const saved = store.get<string | null>('deviceId', null);
  const initial = cameras.find((d) => d.deviceId === saved) ?? cameras[0];
  await selectSource(initial?.deviceId ?? DESKTOP_SOURCE);
}

async function setOverlay(enabled: boolean): Promise<void> {
  const out = await getJson<{ running: boolean } | ErrorResponse>('/api/overlay', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
  });
  if (isError(out)) throw new Error(out.error);
}

async function selectSource(source: string): Promise<void> {
  const previous = capture.source;
  try {
    if (source === DESKTOP_SOURCE) {
      capture.useDesktop();
      await setOverlay(true); // global hotkeys + transparent overlay over the game
    } else {
      await setOverlay(false); // camera mode: page-level keys, no global hotkeys
      await capture.useCamera(source);
      store.set('deviceId', source);
    }
    sourceSel.value = source;
    stage.classList.toggle('desktop-mode', source === DESKTOP_SOURCE);
    regions.setSource(source);
  } catch (e) {
    flash(`Could not open source: ${errorMessage(e)}`, true);
    sourceSel.value = previous ?? '';
  }
}

// Results triggered by the overlay's global hotkeys.
new EventSource('/api/events').addEventListener('message', (m: MessageEvent<string>) => {
  const ev = JSON.parse(m.data) as ServerEvent;
  if (ev.type === 'ocr') history.add(ev.text, `${ev.ms} ms · overlay`);
  else if (ev.type === 'scene') scene.show(ev.text);
});

sourceSel.addEventListener('change', () => { void selectSource(sourceSel.value); });
video.addEventListener('loadedmetadata', () => {
  if (video.videoWidth && video.videoHeight) stage.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
  regions.draw();
});

// ---------------- OCR ----------------
let busyOcr = false;
async function doOcr(): Promise<void> {
  if (busyOcr) return;
  if (!regions.region) { flash('Drag on the video to pick the text region first'); return; }
  busyOcr = true;
  btnOcr.disabled = true;
  try {
    const canvas = capture.grab({ crop: regions.region, minHeight: 240, maxLong: status?.ocr.maxDim ?? 10000 });
    const png = await canvasToBlob(canvas, 'image/png');
    const out = await getJson<OcrResponse>('/api/ocr', { method: 'POST', body: png, headers: { 'Content-Type': 'image/png' } });
    if (isError(out)) throw new Error(out.error);
    if (!out.text) flash('No text found');
    else if (out.text === history.lastText) flash('Same text as last time');
    else history.add(out.text, `${out.ms} ms`);
  } catch (e) {
    flash(errorMessage(e), true);
  } finally {
    busyOcr = false;
    btnOcr.disabled = false;
  }
}

// ---------------- Describe ----------------
let busyDescribe = false;
async function doDescribe(): Promise<void> {
  if (busyDescribe) return;
  busyDescribe = true;
  btnDescribe.disabled = true;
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
    busyDescribe = false;
    btnDescribe.disabled = false;
  }
}

// ---------------- Hotkeys + buttons ----------------
keybinds.onChange = () => {
  document.querySelectorAll<HTMLElement>('kbd[data-key]').forEach((k) => {
    k.textContent = keybinds.binds[k.dataset.key as Action];
  });
};
document.addEventListener('keydown', (e) => {
  if (e.target instanceof Element && e.target.matches('input, textarea, select')) return;
  if (e.code === 'Escape') { popup.hide(); return; }
  const action = keybinds.match(e);
  if (!action) return;
  e.preventDefault();
  if (action === 'ocr') void doOcr();
  else if (action === 'describe') void doDescribe();
  else if (action === 'toggleOverlay') popup.hide();
  else if (action === 'selectRegion') regions.clear();
  // autoOcr is handled by the desktop overlay only.
});
$('#btn-keys').addEventListener('click', () => keybinds.toggle());
btnOcr.addEventListener('click', () => { void doOcr(); });
btnDescribe.addEventListener('click', () => { void doDescribe(); });
$('#btn-clear-region').addEventListener('click', () => regions.clear());
$('#btn-clear-history').addEventListener('click', () => history.clear());

void keybinds.load();
void refreshStatus();
void initSources();
