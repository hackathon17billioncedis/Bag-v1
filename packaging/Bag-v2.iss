; Bag-v2 Desktop installer (Inno Setup 6). Ships ONLY the Tauri exe + icon.
; Secrets/DATABASE_URL are never bundled. Service install is a separate admin step.
#define MyAppName "Bag-v2"
#define MyAppVersion "2.0.0"
#define MyAppExeName "bag-v2.exe"

[Setup]
AppId={{B7C4E9D2-5A61-4F83-A2C8-3D9E1F6B7C4A}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher=Bag-v2
DefaultDirName={autopf}\Bag-v2
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=C:\Users\Bag-5\Downloads
OutputBaseFilename=Bag-v2-Setup-{#MyAppVersion}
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
Name: "{autoprograms}\Bag-v2"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\Bag-v2"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName,'&','&&')}}"; Flags: nowait postinstall skipifsilent
