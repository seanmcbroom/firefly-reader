; Yomiberry installer (Inno Setup 6). Built by `npm run package`, which passes the defines below; it packs the
; folder that script stages (release\Yomiberry). Per-user install, no admin rights needed.
; User data (%APPDATA%\Yomiberry: settings, lookup history, dictionaries) is never touched, so it survives upgrades
; and uninstalling.
;
; The app was called Blueberry up to 0.3. The AppId is unchanged, so this upgrades a Blueberry install in place (in
; its old folder): it removes Blueberry.exe and its shortcuts and moves a "Blueberry" Run value over to "Yomiberry".
; The launcher moves %APPDATA%\Blueberry to %APPDATA%\Yomiberry the first time it starts.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\release\Yomiberry"
#endif
#ifndef OutputDir
  #define OutputDir "..\releases"
#endif
#ifndef IconFile
  #define IconFile "..\static\icon.ico"
#endif

[Setup]
AppId={{C80131E9-3068-419E-A262-1E37E2577055}
AppName=Yomiberry
AppVersion={#AppVersion}
AppVerName=Yomiberry {#AppVersion}
VersionInfoVersion={#AppVersion}
VersionInfoProductName=Yomiberry
DefaultDirName={localappdata}\Programs\Yomiberry
DefaultGroupName=Yomiberry
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=Yomiberry-{#AppVersion}-setup
SetupIconFile={#IconFile}
UninstallDisplayIcon={app}\Yomiberry.exe
UninstallDisplayName=Yomiberry
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; A running Yomiberry is asked to quit (see PrepareToInstall and [UninstallRun]), so no "close it first" prompt.
CloseApplications=no

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "startup"; Description: "Start Yomiberry with Windows (it waits in the tray)"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
; Upgrades replace the app files wholesale, so files dropped from a newer version don't linger.
Type: filesandordirs; Name: "{app}\app"
; Left by Blueberry, the app's name up to 0.3.
Type: files; Name: "{app}\Blueberry.exe"
Type: files; Name: "{autoprograms}\Blueberry.lnk"
Type: files; Name: "{autodesktop}\Blueberry.lnk"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Yomiberry"; Filename: "{app}\Yomiberry.exe"; Comment: "Read Japanese anywhere on your screen"
Name: "{autodesktop}\Yomiberry"; Filename: "{app}\Yomiberry.exe"; Comment: "Read Japanese anywhere on your screen"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "Yomiberry"; \
  ValueData: """{app}\Yomiberry.exe"" --background"; Tasks: startup; Flags: uninsdeletevalue

[Run]
Filename: "{app}\Yomiberry.exe"; Description: "{cm:LaunchProgram,Yomiberry}"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\Yomiberry.exe"; Parameters: "--quit"; Flags: runhidden waituntilterminated; RunOnceId: "QuitYomiberry"

[Code]
const
  RunKey = 'Software\Microsoft\Windows\CurrentVersion\Run';

// Whether a Run value starts this copy's Exe (a portable copy elsewhere keeps its own).
function StartsThisCopy(Value, Exe: String): Boolean;
begin
  Result := Pos(Lowercase(ExpandConstant('{app}\') + Exe), Lowercase(Value)) > 0;
end;

// Before upgrading, ask a running Yomiberry to quit and wait for it (it flushes the lookup history and stops the overlay).
// Blueberry.exe and Yomiberry.exe share their single-instance mutex, so either one's --quit stops whichever is running.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Exe: String;
  Code: Integer;
begin
  Exe := ExpandConstant('{app}\Yomiberry.exe');
  if not FileExists(Exe) then
    Exe := ExpandConstant('{app}\Blueberry.exe'); // installed before the rename
  if FileExists(Exe) then
    Exec(Exe, '--quit', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := '';
end;

// "Start with Windows" from before the rename: Blueberry.exe is gone now, so point the value at Yomiberry.exe.
procedure CurStepChanged(CurStep: TSetupStep);
var
  Value: String;
begin
  if CurStep <> ssPostInstall then Exit;
  if RegQueryStringValue(HKEY_CURRENT_USER, RunKey, 'Blueberry', Value) and StartsThisCopy(Value, 'Blueberry.exe') then
  begin
    RegDeleteValue(HKEY_CURRENT_USER, RunKey, 'Blueberry');
    RegWriteStringValue(HKEY_CURRENT_USER, RunKey, 'Yomiberry', '"' + ExpandConstant('{app}\Yomiberry.exe') + '" --background');
  end;
end;

// "Start with Windows" can also be turned on from the app's Settings, which the [Registry] entry does not know about, so the
// uninstaller removes the Run value itself, but only when it starts this copy.
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Value: String;
begin
  if CurUninstallStep <> usUninstall then Exit;
  if RegQueryStringValue(HKEY_CURRENT_USER, RunKey, 'Yomiberry', Value) and StartsThisCopy(Value, 'Yomiberry.exe') then
    RegDeleteValue(HKEY_CURRENT_USER, RunKey, 'Yomiberry');
  if RegQueryStringValue(HKEY_CURRENT_USER, RunKey, 'Blueberry', Value) and StartsThisCopy(Value, 'Blueberry.exe') then
    RegDeleteValue(HKEY_CURRENT_USER, RunKey, 'Blueberry');
end;
