// Page entry: builds the panels and controllers, then wires server events, hotkeys and buttons to them.
import {
  errorMessage,
  type DesktopKey,
  type ServerEvent,
} from '../shared/api.ts';
import { MARK_REGION_FULLSCREEN, Reader } from './app/reader.ts';
import { Sources } from './app/sources.ts';
import { StatusBar } from './app/status.ts';
import { Tabs } from './app/tabs.ts';
import { ThemeSwitch } from './app/theme.ts';
import { windowButtons } from './app/window.ts';
import { Capture, DESKTOP_SOURCE } from './capture/capture.ts';
import { RegionSelector } from './capture/region.ts';
import { VideoTextLayer } from './capture/video-text.ts';
import { initTips } from './lib/tip.ts';
import { $, flash } from './lib/util.ts';
import { AboutPanel } from './panels/about.ts';
import { DictPanel } from './panels/dicts.ts';
import { Keybinds, prettyCombo, type Action } from './panels/keys.ts';
import { SettingsPanel } from './panels/settings.ts';
import { closeSheets } from './panels/sheets.ts';
import { History } from './panes/lines.ts';
import { LookupList } from './panes/lookups.ts';
import { ScenePanel } from './panes/scene.ts';
import { DictionaryPopup } from './text/popup.ts';

const video = $<HTMLVideoElement>('#video');
const btnOcr = $<HTMLButtonElement>('#btn-ocr');
const btnDescribe = $<HTMLButtonElement>('#btn-describe');
const btnAuto = $<HTMLButtonElement>('#btn-auto');
const btnFs = $<HTMLButtonElement>('#btn-fs');

const capture = new Capture(video);
const regions = new RegionSelector(
  $<HTMLCanvasElement>('#overlay'),
  $('#stage-hint'),
);
const history = new History($('#history'));
const scene = new ScenePanel($('#scene'), $('#scene-pane'));
const popup = new DictionaryPopup($('#popup'));
const keybinds = new Keybinds($('#keys-panel'), $('#btn-keys'));
const dicts = new DictPanel();
const videoText = new VideoTextLayer($('#video-text'));
const lookups = new LookupList();
new ThemeSwitch($('#btn-theme'), $('#theme-icon'), $('#theme-label'));
windowButtons($('#caption'));
initTips();
const settings = new SettingsPanel();
new AboutPanel();
settings.onSaved = configured => {
  popup.ankiEnabled = configured;
};
const status = new StatusBar($('#status'), popup, dicts);
settings.onApiKeyChanged = () => {
  void status.refresh();
};
const tabs = new Tabs(lookups);
const reader = new Reader({
  video,
  capture,
  regions,
  history,
  scene,
  videoText,
  popup,
  status,
  buttons: { ocr: btnOcr, describe: btnDescribe, auto: btnAuto },
});
const sources = new Sources({
  select: $<HTMLSelectElement>('#source'),
  capture,
  regions,
  videoText,
  popup,
  reader,
  tabs,
});

// Things that happen outside the page: the overlay's hotkeys, lookups counted by the helper, dictionary builds.
new EventSource('/api/events').addEventListener(
  'message',
  (m: MessageEvent<string>) => {
    const ev = JSON.parse(m.data) as ServerEvent;
    if (lookups.apply(ev)) return;
    if (ev.type === 'scene') scene.show(ev.text);
    else if (ev.type === 'anki') popup.ankiEnabled = ev.configured;
    else if (ev.type === 'anki-backfill') settings.apply(ev);
    else if (ev.type === 'dict-settings') {
      settings.apply(ev);
      popup.setStyle(ev);
      popup.clearCache();
    } // cached lookups have the old parts
    else if (ev.type === 'ocr-engine' || ev.type === 'ocr-models') {
      settings.apply(ev);
      if (ev.type === 'ocr-engine' || !ev.downloading) void status.refresh(); // the Text reader chip follows the engine
    } else if (ev.type === 'dict') {
      dicts.set(ev);
      if (ev.error) flash(`Dictionary: ${ev.error}`, true);
      if (!ev.building.length) {
        popup.clearCache();
        void status.refresh();
      } // settled: lookups may now return different results
    }
  },
);

video.addEventListener('loadedmetadata', () => {
  if (video.videoWidth && video.videoHeight)
    document.documentElement.style.setProperty(
      '--ar',
      String(video.videoWidth / video.videoHeight),
    );
  regions.draw();
});

// ---------------- Fullscreen (capture card) ----------------
btnFs.addEventListener('click', () => {
  document.documentElement
    .requestFullscreen()
    .catch((e: unknown) => flash(errorMessage(e), true));
});
document.addEventListener('fullscreenchange', () => {
  const fs = document.fullscreenElement !== null;
  document.body.classList.toggle('fs', fs);
  holdOverlay(null);
  popup.hide();
  if (fs && !regions.region) flash(MARK_REGION_FULLSCREEN, true);
});

// ---------------- Hotkeys + buttons ----------------
keybinds.onChange = () => {
  document.querySelectorAll<HTMLElement>('kbd[data-key]').forEach(k => {
    k.textContent = prettyCombo(keybinds.binds[k.dataset.key as Action]);
  });
  const desktop = keybinds.desktopLabel;
  document.querySelectorAll<HTMLElement>('kbd[data-desktop-key]').forEach(k => {
    k.textContent = desktop ?? '';
    k.hidden = desktop === null;
  });
};
document.addEventListener('keydown', e => {
  if (
    e.target instanceof Element &&
    e.target.matches('input, textarea, select')
  )
    return;
  if (e.code === 'Escape') {
    popup.hide();
    videoText.clear();
    closeSheets();
    return;
  }
  // The desktop hold key (held on its own, Settings > Hold to read) is a hold key here too. Another key with it is typing, not
  // reading: the hold ends.
  const desktop = DESKTOP_KEY_CODE[keybinds.desktop];
  if (desktop?.test(e.code)) {
    if (!e.repeat && holdCode === null) holdOverlay(e.code);
    return;
  }
  if (holdCode !== null && desktop?.test(holdCode)) holdOverlay(null);
  const action = keybinds.match(e);
  if (!action) return;
  // Desktop mode has no video here: the overlay helper handles the hotkeys, globally.
  if (
    capture.source === DESKTOP_SOURCE &&
    (action === 'ocr' || action === 'describe' || action === 'autoOcr')
  )
    return;
  e.preventDefault();
  if (action === 'ocr') void reader.read();
  else if (action === 'describe') {
    if (!document.body.classList.contains('no-ai')) void reader.describe(); // no API key: nothing to show
  } else if (action === 'toggleOverlay') {
    if (!e.repeat) holdOverlay(e.code);
  } else if (action === 'selectRegion') regions.clear();
  else if (action === 'autoOcr') reader.toggleAuto();
});

// The overlay is a hold key: the hoverable text over the video shows only while it is down, and so do nested lookups inside a
// popup. Releasing it leaves the popups up (as in Desktop mode); a click outside or Esc closes them.
let holdCode: string | null = null;
/** The keys (KeyboardEvent.code) the desktop hold key matches. */
const DESKTOP_KEY_CODE: Record<DesktopKey, RegExp | null> = {
  off: null,
  shift: /^Shift(Left|Right)$/,
  ctrl: /^Control(Left|Right)$/,
};
function holdOverlay(code: string | null): void {
  holdCode = code;
  videoText.hold(code !== null);
  popup.hold(code !== null);
}
document.addEventListener('keyup', e => {
  if (e.code === holdCode) holdOverlay(null);
});
window.addEventListener('blur', () => holdOverlay(null)); // a keyup that happens elsewhere never reaches us
regions.onChange = () => {
  videoText.clear();
  popup.hide();
  reader.auto.reset();
};
btnAuto.addEventListener('click', () => reader.toggleAuto());
btnOcr.addEventListener('click', () => {
  void reader.read();
});
btnDescribe.addEventListener('click', () => {
  void reader.describe();
});
$('#btn-clear-region').addEventListener('click', () => regions.clear());
$('#btn-clear-history').addEventListener('click', () => history.clear());

tabs.show(tabs.cameraTab);
void lookups.load();
void keybinds.load();
void status.refresh();
void sources.init();
