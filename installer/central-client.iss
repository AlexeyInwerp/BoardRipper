#define AppName "DTIT AI REPAIR Client"
#define AppVersion "0.56.0"
#define AppPublisher "DigitalTest IT"

[Setup]
AppId={{D94E7F21-7F51-4E43-A88A-8E4B2F05A810}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={localappdata}\Programs\DTIT AI REPAIR Client
DefaultGroupName=DTIT AI REPAIR
OutputDir=..\desktop\out-installers
OutputBaseFilename=DTIT-AI-REPAIR-Client-Setup-x64
ArchitecturesInstallIn64BitMode=x64
ArchitecturesAllowed=x64
PrivilegesRequired=lowest
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\DTIT Repair AI.exe
CloseApplications=yes
RestartApplications=no

[Files]
Source: "..\desktop\out-win\DTIT Repair AI-win32-x64\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "..\scripts\install-central-certificate.ps1"; DestDir: "{app}\tools"; Flags: ignoreversion
Source: "..\scripts\license-server\Install-DTIT-License-Certificate-UI.ps1"; DestDir: "{app}\tools"; Flags: ignoreversion
Source: "..\scripts\central-server\Install-DTIT-Central-Certificate-UI.ps1"; DestDir: "{app}\tools"; Flags: ignoreversion

[Icons]
Name: "{group}\DTIT AI REPAIR Client"; Filename: "{app}\DTIT Repair AI.exe"
Name: "{group}\Trust DTIT License Server Certificate"; Filename: "powershell.exe"; Parameters: "-NoProfile -STA -ExecutionPolicy Bypass -File ""{app}\tools\Install-DTIT-License-Certificate-UI.ps1"""; WorkingDir: "{app}"
Name: "{group}\Trust DTIT Central Server Certificate"; Filename: "powershell.exe"; Parameters: "-NoProfile -STA -ExecutionPolicy Bypass -File ""{app}\tools\Install-DTIT-Central-Certificate-UI.ps1"""; WorkingDir: "{app}"
Name: "{autodesktop}\DTIT AI REPAIR Client"; Filename: "{app}\DTIT Repair AI.exe"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional shortcuts:"; Flags: unchecked
