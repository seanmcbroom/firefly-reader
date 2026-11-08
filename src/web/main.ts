import {
  isError, type DescribeRequest, type DescribeResponse, type ErrorResponse, type OcrResponse, type ServerEvent, type StatusResponse,
} from '../shared/api.ts';
import { AutoOcr } from './capture/auto-ocr.ts';
import { Capture, DESKTOP_SOURCE, canvasToBlob } from './capture/capture.ts';
import { DictPanel } from './panels/dicts.ts';
import { Keybinds, prettyCombo, type Action } from './panels/keys.ts';
import { LookupList } from './panes/lookups.ts';
import { DictionaryPopup } from './text/popup.ts';
import { RegionSelector } from './capture/region.ts';
import { SettingsPanel } from './panels/settings.ts';
import { ThemeSwitch } from './app/theme.ts';
import { History, ScenePanel } from './text/jp-block.ts';
import { VideoTextLayer } from './capture/video-text.ts';
import { $, errorMessage, esc, flash, getJson, store } from './lib/util.ts';

const video = $<HTMLVideoElement>('#video');
const stage = $('#stage');
const sourceSel = $<HTMLSelectElement>('#source');
const statusEl = $('#status');
const btnOcr = $<HTMLButtonElement>('#btn-ocr');
const btnDescribe = $<HTMLButtonElement>('#btn-describe');
const btnAuto = $<HTMLButtonElement>('#btn-auto');
const btnFs = $<HTMLButtonElement>('#btn-fs');

/** Auto OCR upscales short text less than a manual OCR (240 px): OCR time grows with pixel count, and lag matters more. */
const AUTO_MIN_HEIGHT = 160;

const capture = new Capture(video);
const regions = new RegionSelector($<HTMLCanvasElement>('#overlay'), $('#stage-hint'));
const history = new History($('#history'));
const scene = new ScenePanel($('#scene'));
const popup = new DictionaryPopup($('#popup'));
const keybinds = new Keybinds($('#keys-panel'));
const dicts = new DictPanel();
const videoText = new VideoTextLayer($('#video-text'));
const lookups = new LookupList();
new ThemeSwitch($('#btn-theme'), $('#theme-icon'), $('#theme-label')).init();
const settings = new SettingsPanel();
settings.onSaved = (configured) => { popup.ankiEnabled = configured; };
const auto = new AutoOcr(video, {
  region: () => regions.region,
  thumbnail: (r) => capture.thumbnail(r),
  onChanging: () => { videoText.clear(); popup.hide(); },
  onSettled: () => runOcr(true),
});

let status: StatusResponse | null = null;
let dictPromptShown = false;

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
  popup.ankiEnabled = status.anki.configured;
  dicts.set(dict);
  if (dicts.empty && !dictPromptShown) { dictPromptShown = true; dicts.open(); } // first run: point straight at the fix
  const chip = (state: 'ok' | 'bad' | 'wait', text: string, title: string): string =>
    `<span class="chip ${state}" title="${esc(title)}"><span class="text">${esc(text)}</span></span>`;
  statusEl.innerHTML = [
    ocr.ready ? chip('ok', 'Text reader', `${ocr.engine === 'meiki' ? 'MeikiOCR' : 'Windows text recognition'} is ready`)
      : ocr.error ? chip('bad', `Text reader: ${ocr.error}`, ocr.error)
        : chip('wait', 'Text reader starting', `Starting ${ocr.engine === 'meiki' ? 'MeikiOCR' : 'Windows text recognition'}`),
    dict.loaded ? chip('ok', 'Dictionary', dict.titles.join(', '))
      : dict.building.length ? chip('wait', 'Dictionary loading', 'Loading your dictionary')
        : chip('bad', 'No dictionary', 'Add one from Dictionaries to look up words'),
    describe.available ? chip('ok', 'Scene AI', `Scene descriptions use ${describe.model}`)
      : chip('bad', 'No API key', 'Set ANTHROPIC_API_KEY to describe scenes'),
  ].join('');
  if (!ocr.ready && !ocr.error) setTimeout(() => { void refreshStatus(); }, 1000);
}

// ---------------- Sources ----------------
const DESKTOP_OPTION = `<option value="${DESKTOP_SOURCE}">🖥 Desktop (whole screen)</option>`;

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
      await setOverlay(true); // global hotkeys + the transparent hover overlay
    } else {
      await setOverlay(false); // camera mode: page-level keys, no global hotkeys
      await capture.useCamera(source);
      store.set('deviceId', source);
    }
    sourceSel.value = source;
    stage.classList.toggle('desktop-mode', source === DESKTOP_SOURCE);
    videoText.clear();
    popup.hide();
    regions.setSource(source);
    const camera = source !== DESKTOP_SOURCE;
    document.body.classList.toggle('desktop-mode', !camera); // hides the camera-only controls
    if (!camera && document.fullscreenElement) void document.exitFullscreen();
    syncAuto();
    showTab(camera ? cameraTab : 'lookups'); // Desktop reads whole screens, so Lines would only collect noise
  } catch (e) {
    flash(`Could not open source: ${errorMessage(e)}`, true);
    sourceSel.value = previous ?? '';
  }
}

// Things that happen outside the page: the overlay's hotkeys, lookups counted by the helper, dictionary builds.
new EventSource('/api/events').addEventListener('message', (m: MessageEvent<string>) => {
  const ev = JSON.parse(m.data) as ServerEvent;
  if (lookups.apply(ev)) { if (ev.type === 'lookup') popup.refresh(); }
  else if (ev.type === 'scene') scene.show(ev.text);
  else if (ev.type === 'anki') popup.ankiEnabled = ev.configured;
  else if (ev.type === 'ocr-engine' || ev.type === 'ocr-models') {
    settings.apply(ev);
    if (ev.type === 'ocr-engine' || !ev.downloading) void refreshStatus(); // the Text reader chip follows the engine
  }
  else if (ev.type === 'dict') {
    dicts.set(ev);
    if (ev.error) flash(`Dictionary: ${ev.error}`, true);
    if (!ev.building.length) { popup.clearCache(); void refreshStatus(); } // settled: lookups may now return different results
  }
});

sourceSel.addEventListener('change', () => { void selectSource(sourceSel.value); });
video.addEventListener('loadedmetadata', () => {
  if (video.videoWidth && video.videoHeight) {
    stage.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
    document.documentElement.style.setProperty('--ar', String(video.videoWidth / video.videoHeight));
  }
  regions.draw();
});

// ---------------- OCR ----------------
let busyOcr = false;
let lastFrame: HTMLCanvasElement | null = null;
/** Card screenshots exist for text read from the video (not for old lines in the Lines pane). */
popup.screenshot = (block) => (block.closest('#video-text') && lastFrame ? lastFrame.toDataURL('image/jpeg', 0.82).split(',')[1] : undefined);
const inFullscreen = (): boolean => document.body.classList.contains('fs');

/** Read the saved region. `quiet` (auto OCR) skips the "no text" / "same text" messages and the busy button state. */
async function runOcr(quiet = false): Promise<void> {
  if (busyOcr) return;
  const region = regions.region;
  if (!region) {
    if (!quiet) flash(inFullscreen() ? 'Mark the text region first (leave fullscreen with Esc)' : 'Drag on the video to mark the text region first');
    return;
  }
  busyOcr = true;
  if (!quiet) btnOcr.disabled = true;
  const generation = auto.generation;
  try {
    const t0 = performance.now();
    const canvas = capture.grab({ crop: region, minHeight: quiet ? AUTO_MIN_HEIGHT : 240, maxLong: status?.ocr.maxDim ?? 10000 });
    if (capture.source !== DESKTOP_SOURCE) lastFrame = capture.grab({ maxLong: 1280 }); // the card screenshot: the frame the text was read from
    const png = await canvasToBlob(canvas, 'image/png');
    const t1 = performance.now();
    const out = await getJson<OcrResponse>('/api/ocr', { method: 'POST', body: png, headers: { 'Content-Type': 'image/png' } });
    const t2 = performance.now();
    if (isError(out)) throw new Error(out.error);
    // The text moved on (or the region changed) while we were reading: drop this result, the next settle reads again.
    if (quiet && (generation !== auto.generation || regions.region !== region)) return;
    if (capture.source !== DESKTOP_SOURCE) videoText.show(out, region); // hover the text right on the video
    const timing = `${Math.round(t1 - t0)} ms capture · ${out.engineMs ?? '?'} ms OCR · ${Math.round(t2 - t0)} ms total`;
    if (!out.text) { if (!quiet) flash('No text found'); }
    else if (out.text === history.lastText) { if (!quiet) flash('Same line as before'); }
    else history.add(out.text, timing);
  } catch (e) {
    flash(errorMessage(e), true);
  } finally {
    busyOcr = false;
    btnOcr.disabled = false;
  }
}
const doOcr = (): Promise<void> => runOcr(false);

// ---------------- Auto OCR + fullscreen (capture card) ----------------
let autoPref = store.get<boolean>('autoOcr:camera', false);

/** Auto OCR runs only for a capture card; the desktop overlay has its own. */
function syncAuto(): void {
  btnAuto.classList.toggle('on', autoPref);
  btnAuto.setAttribute('aria-checked', String(autoPref));
  auto.setActive(autoPref && capture.source !== null && capture.source !== DESKTOP_SOURCE);
}

function toggleAuto(): void {
  autoPref = !autoPref;
  store.set('autoOcr:camera', autoPref);
  syncAuto();
  flash(autoPref ? (regions.region ? 'Auto-read on' : 'Auto-read on. Mark the text region first.') : 'Auto-read off');
}

btnAuto.addEventListener('click', toggleAuto);
btnFs.addEventListener('click', () => {
  document.documentElement.requestFullscreen().catch((e: unknown) => flash(errorMessage(e), true));
});
document.addEventListener('fullscreenchange', () => {
  const fs = document.fullscreenElement !== null;
  document.body.classList.toggle('fs', fs);
  holdOverlay(null);
  popup.hide();
  if (fs && !regions.region) flash('Mark the text region first (leave fullscreen with Esc)', true);
});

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
    k.textContent = prettyCombo(keybinds.binds[k.dataset.key as Action]);
  });
};
document.addEventListener('keydown', (e) => {
  if (e.target instanceof Element && e.target.matches('input, textarea, select')) return;
  if (e.code === 'Escape') { popup.hide(); videoText.clear(); return; }
  const action = keybinds.match(e);
  if (!action) return;
  // Desktop mode has no video here: the overlay helper handles the hotkeys, globally.
  if (capture.source === DESKTOP_SOURCE && (action === 'ocr' || action === 'describe' || action === 'autoOcr')) return;
  e.preventDefault();
  if (action === 'ocr') void doOcr();
  else if (action === 'describe') void doDescribe();
  else if (action === 'toggleOverlay') { if (!e.repeat) holdOverlay(e.code); }
  else if (action === 'selectRegion') regions.clear();
  else if (action === 'autoOcr' && capture.source !== DESKTOP_SOURCE) toggleAuto(); // Desktop mode: the overlay helper handles it
});
$('#btn-keys').addEventListener('click', () => keybinds.toggle());
$('#btn-settings').addEventListener('click', () => settings.toggle());

// The overlay is a hold key: the hoverable text shows only while it is down.
let holdCode: string | null = null;
function holdOverlay(code: string | null): void {
  holdCode = code;
  videoText.hold(code !== null);
  if (code === null) popup.hide();
}
document.addEventListener('keyup', (e) => { if (e.code === holdCode) holdOverlay(null); });
window.addEventListener('blur', () => holdOverlay(null)); // a keyup that happens elsewhere never reaches us
regions.onChange = () => { videoText.clear(); popup.hide(); auto.reset(); };
btnOcr.addEventListener('click', () => { void doOcr(); });
btnDescribe.addEventListener('click', () => { void doDescribe(); });
$('#btn-clear-region').addEventListener('click', () => regions.clear());
$('#btn-clear-history').addEventListener('click', () => history.clear());

// ---------------- Tabs: Lines | Lookups ----------------
type Tab = 'lines' | 'lookups';
let cameraTab: Tab = store.get<Tab>('tab', 'lines');
function showTab(tab: Tab): void {
  if (document.body.classList.contains('desktop-mode') === false) { cameraTab = tab; store.set('tab', tab); }
  $('#history').hidden = tab !== 'lines';
  $('#lookups').hidden = tab !== 'lookups';
  $('#btn-clear-history').hidden = tab !== 'lines';
  document.querySelectorAll<HTMLElement>('.tab').forEach((t) => {
    const on = t.dataset.tab === tab;
    t.classList.toggle('on', on);
    t.setAttribute('aria-selected', String(on));
  });
  if (tab === 'lookups') lookups.refresh();
}
document.querySelector('.tabs')?.addEventListener('click', (e) => {
  const t = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-tab]') : null;
  if (t) showTab(t.dataset.tab === 'lookups' ? 'lookups' : 'lines');
});
lookups.onCount = (n) => {
  const badge = $('#lookup-count');
  badge.textContent = String(n);
  badge.hidden = n === 0;
};
showTab(cameraTab);
void lookups.load();

void keybinds.load();
void refreshStatus();
void initSources();
