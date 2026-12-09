; Market Truths installer, built with Inno Setup 6 by scripts\build_windows.ps1.
; Installs for the current Windows user only, so no administrator rights are needed.

#ifndef AppVersion
  #define AppVersion "1.1.0"
#endif
#define AppName "Market Truths"
#define AppExe "MarketTruths.exe"
#define RepoUrl "https://github.com/G105g/market-truths"

[Setup]
AppId={{316E5B58-64B7-4AC2-AA5B-F9DB0CF1B290}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=G105g
AppPublisherURL={#RepoUrl}
AppSupportURL={#RepoUrl}/issues
AppUpdatesURL={#RepoUrl}/releases
VersionInfoVersion={#AppVersion}
VersionInfoProductName={#AppName}
VersionInfoDescription={#AppName} setup
DefaultDirName={localappdata}\Programs\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputDir=..\release
OutputBaseFilename=MarketTruths-Setup-{#AppVersion}
SetupIconFile=..\site\icons\app.ico
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
; The program holds this mutex while it runs, so setup asks you to close it first.
AppMutex=MarketTruths.SingleInstance
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
; A new version replaces the old program files completely. Your data lives elsewhere and is kept.
Type: filesandordirs; Name: "{app}\_internal"

[Files]
; build_windows.ps1 copies README.txt into this folder before compiling.
Source:"..\build\dist\MarketTruths\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"; Comment: "Markets, the economy and the news from public data. No AI."
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent

[Code]
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: String;
begin
  if CurUninstallStep = usPostUninstall then
  begin
    DataDir := ExpandConstant('{localappdata}\MarketTruths');
    if DirExists(DataDir) and (not UninstallSilent) then
      if MsgBox('Also delete the saved data, settings and log in' + #13#10 + DataDir + '?' + #13#10#13#10 +
                'Choose No to keep them for a later install.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(DataDir, True, True, True);
  end;
end;
