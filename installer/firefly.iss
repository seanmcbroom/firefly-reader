; Firefly Reader installer (Inno Setup 6). Built by `npm run package`, which passes the defines below; it packs the
; folder that script stages (release\Firefly). Per-user install, no admin rights needed.
; User data (%APPDATA%\Firefly: settings, lookup history, dictionaries) is never touched, so it survives upgrades
; and uninstalling.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
; The file version must be numbers only ("0.5.0" for a "0.5.0-beta.1" release).
#ifndef NumericVersion
  #define NumericVersion AppVersion
#endif
#ifndef SourceDir
  #define SourceDir "..\release\Firefly"
#endif
#ifndef OutputDir
  #define OutputDir "..\releases"
#endif
#ifndef IconFile
  #define IconFile "..\static\icon.ico"
#endif

[Setup]
AppId={{AAD398FB-F973-47C5-B83D-3356FE3C0F4A}
AppName=Firefly Reader
AppVersion={#AppVersion}
AppVerName=Firefly Reader {#AppVersion}
VersionInfoVersion={#NumericVersion}
VersionInfoProductName=Firefly Reader
DefaultDirName={localappdata}\Programs\Firefly
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=Firefly-{#AppVersion}-setup
SetupIconFile={#IconFile}
UninstallDisplayIcon={app}\Firefly.exe
UninstallDisplayName=Firefly Reader
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; A running Firefly is asked to quit (see PrepareToInstall and [UninstallRun]), so no "close it first" prompt.
CloseApplications=no

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "startup"; Description: "Start Firefly with Windows (it waits in the tray)"; GroupDescription: "Other:"; Flags: unchecked

[InstallDelete]
; Upgrades replace the app files wholesale, so files dropped from a newer version don't linger.
Type: filesandordirs; Name: "{app}\app"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Firefly Reader"; Filename: "{app}\Firefly.exe"; Comment: "A popup dictionary for Japanese anywhere on your screen"
Name: "{autodesktop}\Firefly Reader"; Filename: "{app}\Firefly.exe"; Comment: "A popup dictionary for Japanese anywhere on your screen"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "Firefly"; \
  ValueData: """{app}\Firefly.exe"" --background"; Tasks: startup; Flags: uninsdeletevalue

[Run]
; Through Explorer, not started from Setup: Setup can run with Windows' "prefer System32 images" DLL policy (from Setup
; itself or from what started it), which every process it starts inherits and can't turn off. With it, Windows takes
; System32's stub onnxruntime.dll over MeikiOCR's own, and MeikiOCR fails with "not a valid Win32 application". A
; program Explorer starts doesn't inherit it. (docs/packaging.md)
Filename: "{win}\explorer.exe"; Parameters: """{app}\Firefly.exe"""; Description: "{cm:LaunchProgram,Firefly Reader}"; Flags: nowait postinstall skipifsilent
; Settings > Update runs Setup silently with /UPDATE=1 (src/server/update.ts): start the new version again.
Filename: "{win}\explorer.exe"; Parameters: """{app}\Firefly.exe"""; Flags: nowait; Check: IsUpdate

[UninstallRun]
Filename: "{app}\Firefly.exe"; Parameters: "--quit"; Flags: runhidden waituntilterminated; RunOnceId: "QuitFirefly"

[Code]
const
  RunKey = 'Software\Microsoft\Windows\CurrentVersion\Run';

function IsUpdate: Boolean;
begin
  Result := ExpandConstant('{param:update|0}') = '1';
end;

// Before upgrading, ask a running Firefly to quit and wait for it (it flushes the lookup history and stops the overlay).
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  if FileExists(ExpandConstant('{app}\Firefly.exe')) then
    Exec(ExpandConstant('{app}\Firefly.exe'), '--quit', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := '';
end;

// "Start with Windows" can also be turned on from the app's Settings, which the [Registry] entry does not know about, so the
// uninstaller removes the Run value itself, but only when it starts this copy (a portable copy elsewhere keeps its own).
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Value: String;
begin
  if CurUninstallStep <> usUninstall then Exit;
  if RegQueryStringValue(HKEY_CURRENT_USER, RunKey, 'Firefly', Value) and
     (Pos(Lowercase(ExpandConstant('{app}\Firefly.exe')), Lowercase(Value)) > 0) then
    RegDeleteValue(HKEY_CURRENT_USER, RunKey, 'Firefly');
end;
