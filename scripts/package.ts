// npm run package: builds the self-contained Windows app in release/Blueberry/, zips it into releases/, and (when
// Inno Setup 6 is installed) wraps it in an installer. Layout:
//   release/Blueberry/Blueberry.exe   tray launcher (native/launcher)
//   release/Blueberry/app/            node.exe, server .ts sources, static/, dist/, prebuilt bin/overlay.exe, models/, node_modules/
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { compileCs, compileOverlay } from '../src/server/overlay/compile.ts';

// onnxruntime-node ships DirectML for GPU use; Meiki runs on the CPU (DirectML finds no text with these models), and it
// loads fine without these two DLLs, so they stay out of the package (36 MB).
const DROP_FROM_ORT = ['DirectML.dll', 'dxcompiler.dll'];

const ROOT = path.resolve(import.meta.dirname, '..');
const STAGE = path.join(ROOT, 'release', 'Blueberry');
const APP = path.join(STAGE, 'app');
const OUT = path.join(ROOT, 'releases');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string };

function step(msg: string): void { console.log(`\n> ${msg}`); }

function copy(rel: string, filter?: (src: string) => boolean): void {
  fs.cpSync(path.join(ROOT, rel), path.join(APP, rel), { recursive: true, ...(filter ? { filter } : {}) });
}

function dirSize(dir: string): number {
  let total = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? dirSize(p) : fs.statSync(p).size;
  }
  return total;
}

function mb(bytes: number): string { return `${(bytes / 1024 / 1024).toFixed(1)} MB`; }

function findIscc(): string | null {
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Inno Setup 6', 'ISCC.exe'),
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Inno Setup 6', 'ISCC.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  try {
    return execSync('where ISCC.exe', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/)[0]?.trim() || null;
  } catch {
    return null;
  }
}

step(`Packaging Blueberry ${version}`);
fs.rmSync(path.join(ROOT, 'release'), { recursive: true, force: true });
fs.mkdirSync(APP, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

step('Compiling the web client');
execFileSync(process.execPath, [path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', path.join(ROOT, 'src', 'web')], { stdio: 'inherit' });

step('Copying app files');
for (const rel of ['src/server', 'src/shared', 'static', 'native/ocr.ps1', 'models/meiki', 'package.json', 'package-lock.json']) copy(rel);
copy('dist', (src) => !src.endsWith('.map'));
fs.copyFileSync(process.execPath, path.join(APP, 'node.exe'));
console.log(`node.exe ${process.version}`);

step('Installing production dependencies');
execSync('npm ci --omit=dev --no-audit --no-fund', { cwd: APP, stdio: 'inherit' });
fs.rmSync(path.join(APP, 'package-lock.json'));
// onnxruntime-node carries binaries for every platform; keep Windows x64 only.
const ortBin = path.join(APP, 'node_modules', 'onnxruntime-node', 'bin');
if (fs.existsSync(ortBin)) {
  for (const napi of fs.readdirSync(ortBin)) {
    for (const platform of fs.readdirSync(path.join(ortBin, napi))) {
      for (const arch of fs.readdirSync(path.join(ortBin, napi, platform))) {
        const dir = path.join(ortBin, napi, platform, arch);
        if (platform !== 'win32' || arch !== 'x64') fs.rmSync(dir, { recursive: true });
        else for (const dll of DROP_FROM_ORT) fs.rmSync(path.join(dir, dll), { force: true });
      }
      if (fs.readdirSync(path.join(ortBin, napi, platform)).length === 0) fs.rmSync(path.join(ortBin, napi, platform), { recursive: true });
    }
  }
}

// Nothing at run time reads type declarations, source maps, docs, or the SDK's TypeScript sources (about 15 MB).
const DEV_ONLY = /\.(map|d\.ts|d\.mts|d\.cts|md)$/i;
function prune(dir: string): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) prune(p);
    else if (DEV_ONLY.test(e.name)) fs.rmSync(p);
  }
}
prune(path.join(APP, 'node_modules'));
fs.rmSync(path.join(APP, 'node_modules', '@anthropic-ai', 'sdk', 'src'), { recursive: true, force: true });

step('Compiling the overlay helper and the launcher');
compileOverlay(path.join(ROOT, 'native', 'overlay'), path.join(APP, 'bin', 'overlay.exe'));
const info = path.join(ROOT, 'release', 'AssemblyInfo.cs');
const numeric = version.split(/[^\d.]/)[0];
fs.writeFileSync(info, [
  'using System.Reflection;',
  '[assembly: AssemblyTitle("Blueberry")]',
  '[assembly: AssemblyProduct("Blueberry")]',
  '[assembly: AssemblyDescription("Blueberry: OCR and a popup dictionary for learning Japanese with games")]',
  `[assembly: AssemblyVersion("${numeric}.0")]`,
  `[assembly: AssemblyFileVersion("${numeric}.0")]`,
  `[assembly: AssemblyInformationalVersion("${version}")]`,
  '',
].join('\n'));
const icon = path.join(ROOT, 'static', 'icon.ico');
compileCs(path.join(ROOT, 'native', 'launcher'), path.join(STAGE, 'Blueberry.exe'), {
  manifest: path.join(ROOT, 'native', 'launcher', 'Launcher.manifest'),
  icon,
  resources: [[icon, 'Blueberry.icon.ico']],
  extraSources: [info],
});
fs.rmSync(info);

fs.writeFileSync(path.join(STAGE, 'NOTICES.txt'), `Blueberry ${version}

Blueberry bundles these third-party components:

- Node.js ${process.version} (app\\node.exe), MIT license, https://nodejs.org
- ONNX Runtime (app\\node_modules\\onnxruntime-node), MIT license, https://onnxruntime.ai
- Anthropic TypeScript SDK (app\\node_modules\\@anthropic-ai\\sdk), MIT license
- MeikiOCR models (app\\models\\meiki), LGPL-3.0, https://github.com/rtr46/meikiocr
  and https://huggingface.co/rtr46
- Noto Serif JP (app\\static\\fonts), SIL Open Font License 1.1, see app\\static\\fonts\\OFL.txt

Your settings, lookup history and dictionaries live in %APPDATA%\\Blueberry (tray icon > Open data folder).
`.replace(/\n/g, '\r\n'));

step('Zipping');
const zip = path.join(OUT, `Blueberry-${version}-portable.zip`);
fs.rmSync(zip, { force: true });
// Windows' own bsdtar (not Git's GNU tar) writes zip archives.
const tar = path.join(process.env.WINDIR ?? 'C:\\Windows', 'System32', 'tar.exe');
execFileSync(tar, ['-a', '-c', '-f', zip, '-C', path.join(ROOT, 'release'), 'Blueberry'], { stdio: 'inherit' });

step('Building the installer');
const iscc = findIscc();
let setup: string | null = null;
if (iscc) {
  execFileSync(iscc, ['/Q', `/DAppVersion=${version}`, `/DSourceDir=${STAGE}`, `/DOutputDir=${OUT}`, `/DIconFile=${icon}`,
    path.join(ROOT, 'installer', 'blueberry.iss')], { stdio: 'inherit' });
  setup = path.join(OUT, `Blueberry-${version}-setup.exe`);
} else {
  console.log('Inno Setup 6 not found, so no installer was built. Install it with: winget install JRSoftware.InnoSetup');
}

step('Done');
console.log(`${path.relative(ROOT, STAGE)}  ${mb(dirSize(STAGE))}`);
console.log(`${path.relative(ROOT, zip)}  ${mb(fs.statSync(zip).size)}`);
if (setup && fs.existsSync(setup)) console.log(`${path.relative(ROOT, setup)}  ${mb(fs.statSync(setup).size)}`);
