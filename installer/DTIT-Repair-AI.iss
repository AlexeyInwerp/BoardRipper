#define MyAppName "DTIT Repair AI"
#ifndef AppVersion
  #define AppVersion "0.56.0"
#endif

[Setup]
AppId={{9C4E82C1-7B43-4E7B-A68C-9D5A4E9D2D61}
AppName={#MyAppName}
AppVersion={#AppVersion}
AppPublisher=DigitalTest IT
AppPublisherURL=https://github.com/digitaltestkolkata/DTIT_BoardRipper
AppSupportURL=https://github.com/digitaltestkolkata/DTIT_BoardRipper/issues
DefaultDirName={autopf}\DTIT Repair AI
DefaultGroupName=DTIT Repair AI
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesInstallIn64BitMode=x64
ArchitecturesAllowed=x64
OutputDir=..\dist-installer
OutputBaseFilename=DTIT-Repair-AI-Setup-x64
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=DTIT Repair AI
Uninstallable=yes
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Additional shortcuts:"; Flags: unchecked

[Files]
Source: "..\desktop\out-win\BoardRipper-win32-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\LICENSE"; DestDir: "{app}\licenses"; Flags: ignoreversion
Source: "..\NOTICE.md"; DestDir: "{app}\licenses"; Flags: ignoreversion
Source: "..\THIRD_PARTY.md"; DestDir: "{app}\licenses"; Flags: ignoreversion
Source: "..\CHANGES.md"; DestDir: "{app}\licenses"; Flags: ignoreversion

[Icons]
Name: "{group}\DTIT Repair AI"; Filename: "{app}\BoardRipper.exe"
Name: "{autodesktop}\DTIT Repair AI"; Filename: "{app}\BoardRipper.exe"; Tasks: desktopicon
Name: "{group}\Uninstall DTIT Repair AI"; Filename: "{uninstallexe}"

[Run]
Filename: "{app}\BoardRipper.exe"; Description: "Launch DTIT Repair AI"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
; User data is intentionally stored outside {app}; uninstall must preserve it.
