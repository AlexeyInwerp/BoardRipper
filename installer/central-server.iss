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
Name: "{commonappdata}\DTIT\License"
Name: "{commonappdata}\DTIT\License\Logs"

[Files]
Source: "..\desktop\bin\win32\server.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\desktop\bin\win32\license-server.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\desktop\bin\win32\license-keygen.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\desktop\bin\win32\license-certgen.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\desktop\bin\boards.db"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\desktop\bin\licensing-public-config.json"; DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist
Source: "..\desktop\webapp\*"; DestDir: "{app}\static"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "..\scripts\central-server\*.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\scripts\central-server\README.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\scripts\install-central-certificate.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\scripts\license-server\*.ps1"; DestDir: "{app}\license"; Flags: ignoreversion
Source: "..\scripts\license-server\README.txt"; DestDir: "{app}\license"; Flags: ignoreversion

[Icons]
Name: "{group}\Start DTIT Central Server"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\Start-DTIT-Central-Server.ps1"""; WorkingDir: "{app}"; IconFilename: "{app}\server.exe"
Name: "{group}\Central Server Network Status"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\Get-DTIT-Central-Network.ps1"""; WorkingDir: "{app}"
Name: "{group}\Stop DTIT Central Server"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\Stop-DTIT-Central-Server.ps1"""; WorkingDir: "{app}"
Name: "{group}\Initialize DTIT License Server"; Filename: "powershell.exe"; Parameters: "-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\license\Initialize-DTIT-License-Server-UI.ps1"""; WorkingDir: "{app}"
Name: "{group}\Start DTIT License Server"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\license\Start-DTIT-License-Server.ps1"""; WorkingDir: "{app}"
Name: "{group}\Export License Server Certificate"; Filename: "powershell.exe"; Parameters: "-NoProfile -STA -ExecutionPolicy Bypass -File ""{app}\license\Export-DTIT-License-Certificate-UI.ps1"""; WorkingDir: "{app}"
Name: "{group}\Export Central Server Certificate"; Filename: "powershell.exe"; Parameters: "-NoProfile -STA -ExecutionPolicy Bypass -File ""{app}\scripts\Export-DTIT-Central-Certificate-UI.ps1"""; WorkingDir: "{app}"
Name: "{group}\Open Central Server Manager"; Filename: "powershell.exe"; Parameters: "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\scripts\Open-DTIT-Central-Manager.ps1"""; WorkingDir: "{app}"
Name: "{group}\Backup Central Server"; Filename: "powershell.exe"; Parameters: "-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\scripts\Backup-DTIT-Central-UI.ps1"""; WorkingDir: "{app}"
Name: "{group}\Restore Central Server"; Filename: "powershell.exe"; Parameters: "-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\scripts\Restore-DTIT-Central-UI.ps1"""; WorkingDir: "{app}"
Name: "{group}\Stop DTIT License Server"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\license\Stop-DTIT-License-Server.ps1"""; WorkingDir: "{app}"
Name: "{group}\Central Server Data Folder"; Filename: "{commonappdata}\DTIT\Central"
Name: "{group}\License Server Data Folder"; Filename: "{commonappdata}\DTIT\License"
Name: "{group}\First Start Guide"; Filename: "{app}\README.txt"

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\Install-Central-Firewall.ps1"""; Flags: runhidden waituntilterminated; StatusMsg: "Configuring Central Server private-LAN firewall..."
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\license\Install-DTIT-License-Firewall.ps1"""; Flags: runhidden waituntilterminated; StatusMsg: "Configuring License Server private-LAN firewall..."
Filename: "powershell.exe"; Parameters: "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\scripts\Start-DTIT-Central-Server.ps1"""; Flags: runhidden waituntilterminated; StatusMsg: "Starting DTIT Central Server..."
Filename: "powershell.exe"; Parameters: "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\license\Start-DTIT-License-Server-IfReady.ps1"""; Flags: runhidden waituntilterminated; StatusMsg: "Starting an already-provisioned License Server..."

[UninstallRun]
; Stop background processes before removing the installed binaries. ProgramData
; databases, Vault files, certificates and signing keys are intentionally preserved.
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\Stop-DTIT-Central-Server.ps1"""; Flags: runhidden waituntilterminated
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\license\Stop-DTIT-License-Server.ps1"""; Flags: runhidden waituntilterminated
Filename: "powershell.exe"; Parameters: "-NoProfile -Command ""Get-NetFirewallRule -DisplayName 'DTIT Central LAN TCP 8787' -ErrorAction SilentlyContinue | Remove-NetFirewallRule; Get-NetFirewallRule -DisplayName 'DTIT License LAN TCP 8788' -ErrorAction SilentlyContinue | Remove-NetFirewallRule"""; Flags: runhidden waituntilterminated

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
  PowerShellExe: String;
  StopScript: String;
begin
  Result := '';
  PowerShellExe := ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe');

  { Stop existing processes before replacing locked binaries during upgrade.
    On a first install the old scripts do not exist, so this is a no-op. }
  StopScript := ExpandConstant('{app}\scripts\Stop-DTIT-Central-Server.ps1');
  if FileExists(StopScript) then begin
    if not Exec(PowerShellExe, '-NoProfile -ExecutionPolicy Bypass -File "' + StopScript + '"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then begin
      Result := 'Could not start the Central Server stop operation. Close DTIT Central Server and retry.';
      exit;
    end;
    if ResultCode <> 0 then begin
      Result := 'Central Server could not be stopped safely. Review its process state before upgrading.';
      exit;
    end;
  end;

  StopScript := ExpandConstant('{app}\license\Stop-DTIT-License-Server.ps1');
  if FileExists(StopScript) then begin
    if not Exec(PowerShellExe, '-NoProfile -ExecutionPolicy Bypass -File "' + StopScript + '"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then begin
      Result := 'Could not start the License Server stop operation. Close DTIT License Server and retry.';
      exit;
    end;
    if ResultCode <> 0 then begin
      Result := 'License Server could not be stopped safely. Review its process state before upgrading.';
      exit;
    end;
  end;
end;

function InitializeSetup(): Boolean;
begin
  Result := True;
end;
