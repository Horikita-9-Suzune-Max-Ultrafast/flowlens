param(
    [ValidateSet("live", "replay")]
    [string]$Mode = "live",
    [int]$Port = 17920
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Token = "flowlens-dev-local-token"

Write-Host "Starting FlowLens backend (mode=$Mode, port=$Port)..." -ForegroundColor Cyan
$env:FLOWLENS_ROOT = $Root
$env:FLOWLENS_MODE = $Mode
$env:FLOWLENS_PORT = "$Port"
$env:FLOWLENS_TOKEN = $Token

$server = Start-Process -FilePath "cargo" -ArgumentList @("run", "-p", "flowlens-server") -WorkingDirectory $Root -PassThru
Write-Host "Starting FlowLens frontend (Vite) -> http://127.0.0.1:5173/?token=$Token" -ForegroundColor Green
try {
    Set-Location (Join-Path $Root "apps\web")
    pnpm dev
} finally {
    if ($server -and -not $server.HasExited) {
        Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
    }
}
