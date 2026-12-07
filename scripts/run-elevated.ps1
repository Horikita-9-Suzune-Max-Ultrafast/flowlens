param(
    [int]$Port = 17920,
    [string]$Token = "flowlens-dev-local-token"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot

$ExePath = Join-Path $Root "target\release\flowlens-server.exe"
$DebugExe = Join-Path $Root "target\debug\flowlens-server.exe"
if (-not (Test-Path $ExePath) -and (Test-Path $DebugExe)) {
    $ExePath = $DebugExe
} elseif (-not (Test-Path $ExePath)) {
    Write-Host "Building flowlens-server..." -ForegroundColor Cyan
    Push-Location $Root
    cargo build -p flowlens-server
    Pop-Location
    $ExePath = $DebugExe
}

Write-Host "Launching elevated FlowLens core collector (UI remains unprivileged)..." -ForegroundColor Cyan
$Cmd = "Get-Process -Name 'flowlens-server' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 300; `$env:FLOWLENS_ROOT='$Root'; `$env:FLOWLENS_MODE='live'; `$env:FLOWLENS_PORT='$Port'; `$env:FLOWLENS_TOKEN='$Token'; Set-Location '$Root'; & '$ExePath'"
Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoExit", "-NoProfile", "-Command", $Cmd) -Verb RunAs

Start-Sleep -Seconds 2
$Url = "http://127.0.0.1:$Port/?token=$Token"
Write-Host "Open unprivileged UI at: $Url" -ForegroundColor Green
Start-Process $Url
