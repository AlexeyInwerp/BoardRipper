#define AppName "DTIT Central Server"
#define AppVersion "0.56.0"
#define AppPublisher "DigitalTest IT"

[Setup]
AppId={{A74B2C33-3C51-4B79-9DBA-92C7D3F16D22}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={autopf}\DTIT Central Server
DefaultGroupName=DTIT Central Server
OutputDir=..\desktop\out-installers
OutputBaseFilename=DTIT-Central-Server-Setup-x64
ArchitecturesInstallIn64BitMode=x64
ArchitecturesAllowed=x64
PrivilegesRequired=admin
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\server.exe
CloseApplications=yes
RestartApplications=no

[Dirs]
Name: "{commonappdata}\DTIT\Central"
Name: "{commonappdata}\DTIT\Central\Vault"
Name: "{commonappdata}\DTIT\Central\Logs"

[Files]
Source: "..\desktop\bin\win32\server.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\desktop\bin\boards.db"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\desktop\bin\licensing-public-config.json"; DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist
Source: "..\desktop\webapp\*"; DestDir: "{app}\static"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "..\scripts\central-server\*.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\scripts\central-server\README.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\scripts\install-central-certificate.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion

[Icons]
Name: "{group}\Start DTIT Central Server"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\Start-DTIT-Central-Server.ps1"""; WorkingDir: "{app}"; IconFilename: "{app}\server.exe"
Name: "{group}\Stop DTIT Central Server"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\Stop-DTIT-Central-Server.ps1"""; WorkingDir: "{app}"
Name: "{group}\Central Server Data Folder"; Filename: "{commonappdata}\DTIT\Central"
Name: "{group}\First Start Guide"; Filename: "{app}\README.txt"

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\Install-Central-Firewall.ps1"""; Flags: runhidden waituntilterminated; StatusMsg: "Configuring the restricted private-LAN firewall rule..."

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -Command ""Get-NetFirewallRule -DisplayName 'DTIT Central LAN TCP 8787' -ErrorAction SilentlyContinue | Remove-NetFirewallRule; Get-NetFirewallRule -DisplayName 'DTIT License LAN TCP 8788' -ErrorAction SilentlyContinue | Remove-NetFirewallRule"""; Flags: runhidden waituntilterminated

[Code]
function InitializeSetup(): Boolean;
begin
  Result := True;
end;
