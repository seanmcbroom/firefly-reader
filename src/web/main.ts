// Page entry: builds the panels and controllers and wires them to each other, to the server's events and to the buttons.
// What each part does is in its own module (docs/web-client.md).
import { errorMessage, type ServerEvent } from '../shared/api.ts';
import { PageHotkeys } from './app/hotkeys.ts';
import { MARK_REGION_FULLSCREEN, Reader } from './app/reader.ts';
import { Sources } from './app/sources.ts';
import { StatusBar } from './app/status.ts';
import { Tabs } from './app/tabs.ts';
import { ThemeSwitch } from './app/theme.ts';
import { windowButtons, yieldFocus } from './app/window.ts';
import { Capture, DESKTOP_SOURCE } from './capture/capture.ts';
import { RegionSelector } from './capture/region.ts';
import { VideoTextLayer } from './capture/video-text.ts';
import { initTips } from './lib/tip.ts';
import { $, flash } from './lib/util.ts';
import { AboutPanel } from './panels/about.ts';
import { DictPanel } from './panels/dicts.ts';
import { Keybinds } from './panels/keys.ts';
import { SettingsPanel } from './panels/settings/index.ts';
import { closeSheets } from './panels/sheets.ts';
import { History } from './panes/lines.ts';
import { LookupList } from './panes/lookups.ts';
import { ScenePanel } from './panes/scene.ts';
import { DictionaryPopup } from './text/popup.ts';

const video = $<HTMLVideoElement>('#video');
const btnOcr = $<HTMLButtonElement>('#btn-ocr');
const btnDescribe = $<HTMLButtonElement>('#btn-describe');
const btnAuto = $<HTMLButtonElement>('#btn-auto');

const capture = new Capture(video);
const regions = new RegionSelector(
  $<HTMLCanvasElement>('#overlay'),
  $('#stage-hint'),
);
const history = new History($('#history'));
const scene = new ScenePanel($('#scene'), $('#scene-pane'));
const popup = new DictionaryPopup($('#popup'));
const keybinds = new Keybinds();
const dicts = new DictPanel();
const videoText = new VideoTextLayer($('#video-text'));
const lookups = new LookupList();
const settings = new SettingsPanel();
const status = new StatusBar($('#status'));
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
new ThemeSwitch($('#btn-theme'), $('#theme-icon'), $('#theme-label'));
new AboutPanel();
windowButtons($('#caption'));
popup.yieldFocus = yieldFocus; // a card opened in Anki: its browser may come in front of the app window
initTips();

// What follows the server's status: lookups need a dictionary, the + needs Anki set up, scene descriptions need a key.
status.onStatus = s => {
  popup.enabled = s.dict.loaded;
  popup.ankiEnabled = s.anki.configured;
  dicts.set(s.dict);
  dicts.promptIfEmpty();
  document.body.classList.toggle('no-ai', !s.describe.available); // hides the .ai-only parts
};
settings.onApiKeyChanged = () => {
  void status.refresh();
};
lookups.onCount = n => tabs.setCount(n);

// What happens outside the page: settings changed in another window, a word counted or a scene described through the
// overlay helper, a dictionary build's progress, the text reader starting.
function onServerEvent(ev: ServerEvent): void {
  switch (ev.type) {
    case 'lookup':
    case 'lookups-removed':
      lookups.apply(ev);
      return;
    case 'scene':
      scene.show(ev.text);
      return;
    case 'anki':
      popup.ankiEnabled = ev.configured;
      return;
    case 'anki-backfill':
      settings.apply(ev);
      return;
    case 'dict-settings':
      settings.apply(ev);
      popup.setStyle(ev);
      popup.clearCache(); // cached lookups have the old parts
      return;
    case 'ocr':
      settings.apply(ev);
      void status.refresh();
      return;
    case 'dict':
      dicts.set(ev);
      if (ev.error) flash(`Dictionary: ${ev.error}`, true);
      if (!ev.building.length) {
        popup.clearCache(); // settled: lookups may now find other entries
        void status.refresh();
      }
      return;
    default:
      return ev satisfies never;
  }
}
new EventSource('/api/events').addEventListener(
  'message',
  (m: MessageEvent<string>) => onServerEvent(JSON.parse(m.data) as ServerEvent),
);

const hotkeys = new PageHotkeys(keybinds, {
  run: {
    ocr: () => void reader.read(),
    describe: () => {
      if (status.aiAvailable) void reader.describe(); // no API key: nothing to show
    },
    selectRegion: () => regions.clear(),
    autoOcr: () => reader.toggleAuto(),
  },
  // The text over the video is hoverable only while the key is down, and so are nested lookups in a popup. Releasing it
  // leaves the popups up (as in Desktop mode); a click outside or Esc closes them.
  hold: on => {
    videoText.hold(on);
    popup.hold(on);
  },
  escape: () => {
    popup.hide();
    videoText.clear();
    closeSheets();
  },
  desktopMode: () => capture.source === DESKTOP_SOURCE,
});

video.addEventListener('loadedmetadata', () => {
  if (video.videoWidth && video.videoHeight)
    document.documentElement.style.setProperty(
      '--ar',
      String(video.videoWidth / video.videoHeight),
    );
  regions.draw();
});

// Fullscreen (capture card): only the video and the hoverable text.
$('#btn-fs').addEventListener('click', () => {
  document.documentElement
    .requestFullscreen()
    .catch((e: unknown) => flash(errorMessage(e), true));
});
document.addEventListener('fullscreenchange', () => {
  const fs = document.fullscreenElement !== null;
  document.body.classList.toggle('fs', fs);
  hotkeys.release();
  popup.hide();
  if (fs && !regions.region) flash(MARK_REGION_FULLSCREEN, true);
});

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
