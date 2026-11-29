// npm run package: builds the self-contained Windows app in release/Firefly/, zips it into releases/, and (when
// Inno Setup 6 is installed) wraps it in an installer. Layout:
//   release/Firefly/Firefly.exe   tray launcher (native/launcher), with the WebView2 SDK DLLs and NOTICES.txt beside it
//   release/Firefly/app/          node.exe, package.json, src/server + src/shared (.ts, run as they are), static/, dist/,
//                                 native/ocr.ps1, prebuilt bin/overlay.exe, models/meiki(-desktop), production node_modules/
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  WINDIR,
  compileCs,
  compileOverlay,
} from '../src/server/overlay/compile.ts';

// onnxruntime-node ships two GPU providers. MeikiOCR's GPU option uses WebGPU (Dawn on Direct3D 12), which needs
// dxcompiler.dll. DirectML finds no text with these models, so DirectML.dll stays out of the package (18 MB).
const DROP_FROM_ORT = ['DirectML.dll'];
// Nothing at run time reads type declarations, source maps or docs. Licence files stay, whatever their extension.
const DEV_ONLY = /\.(map|d\.ts|d\.mts|d\.cts|md)$/i;
const LICENCE = /^(licen[cs]e|notice|copying)/i;

const ROOT = path.resolve(import.meta.dirname, '..');
const STAGE = path.join(ROOT, 'release', 'Firefly');
const APP = path.join(STAGE, 'app');
const OUT = path.join(ROOT, 'releases');
const { version } = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'),
) as { version: string };

function step(msg: string): void {
  console.log(`\n> ${msg}`);
}

function copy(rel: string, filter?: (src: string) => boolean): void {
  fs.cpSync(path.join(ROOT, rel), path.join(APP, rel), {
    recursive: true,
    ...(filter ? { filter } : {}),
  });
}

/** Every file under `dir`, at any depth. */
function filesUnder(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => path.join(e.parentPath, e.name));
}

function dirSize(dir: string): number {
  return filesUnder(dir).reduce((total, f) => total + fs.statSync(f).size, 0);
}

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function findIscc(): string | null {
  const found = [
    path.join(
      process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
      'Inno Setup 6',
      'ISCC.exe',
    ),
    path.join(
      process.env.ProgramFiles ?? 'C:\\Program Files',
      'Inno Setup 6',
      'ISCC.exe',
    ),
    path.join(
      process.env.LOCALAPPDATA ?? '',
      'Programs',
      'Inno Setup 6',
      'ISCC.exe',
    ),
  ].find(c => fs.existsSync(c));
  if (found) return found;
  try {
    return (
      execSync('where ISCC.exe', {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .split(/\r?\n/)[0]
        ?.trim() || null
    );
  } catch {
    return null;
  }
}

step(`Packaging Firefly Reader ${version}`);
fs.rmSync(path.join(ROOT, 'release'), { recursive: true, force: true });
fs.mkdirSync(APP, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

step('Compiling the web client');
fs.rmSync(path.join(ROOT, 'dist'), { recursive: true, force: true }); // tsc never deletes the output of a removed module
execFileSync(
  process.execPath,
  [
    path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
    '-p',
    path.join(ROOT, 'src', 'web'),
  ],
  { stdio: 'inherit' },
);

step('Copying app files');
for (const rel of [
  'src/server',
  'src/shared',
  'static',
  'native/ocr.ps1',
  'models/meiki',
  'models/meiki-desktop',
  'package.json',
  'package-lock.json',
])
  copy(rel);
copy('dist', src => !src.endsWith('.map'));
fs.copyFileSync(process.execPath, path.join(APP, 'node.exe'));
console.log(`node.exe ${process.version}`);

step('Installing production dependencies');
execSync('npm ci --omit=dev --no-audit --no-fund', {
  cwd: APP,
  stdio: 'inherit',
});
fs.rmSync(path.join(APP, 'package-lock.json'));
// onnxruntime-node carries binaries for every platform; keep Windows x64 only.
const ortBin = path.join(APP, 'node_modules', 'onnxruntime-node', 'bin');
if (fs.existsSync(ortBin)) {
  for (const napi of fs.readdirSync(ortBin)) {
    for (const platform of fs.readdirSync(path.join(ortBin, napi))) {
      for (const arch of fs.readdirSync(path.join(ortBin, napi, platform))) {
        const dir = path.join(ortBin, napi, platform, arch);
        if (platform !== 'win32' || arch !== 'x64')
          fs.rmSync(dir, { recursive: true });
        else
          for (const dll of DROP_FROM_ORT)
            fs.rmSync(path.join(dir, dll), { force: true });
      }
      if (fs.readdirSync(path.join(ortBin, napi, platform)).length === 0)
        fs.rmSync(path.join(ortBin, napi, platform), { recursive: true });
    }
  }
}

// Drop what only development uses, and the SDK's TypeScript sources (about 15 MB together).
for (const f of filesUnder(path.join(APP, 'node_modules')))
  if (DEV_ONLY.test(f) && !LICENCE.test(path.basename(f))) fs.rmSync(f);
fs.rmSync(path.join(APP, 'node_modules', '@anthropic-ai', 'sdk', 'src'), {
  recursive: true,
  force: true,
});

step('Compiling the overlay helper and the launcher');
compileOverlay(
  path.join(ROOT, 'native', 'overlay'),
  path.join(APP, 'bin', 'overlay.exe'),
);
const info = path.join(ROOT, 'release', 'AssemblyInfo.cs');
const numeric = version.split(/[^\d.]/)[0];
fs.writeFileSync(
  info,
  [
    'using System.Reflection;',
    '[assembly: AssemblyTitle("Firefly Reader")]',
    '[assembly: AssemblyProduct("Firefly Reader")]',
    '[assembly: AssemblyDescription("Firefly Reader: a popup dictionary for Japanese anywhere on your screen (OCR, Anki mining)")]',
    `[assembly: AssemblyVersion("${numeric}.0")]`,
    `[assembly: AssemblyFileVersion("${numeric}.0")]`,
    `[assembly: AssemblyInformationalVersion("${version}")]`,
    '',
  ].join('\n'),
);
const icon = path.join(ROOT, 'static', 'icon.ico');
// The launcher's window is WebView2 (native/launcher/AppWindow.cs): its SDK DLLs sit next to Firefly.exe.
const webview2 = path.join(ROOT, 'native', 'launcher', 'webview2');
compileCs(
  path.join(ROOT, 'native', 'launcher'),
  path.join(STAGE, 'Firefly.exe'),
  {
    manifest: path.join(ROOT, 'native', 'launcher', 'Launcher.manifest'),
    icon,
    refs: [
      'Microsoft.Web.WebView2.Core.dll',
      'Microsoft.Web.WebView2.WinForms.dll',
    ].map(f => path.join(webview2, f)),
    resources: [[icon, 'Firefly.icon.ico']],
    // The overlay helper's palettes: the window opens in the page's colour (AppWindow.PageColor).
    extraSources: [info, path.join(ROOT, 'native', 'overlay', 'Theme.cs')],
  },
);
fs.rmSync(info);
for (const f of fs.readdirSync(webview2).filter(f => f.endsWith('.dll')))
  fs.copyFileSync(path.join(webview2, f), path.join(STAGE, f));

fs.writeFileSync(
  path.join(STAGE, 'NOTICES.txt'),
  `Firefly Reader ${version}

Firefly Reader bundles these third-party components:

- Node.js ${process.version} (app\\node.exe), MIT license, https://nodejs.org
- ONNX Runtime (app\\node_modules\\onnxruntime-node), MIT license, https://onnxruntime.ai
- Anthropic TypeScript SDK (app\\node_modules\\@anthropic-ai\\sdk), MIT license
- MeikiOCR models by rtr46 (app\\models\\meiki), LGPL-3.0, https://github.com/rtr46/meikiocr
  and https://huggingface.co/rtr46
- MeikiOCR desktop models (app\\models\\meiki-desktop), LGPL-3.0, trained in
  https://github.com/seanmcbroom/meikiocr with rtr46's models as teachers
- MeikiOCR's pipeline (ported in app\\src\\server\\ocr\\meiki.ts), Apache-2.0, https://github.com/rtr46/meikiocr
- Noto Serif JP (app\\static\\fonts), SIL Open Font License 1.1, see app\\static\\fonts\\OFL.txt
- Microsoft WebView2 SDK (Microsoft.Web.WebView2.*.dll, WebView2Loader.dll), BSD 3-clause license,
  https://www.nuget.org/packages/Microsoft.Web.WebView2

${fs.readFileSync(path.join(webview2, 'LICENSE.txt'), 'utf8').replace(/\r\n/g, '\n').trim()}

Your settings, lookup history and dictionaries live in %APPDATA%\\Firefly (tray icon > Open data folder).
`.replace(/\n/g, '\r\n'),
);

step('Zipping');
const zip = path.join(OUT, `Firefly-${version}-portable.zip`);
fs.rmSync(zip, { force: true });
// Windows' own bsdtar (not Git's GNU tar) writes zip archives.
const tar = path.join(WINDIR, 'System32', 'tar.exe');
execFileSync(
  tar,
  ['-a', '-c', '-f', zip, '-C', path.join(ROOT, 'release'), 'Firefly'],
  { stdio: 'inherit' },
);

step('Building the installer');
const iscc = findIscc();
let setup: string | null = null;
if (iscc) {
  execFileSync(
    iscc,
    [
      '/Q',
      `/DAppVersion=${version}`,
      `/DNumericVersion=${numeric}`,
      `/DSourceDir=${STAGE}`,
      `/DOutputDir=${OUT}`,
      `/DIconFile=${icon}`,
      path.join(ROOT, 'installer', 'firefly.iss'),
    ],
    { stdio: 'inherit' },
  );
  setup = path.join(OUT, `Firefly-${version}-setup.exe`);
} else {
  console.log(
    'Inno Setup 6 not found, so no installer was built. Install it with: winget install JRSoftware.InnoSetup',
  );
}

step('Done');
console.log(`${path.relative(ROOT, STAGE)}  ${mb(dirSize(STAGE))}`);
console.log(`${path.relative(ROOT, zip)}  ${mb(fs.statSync(zip).size)}`);
if (setup && fs.existsSync(setup))
  console.log(`${path.relative(ROOT, setup)}  ${mb(fs.statSync(setup).size)}`);
