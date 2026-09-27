#Requires -Version 5.1
<#
.SYNOPSIS
    Install an OpenLLM Studio RPC worker on Windows.

.DESCRIPTION
    Downloads the matching official llama.cpp b10066 archive for the requested
    Windows backend, extracts rpc-server.exe (and llama-server.exe /
    llama-cli.exe), and registers rpc-server.exe as a scheduled task that
    starts automatically.

.PARAMETER Backend
    One of: win-cuda, win-vulkan, win-hip

.PARAMETER Port
    TCP port for rpc-server to listen on. Default: 50052

.PARAMETER Version
    llama.cpp release version. Default: b10066

.EXAMPLE
    .\install-rpc-worker.ps1 -Backend win-cuda
#>
param(
    [Parameter()]
    [ValidateSet("win-cuda", "win-vulkan", "win-hip")]
    [string]$Backend,

    [Parameter()]
    [int]$Port = 50052,

    [Parameter()]
    [string]$Version = "b10066",

    [Parameter()]
    [string]$AuthToken = "",

    [Parameter()]
    [string]$CaCert = "",

    [Parameter()]
    [string]$WorkerCert = "",

    [Parameter()]
    [string]$WorkerKey = ""
)

# Generate a 256-bit hex auth token if not provided. The token is required by
# the head node; the worker listens on all interfaces and is intended for
# trusted LANs only.
if (-not $AuthToken) {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes)
    $AuthToken = ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
}

if (-not $Backend) {
    Write-Host "Usage: .\install-rpc-worker.ps1 -Backend <win-cuda|win-vulkan|win-hip> [-Port 50052] [-Version b10066]"
    exit 0
}

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$RuntimeDir = Join-Path $ProjectRoot "runtime-binaries"
$ManifestPath = Join-Path $RuntimeDir "$Backend\manifest.json"

if (-not (Test-Path $ManifestPath)) {
    Write-Error "Manifest not found at $ManifestPath"
    exit 1
}

$Manifest = Get-Content $ManifestPath | ConvertFrom-Json
$DownloadUrl = $Manifest.download_url
if (-not $DownloadUrl) {
    Write-Error "download_url missing from manifest"
    exit 1
}

$ArchiveName = Split-Path $DownloadUrl -Leaf
$ExtractDir = Join-Path $RuntimeDir "$Backend\$Version"
New-Item -ItemType Directory -Force -Path $ExtractDir | Out-Null

$ArchivePath = Join-Path $ExtractDir $ArchiveName
if (-not (Test-Path $ArchivePath)) {
    Write-Host "Downloading $ArchiveName ..."
    Invoke-WebRequest -Uri $DownloadUrl -OutFile $ArchivePath -UseBasicParsing
}

Write-Host "Extracting $ArchiveName ..."
Expand-Archive -Path $ArchivePath -DestinationPath $ExtractDir -Force

$RpcServer = Join-Path $ExtractDir "rpc-server.exe"
if (-not (Test-Path $RpcServer)) {
    Write-Error "rpc-server.exe not found after extraction"
    exit 1
}

$TlsDir = Join-Path $env:ProgramData "OpenLLM-RPC-Worker\tls"
$TlsArgs = ""
if ($WorkerCert -and $WorkerKey) {
    New-Item -ItemType Directory -Force -Path $TlsDir | Out-Null
    $CaCert | Out-File -FilePath (Join-Path $TlsDir "ca.crt") -Encoding utf8 -NoNewline
    $WorkerCert | Out-File -FilePath (Join-Path $TlsDir "worker.crt") -Encoding utf8 -NoNewline
    $WorkerKey | Out-File -FilePath (Join-Path $TlsDir "worker.key") -Encoding utf8 -NoNewline
    $TlsArgs = " --rpc-cert `"$TlsDir\worker.crt`" --rpc-key `"$TlsDir\worker.key`""
}

$TaskName = "OpenLLM-RPC-Worker"
# Set the auth token in the process environment for the worker.
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c set OPENLLM_RPC_TOKEN=$AuthToken && `"$RpcServer`" --host 0.0.0.0 --port $Port$TlsArgs"
$Trigger = New-ScheduledTaskTrigger -AtLogon
$Principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -RunLevel Highest
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable

$Existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($Existing) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Write-Host "RPC worker installed and started as scheduled task '$TaskName' on port $Port."
Write-Host "Auth token: $AuthToken"
Write-Host "IMPORTANT: this worker listens on 0.0.0.0. Only deploy on a trusted LAN or bind to a specific interface."
