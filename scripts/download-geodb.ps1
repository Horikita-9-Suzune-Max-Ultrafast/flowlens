# Optional helper to fetch free DB-IP Lite MMDB offline geo database into project data/geodb/
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$DestDir = Join-Path $Root "data\geodb"
New-Item -ItemType Directory -Force -Path $DestDir | Out-Null

$YearMonth = (Get-Date).ToString("yyyy-MM")
$Url = "https://download.db-ip.com/free/dbip-city-lite-$YearMonth.mmdb.gz"
$GzPath = Join-Path $DestDir "dbip-city-lite.mmdb.gz"

Write-Host "Downloading DB-IP Lite GeoDB ($YearMonth) to $DestDir ..." -ForegroundColor Cyan
Invoke-WebRequest -Uri $Url -OutFile $GzPath
Write-Host "Downloaded $GzPath. Decompress to dbip-city-lite.mmdb to enable extended offline MMDB lookup." -ForegroundColor Green
