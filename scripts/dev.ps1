# Pre-flight: kill any orphaned electron-forge dev server from a prior crashed
# `yarn start` (Forge's webpack dev server on :9000 doesn't always exit cleanly).
# Then launch the browser with debug logging enabled.

$pid9000 = (Get-NetTCPConnection -LocalPort 9000 -ErrorAction SilentlyContinue).OwningProcess
if ($pid9000) {
  $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId = $pid9000").CommandLine
  if ($cmd -like '*cool_browser*electron-forge*') {
    Write-Host "[dev] killing orphan forge dev server PID $pid9000" -ForegroundColor Yellow
    Stop-Process -Id $pid9000 -Force
    Start-Sleep -Milliseconds 800
  } else {
    Write-Host "[dev] port 9000 held by non-cool_browser process PID $pid9000 ($cmd)" -ForegroundColor Red
    Write-Host "      refusing to kill; free it manually and retry"
    exit 1
  }
}

$env:SHELL_DEBUG = 'true'
yarn start
