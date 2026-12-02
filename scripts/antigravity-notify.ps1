param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateSet("list", "meta", "send", "new")]
    [string]$Action,

    [Parameter(Position = 1)]
    [string]$Target,

    [Parameter(Position = 2)]
    [string]$Message,

    [string]$Title = "External Notification",
    [string]$Model = "",
    [int]$Limit = 8
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$lsExe = Join-Path $env:LOCALAPPDATA "Programs\antigravity\resources\bin\language_server.exe"
$daemonDir = Join-Path $env:USERPROFILE ".gemini\antigravity\daemon"
$brainDir = Join-Path $env:USERPROFILE ".gemini\antigravity\brain"

function Get-ActiveAntigravityHub {
    $lsProcs = @(Get-Process -Name "language_server" -ErrorAction SilentlyContinue)
    if ($lsProcs.Count -eq 0) {
        throw "Antigravity language_server is not running."
    }
    $activePids = $lsProcs | ForEach-Object { $_.Id }
    $hubFiles = Get-ChildItem -Path $daemonDir -Filter "hub_*.json" -File | Sort-Object LastWriteTime -Descending
    foreach ($f in $hubFiles) {
        try {
            $data = Get-Content -Path $f.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($activePids -contains [int]$data.pid) {
                return $data
            }
        } catch {
            continue
        }
    }
    throw "No active hub_*.json matched running language_server PIDs: $($activePids -join ', ')"
}

if ($Action -eq "list") {
    $dirs = Get-ChildItem -Path $brainDir -Directory |
        Where-Object { $_.Name -match "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$" } |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First $Limit

    foreach ($d in $dirs) {
        $tpath = Join-Path $d.FullName ".system_generated\logs\transcript_full.jsonl"
        $preview = ""
        if (Test-Path $tpath) {
            try {
                $last = Get-Content -Path $tpath -Encoding UTF8 -Tail 1 | ConvertFrom-Json
                $preview = ([string]$last.content -replace "`r?`n", " ")
                if ($preview.Length -gt 80) { $preview = $preview.Substring(0, 80) + "..." }
            } catch {}
        }
        Write-Output "$($d.Name) | $($d.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss')) | $preview"
    }
    exit 0
}

if (-not (Test-Path $lsExe)) {
    throw "language_server.exe not found at $lsExe"
}

$hub = Get-ActiveAntigravityHub
$env:ANTIGRAVITY_LS_ADDRESS = "127.0.0.1:$($hub.httpPort)"
$env:ANTIGRAVITY_CSRF_TOKEN = $hub.csrfToken

switch ($Action) {
    "meta" {
        if (-not $Target) { throw "Target conversation_id is required for meta." }
        & $lsExe agentapi get-conversation-metadata $Target
    }
    "send" {
        if (-not $Target -or -not $Message) { throw "Target conversation_id and Message are required for send." }
        & $lsExe agentapi send-message "--title=$Title" $Target $Message
    }
    "new" {
        if (-not $Target) { throw "Prompt is required for new." }
        $argsList = @("agentapi", "new-conversation", "--title=$Title")
        if ($Model) { $argsList += "--model=$Model" }
        $argsList += $Target
        & $lsExe @argsList
    }
}
