<#
.SYNOPSIS
  Build Market Truths for Windows: the program folder, a portable ZIP and the installer.

.DESCRIPTION
  Runs the tests, freezes app\main.py with PyInstaller (one folder, no console window),
  checks the result with --selftest, zips it, and compiles installer\MarketTruths.iss
  with Inno Setup 6. Everything lands in release\, with SHA256SUMS.txt.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\build_windows.ps1
#>
param(
  [switch]$SkipTests,
  [switch]$SkipSelfTest,
  [switch]$SkipInstaller
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Find-Python {
  if ($env:PYTHON -and (Test-Path $env:PYTHON)) { return $env:PYTHON }
  $local = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\python.exe'
  if (Test-Path $local) { return $local }
  $cmd = Get-Command python -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source -notlike '*WindowsApps*') { return $cmd.Source }
  throw 'Python 3.12 not found. Install it, or set $env:PYTHON to the full path of python.exe.'
}

function Find-Iscc {
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'),
    (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe'))
  foreach ($p in $candidates) { if ($p -and (Test-Path $p)) { return $p } }
  throw 'Inno Setup 6 not found. Install it with: winget install JRSoftware.InnoSetup'
}

# Native tools write progress to stderr; judge them by exit code only.
function Invoke-Checked([string]$exe, [string[]]$argv) {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $exe @argv } finally { $ErrorActionPreference = $old }
  if ($LASTEXITCODE -ne 0) { throw "$([IO.Path]::GetFileName($exe)) failed with exit code $LASTEXITCODE" }
}

$py = Find-Python
$version = (& $py -c 'from engine import __version__; print(__version__)').Trim()
Write-Host "Market Truths $version" -ForegroundColor Cyan

if (-not $SkipTests) {
  Write-Host '== Tests' -ForegroundColor Cyan
  Invoke-Checked $py @('-m', 'unittest', 'discover', '-s', 'tests', '-t', '.')
}

Write-Host '== Program folder (PyInstaller)' -ForegroundColor Cyan
$build = Join-Path $root 'build'
$dist = Join-Path $build 'dist'
$app = Join-Path $dist 'MarketTruths'
$site = Join-Path $root 'site'
if (Test-Path $app) { Remove-Item -Recurse -Force $app }
$versionFile = Join-Path $build 'version_info.txt'
Invoke-Checked $py @((Join-Path $root 'scripts\make_version_file.py'), $versionFile)
Invoke-Checked $py @('-m', 'PyInstaller', '--noconfirm', '--clean', '--log-level', 'WARN',
  '--onedir', '--windowed', '--name', 'MarketTruths',
  '--icon', (Join-Path $site 'icons\app.ico'),
  '--version-file', $versionFile,
  '--add-data', "$site;site",
  '--add-data', "$(Join-Path $root 'engine\data');engine\data",
  '--paths', $root,
  '--exclude-module', 'tkinter',
  '--distpath', $dist, '--workpath', (Join-Path $build 'work'), '--specpath', $build,
  (Join-Path $root 'app\main.py'))
$exe = Join-Path $app 'MarketTruths.exe'
if (-not (Test-Path $exe)) { throw "PyInstaller did not produce $exe" }
Copy-Item (Join-Path $root 'installer\README.txt') (Join-Path $app 'README.txt') -Force

if (-not $SkipSelfTest) {
  Write-Host '== Self-test (local server and one data build)' -ForegroundColor Cyan
  $p = Start-Process -FilePath $exe -ArgumentList '--selftest' -Wait -PassThru
  if ($p.ExitCode -ne 0) {
    throw "Self-test failed (exit $($p.ExitCode)). See $env:LOCALAPPDATA\MarketTruths\log.txt"
  }
  Write-Host 'Self-test passed.'
}

$release = Join-Path $root 'release'
New-Item -ItemType Directory -Force $release | Out-Null

Write-Host '== Portable ZIP' -ForegroundColor Cyan
$zip = Join-Path $release "MarketTruths-$version-portable.zip"
if (Test-Path $zip) { Remove-Item -Force $zip }
Invoke-Checked $py @('-c', 'import shutil, sys; shutil.make_archive(sys.argv[1][:-4], ''zip'', sys.argv[2], ''MarketTruths'')', $zip, $dist)

if (-not $SkipInstaller) {
  Write-Host '== Installer (Inno Setup)' -ForegroundColor Cyan
  Invoke-Checked (Find-Iscc) @('/Q', "/DAppVersion=$version", (Join-Path $root 'installer\MarketTruths.iss'))
}

Write-Host '== Done' -ForegroundColor Cyan
$files = Get-ChildItem $release -File | Where-Object { $_.Name -like "*$version*" -and $_.Extension -in '.exe', '.zip' }
$sums = foreach ($f in $files) { '{0}  {1}' -f (Get-FileHash $f.FullName -Algorithm SHA256).Hash.ToLower(), $f.Name }
Set-Content -Path (Join-Path $release 'SHA256SUMS.txt') -Value $sums -Encoding ascii
foreach ($f in $files) { '{0,-42} {1,7:N1} MB' -f $f.Name, ($f.Length / 1MB) }
