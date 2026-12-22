#define MyAppName "BoardRipper"
#ifndef MyAppVersion
  #define MyAppVersion "0.56.0"
#endif
#define MyAppPublisher "BoardRipper"
#define MyAppExeName "BoardRipper.exe"

[Setup]
AppId={{B6F0D0E1-7B93-4E8A-9C2A-6F8C9E6B5A21}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={autopf}\BoardRipper
DefaultGroupName={#MyAppName}
OutputDir=..\out-win
OutputBaseFilename=BoardRipper-Setup-v{#MyAppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesInstallIn64BitMode=x64
PrivilegesRequired=admin
UninstallDisplayIcon={app}\{#MyAppExeName}

[Files]
Source: "..\out-win\BoardRipper-win32-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\BoardRipper"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\BoardRipper"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Additional icons:"

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "Launch BoardRipper"; Flags: postinstall nowait skipifsilent
