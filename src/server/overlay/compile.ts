// Compiles a folder of C# 5 sources with the .NET Framework csc.exe that ships with Windows. Used for the overlay helper at
// run time (dev checkouts) and for the helper and the tray launcher by scripts/package.ts. No other imports, so the package
// script can load it without the server's dependencies.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

interface CompileOptions {
  /** Win32 manifest passed to csc. */
  manifest?: string;
  /** .ico embedded as the exe's icon. */
  icon?: string;
  /** Extra framework assemblies, e.g. System.Web.Extensions.dll. */
  refs?: string[];
  /** Files embedded as managed resources: [file, resource name]. */
  resources?: [string, string][];
  /** Extra .cs files compiled along with the folder's, e.g. a generated AssemblyInfo. */
  extraSources?: string[];
}

/** The Windows folder (csc.exe and tar.exe live under it). */
export const WINDIR = process.env.WINDIR ?? 'C:\\Windows';

/** The .cs files in `dir`, sorted. */
export function csSources(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter(f => f.endsWith('.cs'))
    .sort()
    .map(f => path.join(dir, f));
}

/** Compile every .cs file in `srcDir` into the WinForms exe `outExe`. Throws with csc's output on failure. */
export function compileCs(
  srcDir: string,
  outExe: string,
  opts: CompileOptions = {},
): void {
  const csc = path.join(
    WINDIR,
    'Microsoft.NET',
    'Framework64',
    'v4.0.30319',
    'csc.exe',
  );
  if (!fs.existsSync(csc))
    throw new Error('csc.exe (.NET Framework 4) not found');
  fs.mkdirSync(path.dirname(outExe), { recursive: true });
  const refs = [
    'System.Windows.Forms.dll',
    'System.Drawing.dll',
    ...(opts.refs ?? []),
  ];
  try {
    execFileSync(
      csc,
      [
        '/nologo',
        '/target:winexe',
        '/optimize+',
        `/out:${outExe}`,
        ...(opts.manifest ? [`/win32manifest:${opts.manifest}`] : []),
        ...(opts.icon ? [`/win32icon:${opts.icon}`] : []),
        ...(opts.resources ?? []).map(
          ([file, name]) => `/resource:${file},${name}`,
        ),
        ...refs.map(r => `/r:${r}`),
        ...csSources(srcDir),
        ...(opts.extraSources ?? []),
      ],
      { encoding: 'utf8' },
    );
  } catch (e) {
    throw new Error(
      `${path.basename(srcDir)} failed to compile: ${((e as { stdout?: string }).stdout ?? '').trim()}`,
      { cause: e },
    );
  }
}

const MANIFEST = 'Overlay.manifest';

/** Compile the overlay helper in `srcDir` (native/overlay) into `outExe`. */
export function compileOverlay(srcDir: string, outExe: string): void {
  compileCs(srcDir, outExe, {
    manifest: path.join(srcDir, MANIFEST),
    refs: ['System.Web.Extensions.dll'],
  });
}

/**
 * The overlay helper of the app in `root`: bin/overlay.exe, compiled first when a file in native/overlay/ is newer. The
 * packaged app ships it prebuilt, without the sources. Throws with csc's output when the sources don't compile.
 */
export function ensureOverlay(root: string): string {
  const dir = path.join(root, 'native', 'overlay');
  const exe = path.join(root, 'bin', 'overlay.exe');
  if (!fs.existsSync(dir)) return exe;
  const sources = csSources(dir);
  const newest = Math.max(
    ...[...sources, path.join(dir, MANIFEST)].map(f => fs.statSync(f).mtimeMs),
  );
  const built = fs.statSync(exe, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (built >= newest) return exe;
  console.log(`[overlay] compiling native/overlay/ (${sources.length} files)…`);
  compileOverlay(dir, exe);
  return exe;
}
