# Installs or updates the Verxl app on Windows (x64).
#   irm https://verxl.com/install.ps1 | iex
# It downloads the latest release from GitHub, checks it against the release's SHA256SUMS and runs the installer
# silently. After this the app keeps itself up to date.
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$repo = "simonhavlik/verxl-protocol"
if (-not [Environment]::Is64BitOperatingSystem) { throw "Verxl for Windows needs 64-bit Windows." }

Write-Host "Finding the latest Verxl release..."
$rel = Invoke-RestMethod -Headers @{ Accept = "application/vnd.github+json"; "User-Agent" = "verxl-install" } "https://api.github.com/repos/$repo/releases/latest"
$version = $rel.tag_name -replace '^v', ''
$file = "Verxl-$version-win-x64.exe"
$base = "https://github.com/$repo/releases/download/v$version"
$tmp = Join-Path $env:TEMP "verxl-install"
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$exe = Join-Path $tmp $file

Write-Host "Downloading Verxl $version..."
Invoke-WebRequest -UseBasicParsing -Uri "$base/$file" -OutFile $exe
$sums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHA256SUMS").Content
$want = ($sums -split "`n" | Where-Object { $_ -match "\s$([regex]::Escape($file))\s*$" } | Select-Object -First 1) -split '\s+' | Select-Object -First 1
if (-not $want) { throw "The release has no checksum for $file." }
$got = (Get-FileHash -Algorithm SHA256 $exe).Hash.ToLower()
if ($got -ne $want.ToLower()) { Remove-Item $exe -Force; throw "The download doesn't match the published checksum, so nothing was installed." }
Write-Host "Checksum verified. Installing..."

Get-Process -Name "Verxl" -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process -FilePath $exe -ArgumentList "/S", "--force-run" -Wait
Remove-Item $exe -Force -ErrorAction SilentlyContinue
Write-Host "Verxl $version is installed and starting."
