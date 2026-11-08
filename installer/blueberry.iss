; Blueberry installer (Inno Setup 6). Built by `npm run package`, which passes the defines below; it packs the
; folder that script stages (release\Blueberry). Per-user install, no admin rights needed.
; User data (%APPDATA%\Blueberry: settings, lookup history, dictionaries) is never touched, so it survives upgrades
; and uninstalling.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\release\Blueberry"
#endif
#ifndef OutputDir
  #define OutputDir "..\releases"
#endif
#ifndef IconFile
  #define IconFile "..\static\icon.ico"
#endif

[Setup]
AppId={{C80131E9-3068-419E-A262-1E37E2577055}
AppName=Blueberry
AppVersion={#AppVersion}
AppVerName=Blueberry {#AppVersion}
VersionInfoVersion={#AppVersion}
VersionInfoProductName=Blueberry
DefaultDirName={localappdata}\Programs\Blueberry
DefaultGroupName=Blueberry
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=Blueberry-{#AppVersion}-setup
SetupIconFile={#IconFile}
UninstallDisplayIcon={app}\Blueberry.exe
UninstallDisplayName=Blueberry
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; A running Blueberry is asked to quit (see PrepareToInstall and [UninstallRun]), so no "close it first" prompt.
CloseApplications=no

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "startup"; Description: "Start Blueberry with Windows (it waits in the tray)"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
; Upgrades replace the app files wholesale, so files dropped from a newer version don't linger.
Type: filesandordirs; Name: "{app}\app"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Blueberry"; Filename: "{app}\Blueberry.exe"
Name: "{autodesktop}\Blueberry"; Filename: "{app}\Blueberry.exe"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "Blueberry"; \
  ValueData: """{app}\Blueberry.exe"" --background"; Tasks: startup; Flags: uninsdeletevalue

[Run]
Filename: "{app}\Blueberry.exe"; Description: "{cm:LaunchProgram,Blueberry}"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\Blueberry.exe"; Parameters: "--quit"; Flags: runhidden waituntilterminated; RunOnceId: "QuitBlueberry"

[Code]
// Before upgrading, ask a running Blueberry to quit and wait for it (it flushes the lookup history and stops the overlay).
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Exe: String;
  Code: Integer;
begin
  Exe := ExpandConstant('{app}\Blueberry.exe');
  if FileExists(Exe) then
    Exec(Exe, '--quit', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := '';
end;

// "Start with Windows" can also be turned on from the app's Settings, which the [Registry] entry does not know about, so the
// uninstaller removes the Run value itself, but only when it starts this copy (a portable copy elsewhere keeps its own).
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  RunKey, Value: String;
begin
  if CurUninstallStep <> usUninstall then Exit;
  RunKey := 'Software\Microsoft\Windows\CurrentVersion\Run';
  if RegQueryStringValue(HKEY_CURRENT_USER, RunKey, 'Blueberry', Value)
    and (Pos(Lowercase(ExpandConstant('{app}\Blueberry.exe')), Lowercase(Value)) > 0) then
    RegDeleteValue(HKEY_CURRENT_USER, RunKey, 'Blueberry');
end;
