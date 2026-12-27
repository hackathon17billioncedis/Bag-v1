; Bag-v1 Desktop installer (Inno Setup 6). Ships ONLY the Tauri exe + icon.
; Secrets/DATABASE_URL are never bundled. Service install is a separate admin step.
#define MyAppName "Bag-v1"
#define MyAppVersion "1.0.1"
#define MyAppExeName "bag-v1.exe"

[Setup]
AppId={{8F3E2A1B-4C5D-4E6F-9A0B-1C2D3E4F5A6B}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher=Bag-v1
DefaultDirName={autopf}\Bag-v1
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=C:\Users\Bag-5\Downloads
OutputBaseFilename=Bag-v1-Setup-{#MyAppVersion}
Compression=lzma
SolidCompression=yes
WizardStyle=modern

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "..\desktop\tauri\target\release\{#MyAppExeName}"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\desktop\tauri\icons\icon.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Bag-v1"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\Bag-v1"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName,'&','&&')}}"; Flags: nowait postinstall skipifsilent
