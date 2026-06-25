# Windows companion to setup-native.sh. Restores the two native artifacts that
# `yarn install` leaves wrong for Electron:
#   1. better-sqlite3 — must match Electron's ABI, not the system node's. We try
#      prebuild-install for the electron runtime first (no compiler needed); if
#      no prebuild exists it falls back to a from-source rebuild (needs VS Build
#      Tools + Python).
#   2. @vlcn.io/crsqlite — its install script is broken on node >= 22, so the
#      prebuilt .dll never downloads. We fetch crsqlite-windows-x86_64 directly.
#
# Run from the repo root in PowerShell after every `yarn install`:
#   powershell -ExecutionPolicy Bypass -File scripts/setup-native.ps1
$ErrorActionPreference = 'Stop'

$ElectronVersion = $env:ELECTRON_VERSION; if (-not $ElectronVersion) { $ElectronVersion = '37.1.0' }
$CrsqliteVersion = $env:CRSQLITE_VERSION; if (-not $CrsqliteVersion) { $CrsqliteVersion = '0.16.3' }

$Root = Split-Path -Parent $PSScriptRoot
$BetterSqlite = Join-Path $Root 'node_modules\better-sqlite3'
$CrDir = Join-Path $Root 'node_modules\@vlcn.io\crsqlite\dist'

Write-Host "==> Rebuilding better-sqlite3 for Electron $ElectronVersion (x64)"
Push-Location $BetterSqlite
try {
  # Prefer a prebuilt Electron binary (no toolchain needed).
  $env:npm_config_runtime = 'electron'
  $env:npm_config_target = $ElectronVersion
  $env:npm_config_arch = 'x64'
  $env:npm_config_disturl = 'https://electronjs.org/headers'
  $prebuild = Join-Path $Root 'node_modules\.bin\prebuild-install.cmd'
  $ok = $false
  if (Test-Path $prebuild) {
    # Don't `2>&1` native exes under ErrorActionPreference='Stop': prebuild-install
    # and node-gyp both print informational lines to stderr, and the redirect
    # wraps each into a terminating NativeCommandError. Let stderr flow naturally.
    & $prebuild -r electron -t $ElectronVersion --arch x64
    if ($LASTEXITCODE -eq 0) { $ok = $true }
  }
  if (-not $ok) {
    Write-Host "    prebuild unavailable -- building from source (needs VS Build Tools + Python)"
    $nodeGyp = Join-Path $Root 'node_modules\.bin\node-gyp.cmd'
    & $nodeGyp rebuild --release --target=$ElectronVersion --arch=x64 --dist-url=https://electronjs.org/headers
  }
} finally {
  Pop-Location
}

Write-Host "==> Downloading cr-sqlite $CrsqliteVersion loadable extension (windows x86_64)"
New-Item -ItemType Directory -Force -Path $CrDir | Out-Null
$zip = Join-Path $CrDir 'crsqlite.zip'
$url = "https://github.com/vlcn-io/cr-sqlite/releases/download/v$CrsqliteVersion/crsqlite-win-x86_64.zip"
Invoke-WebRequest -Uri $url -OutFile $zip
Expand-Archive -Path $zip -DestinationPath $CrDir -Force
Remove-Item $zip
# The npm helper expects the file at dist\crsqlite.dll (extensionPath has no suffix).
if (-not (Test-Path (Join-Path $CrDir 'crsqlite.dll'))) {
  Get-ChildItem $CrDir -Filter '*.dll' | Select-Object -First 1 |
    ForEach-Object { Copy-Item $_.FullName (Join-Path $CrDir 'crsqlite.dll') -Force }
}

Write-Host "==> Native artifacts restored. better_sqlite3.node + crsqlite.dll are in place."
