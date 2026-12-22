<#
.SYNOPSIS
    All-in-one Windows desktop offload launcher for ontherecord.

.DESCRIPTION
    Bootstraps Python virtual environments, pre-downloads ONNX/GGML models (avoiding
    parallel download races), and runs all three ontherecord compute pipelines on a
    desktop GPU + multi-core CPU:
      1. Transcriber:  N x whisper-server (Vulkan/ROCm GPU) + N x services/transcriber/worker.py
      2. Diarizer:     M x services/diarizer/worker.py (sherpa-onnx WeSpeaker CPU)
      3. Embedder:     1 x services/embedder/server.py (FastEmbed ONNX /v1/embeddings HTTP sidecar)

    Default tuning targets an AMD RX 7900 XTX (24 GB VRAM) + Ryzen 7 5800X3D (8C/16T) + 64 GB RAM:
      - 3 parallel whisper-server + transcriber pairs (~5-6 GB VRAM total)
      - 3 parallel diarizer workers x 4 threads each (12 threads max, leaving headroom for VAD/ffmpeg)
      - 1 FastEmbed HTTP server on port 8081 (4 threads, negligible idle CPU)

    Press Ctrl+C at any time to cleanly terminate every child process and free all VRAM.

.EXAMPLE
    # First run: save your server URL, token, and whisper-server path outside the repo
    .\scripts\run-desktop-workers.ps1 `
        -ApiUrl "https://ontherecord.example.lan" `
        -WorkerToken "your-secret-token" `
        -WhisperServerExe "C:\Tools\whisper.cpp\whisper-server.exe" `
        -SaveConfig

.EXAMPLE
    # Subsequent runs (continuous standby until Ctrl+C)
    .\scripts\run-desktop-workers.ps1

.EXAMPLE
    # Backlog burst mode: drain transcription & diarization queues, then exit cleanly
    .\scripts\run-desktop-workers.ps1 -DrainOnly

.EXAMPLE
    # Heavy backlog push (4 GPU transcribers + 4 CPU diarizers, skip embedder)
    .\scripts\run-desktop-workers.ps1 -TranscriberCount 4 -DiarizerCount 4 -SkipEmbedder -DrainOnly

.EXAMPLE
    # Bootstrap venvs and download models without starting workers
    .\scripts\run-desktop-workers.ps1 -SetupOnly
#>

[CmdletBinding()]
param(
    [string]$ApiUrl = "",
    [string]$WorkerToken = "",
    [string]$WorkerPrefix = "",

    # Transcriber (7900 XTX GPU via whisper-server)
    [int]$TranscriberCount = 3,
    [int]$WhisperBasePort = 8178,
    [int]$WhisperServerThreads = 2,
    [int]$VadThreads = 2,
    [string]$WhisperServerExe = "",
    [string]$WhisperModelPath = "",
    [string]$WhisperDeviceLabel = "RX 7900 XTX (ROCm)",
    [string[]]$WhisperExtraArgs = @(),
    [string]$ExternalWhisperUrl = "",
    [switch]$SkipTranscriber,

    # Speaker Diarizer (5800X3D CPU via sherpa-onnx)
    [int]$DiarizerCount = 3,
    [int]$DiarizeThreads = 4,
    [double]$ClusterThreshold = 0.62,
    [switch]$SkipDiarizer,

    # Semantic Embedder HTTP sidecar (FastEmbed ONNX -> /v1/embeddings)
    [int]$EmbedderPort = 8081,
    [int]$EmbedderThreads = 4,
    [string]$EmbedderModel = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
    [switch]$SkipEmbedder,

    # Lifecycle & Paths
    [switch]$DrainOnly,
    [switch]$SetupOnly,
    [switch]$SaveConfig,
    [switch]$ShowWhisperServerLogs,
    [string]$ModelsDir = "",
    [string]$EnvFile = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$DefaultConfigFile = Join-Path $env:USERPROFILE ".config\ontherecord\workers.env"
$LogDir = Join-Path $env:TEMP ("ontherecord-workers-" + (Get-Date -Format "yyyyMMdd-HHmmss"))

if ([string]::IsNullOrWhiteSpace($ModelsDir)) {
    $ModelsDir = Join-Path $env:USERPROFILE ".cache\ontherecord-models"
}

$script:TrackedProcesses = New-Object System.Collections.ArrayList
$script:LogStreams = New-Object System.Collections.ArrayList

function Write-Section([string]$Title) {
    Write-Host ""
    Write-Host "=== $Title ===" -ForegroundColor Cyan
}

function Write-Info([string]$Msg) {
    Write-Host "[setup] $Msg" -ForegroundColor Gray
}

function Write-Ok([string]$Msg) {
    Write-Host "[ok]    $Msg" -ForegroundColor Green
}

function Write-WarnMsg([string]$Msg) {
    Write-Host "[warn]  $Msg" -ForegroundColor Yellow
}

function Write-ErrMsg([string]$Msg) {
    Write-Host "[error] $Msg" -ForegroundColor Red
}

function Load-EnvFile([string]$Path) {
    $map = @{}
    if (-not (Test-Path -LiteralPath $Path)) {
        return $map
    }
    foreach ($rawLine in Get-Content -LiteralPath $Path) {
        $line = $rawLine.Trim()
        if ([string]::IsNullOrWhiteSpace($line) -or $line.StartsWith("#")) {
            continue
        }
        $idx = $line.IndexOf("=")
        if ($idx -lt 1) {
            continue
        }
        $k = $line.Substring(0, $idx).Trim()
        $v = $line.Substring($idx + 1).Trim()
        if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) {
            if ($v.Length -ge 2) {
                $v = $v.Substring(1, $v.Length - 2)
            }
        }
        $map[$k] = $v
    }
    return $map
}

function Save-EnvFile([string]$Path, [hashtable]$Values) {
    $parent = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("# ontherecord desktop worker configuration (auto-saved)")
    foreach ($key in ($Values.Keys | Sort-Object)) {
        $val = [string]$Values[$key]
        if (-not [string]::IsNullOrWhiteSpace($val)) {
            $lines.Add("$key=$val")
        }
    }
    Set-Content -LiteralPath $Path -Value $lines -Encoding UTF8
    Write-Ok "Saved defaults to $Path"
}

function Test-NativeOk([string]$Exe, [string[]]$CmdArgs) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $Exe @CmdArgs *> $null
        return ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $prev
    }
}

function Invoke-NativeChecked([string]$Exe, [string[]]$CmdArgs, [string]$FailMessage) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $Exe @CmdArgs | Out-Host
        $rc = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prev
    }
    if ($rc -ne 0) {
        throw "$FailMessage (exit code $rc)"
    }
}

function Resolve-PythonLauncher {
    $py = Get-Command "py.exe" -ErrorAction SilentlyContinue
    if ($py) {
        if (Test-NativeOk $py.Source @("-3.12", "--version")) {
            return @{ Exe = $py.Source; Args = @("-3.12") }
        }
        if (Test-NativeOk $py.Source @("-3", "--version")) {
            return @{ Exe = $py.Source; Args = @("-3") }
        }
    }
    $python = Get-Command "python.exe" -ErrorAction SilentlyContinue
    if ($python) {
        return @{ Exe = $python.Source; Args = @() }
    }
    throw "Python 3.10+ not found in PATH. Install Python 3.12 (e.g. 'winget install Python.Python.3.12')."
}

function Ensure-Venv {
    param(
        [string]$ServiceDir,
        [string]$ProbeImport,
        [string[]]$PipArgs,
        [hashtable]$PyLauncher
    )
    $venvDir = Join-Path $ServiceDir ".venv-win"
    $venvPy = Join-Path $venvDir "Scripts\python.exe"
    $venvPip = Join-Path $venvDir "Scripts\pip.exe"

    if (-not (Test-Path -LiteralPath $venvPy)) {
        Write-Info "Creating venv in $venvDir ..."
        $createArgs = @() + $PyLauncher.Args + @("-m", "venv", $venvDir)
        Invoke-NativeChecked $PyLauncher.Exe $createArgs "Failed to create Python venv in $venvDir"
    }

    if (-not (Test-NativeOk $venvPy @("-c", "import $ProbeImport"))) {
        Write-Info "Installing dependencies into $venvDir ..."
        Invoke-NativeChecked $venvPy @("-m", "pip", "install", "--upgrade", "pip") "pip upgrade failed in $venvDir"
        Invoke-NativeChecked $venvPy (@("-m", "pip", "install") + $PipArgs) "pip install failed in $venvDir"
    }

    return $venvPy
}

function Find-WhisperServerExe([string]$Preferred) {
    if (-not [string]::IsNullOrWhiteSpace($Preferred)) {
        if (Test-Path -LiteralPath $Preferred) {
            return (Resolve-Path -LiteralPath $Preferred).Path
        }
        throw "Specified -WhisperServerExe not found: $Preferred"
    }

    foreach ($cmdName in @("whisper-server.exe", "whisper-server")) {
        $found = Get-Command $cmdName -ErrorAction SilentlyContinue
        if ($found) {
            return $found.Source
        }
    }

    $candidates = New-Object System.Collections.Generic.List[string]
    $candidates.Add("C:\tools\whisper-v1.8.4-windows-rocm-gfx110X\whisper-server.exe")
    if (Test-Path -LiteralPath "C:\tools") {
        Get-ChildItem -Path "C:\tools" -Directory -Filter "whisper*" -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending |
            ForEach-Object {
                $candidates.Add((Join-Path $_.FullName "whisper-server.exe"))
                $candidates.Add((Join-Path $_.FullName "bin\whisper-server.exe"))
            }
    }
    foreach ($fallback in @(
        (Join-Path $RepoRoot "whisper-server.exe"),
        (Join-Path $RepoRoot "bin\whisper-server.exe"),
        (Join-Path $RepoRoot "services\transcriber\whisper-server.exe"),
        (Join-Path $env:USERPROFILE "whisper.cpp\build\bin\Release\whisper-server.exe"),
        (Join-Path $env:USERPROFILE "whisper.cpp\whisper-server.exe"),
        (Join-Path $env:LOCALAPPDATA "whisper.cpp\whisper-server.exe"),
        "C:\whisper.cpp\whisper-server.exe"
    )) {
        $candidates.Add($fallback)
    }
    foreach ($c in $candidates) {
        if (Test-Path -LiteralPath $c) {
            return (Resolve-Path -LiteralPath $c).Path
        }
    }
    return ""
}

function Ensure-WhisperModel([string]$Preferred, [string]$ModelsRoot, [string]$WhisperExeDir = "") {
    if (-not [string]::IsNullOrWhiteSpace($Preferred)) {
        if (Test-Path -LiteralPath $Preferred) {
            return (Resolve-Path -LiteralPath $Preferred).Path
        }
        throw "Specified -WhisperModelPath not found: $Preferred"
    }

    $candidates = New-Object System.Collections.Generic.List[string]
    if (-not [string]::IsNullOrWhiteSpace($WhisperExeDir)) {
        foreach ($name in @("ggml-large-v3-turbo.bin", "ggml-large-v3-turbo-q8_0.bin", "ggml-large-v3-turbo-q5_0.bin")) {
            $candidates.Add((Join-Path $WhisperExeDir $name))
            $candidates.Add((Join-Path (Join-Path $WhisperExeDir "models") $name))
        }
    }
    foreach ($fallback in @(
        (Join-Path $ModelsRoot "ggml-large-v3-turbo.bin"),
        (Join-Path $ModelsRoot "ggml-large-v3-turbo-q8_0.bin"),
        (Join-Path $ModelsRoot "ggml-large-v3-turbo-q5_0.bin"),
        (Join-Path $RepoRoot "ggml-large-v3-turbo.bin"),
        (Join-Path $RepoRoot "services\transcriber\ggml-large-v3-turbo.bin")
    )) {
        $candidates.Add($fallback)
    }
    foreach ($c in $candidates) {
        if (Test-Path -LiteralPath $c) {
            return (Resolve-Path -LiteralPath $c).Path
        }
    }

    $dest = Join-Path $ModelsRoot "ggml-large-v3-turbo.bin"
    $tmp = "$dest.part"
    $url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin"
    Write-Info "Downloading ggml-large-v3-turbo.bin (~1.62 GB) to $dest ..."
    if (-not (Test-Path -LiteralPath $ModelsRoot)) {
        New-Item -ItemType Directory -Path $ModelsRoot -Force | Out-Null
    }
    $curl = Get-Command "curl.exe" -ErrorAction SilentlyContinue
    if ($curl) {
        & $curl.Source -L --fail --progress-bar -o $tmp $url
        if ($LASTEXITCODE -ne 0) {
            Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
            throw "Failed to download Whisper GGML model from $url"
        }
    } else {
        Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing
    }
    Move-Item -LiteralPath $tmp -Destination $dest -Force
    Write-Ok "Downloaded $dest"
    return $dest
}

function Wait-HttpReady([string]$Url, [int]$TimeoutSec, [System.Diagnostics.Process]$Proc) {
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if ($Proc -and $Proc.HasExited) {
            return $false
        }
        try {
            $resp = Invoke-WebRequest -Uri $Url -TimeoutSec 2 -UseBasicParsing -ErrorAction Stop
            if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 500) {
                return $true
            }
        } catch {
            # Still booting / loading into VRAM
        }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

function Get-LanIPv4 {
    try {
        $ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
            Where-Object {
                $_.IPAddress -notlike "127.*" -and
                $_.IPAddress -notlike "169.254.*" -and
                $_.InterfaceAlias -notmatch "vEthernet|WSL|Loopback|Docker"
            } |
            Sort-Object InterfaceMetric
        if ($ips) {
            return ($ips | Select-Object -First 1).IPAddress
        }
    } catch {
        # Fallback below
    }
    return "<this-pc-ip>"
}

function Start-TrackedProcess {
    param(
        [string]$Tag,
        [string]$Role,           # "whisper_server" | "transcriber" | "diarizer" | "embedder"
        [string]$FilePath,
        [string[]]$ArgumentList,
        [string]$WorkingDirectory,
        [hashtable]$EnvVars,
        [string]$Color = "White",
        [bool]$StreamLogs = $true
    )

    $safeTag = ($Tag -replace '[^a-zA-Z0-9_-]', '_')
    $outLog = Join-Path $LogDir "$safeTag.out.log"
    $errLog = Join-Path $LogDir "$safeTag.err.log"

    # Save & apply per-process env overrides safely
    $savedEnv = @{}
    foreach ($k in $EnvVars.Keys) {
        $existing = [System.Environment]::GetEnvironmentVariable($k, "Process")
        $savedEnv[$k] = $existing
        [System.Environment]::SetEnvironmentVariable($k, [string]$EnvVars[$k], "Process")
    }

    $quotedArgs = @(
        foreach ($a in $ArgumentList) {
            if ($a -match '\s' -and -not ($a.StartsWith('"') -and $a.EndsWith('"'))) {
                '"' + ($a -replace '"', '\"') + '"'
            } else {
                $a
            }
        }
    )

    try {
        $proc = Start-Process -FilePath $FilePath `
            -ArgumentList $quotedArgs `
            -WorkingDirectory $WorkingDirectory `
            -WindowStyle Hidden `
            -RedirectStandardOutput $outLog `
            -RedirectStandardError $errLog `
            -PassThru
    } finally {
        foreach ($k in $savedEnv.Keys) {
            [System.Environment]::SetEnvironmentVariable($k, $savedEnv[$k], "Process")
        }
    }

    $entry = [PSCustomObject]@{
        Tag        = $Tag
        Role       = $Role
        Process    = $proc
        Color      = $Color
        OutLog     = $outLog
        ErrLog     = $errLog
        StreamLogs = $StreamLogs
        ExitLogged = $false
    }
    [void]$script:TrackedProcesses.Add($entry)

    if ($StreamLogs) {
        [void]$script:LogStreams.Add([PSCustomObject]@{ Tag = $Tag; Path = $outLog; Offset = [long]0; Color = $Color })
        [void]$script:LogStreams.Add([PSCustomObject]@{ Tag = $Tag; Path = $errLog; Offset = [long]0; Color = $Color })
    }

    return $entry
}

function Flush-NewLogLines {
    foreach ($item in $script:LogStreams) {
        if (-not (Test-Path -LiteralPath $item.Path)) {
            continue
        }
        try {
            $fs = [System.IO.File]::Open($item.Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
            try {
                if ($fs.Length -le $item.Offset) {
                    continue
                }
                [void]$fs.Seek($item.Offset, [System.IO.SeekOrigin]::Begin)
                $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8, $true, 4096, $true)
                try {
                    while ($null -ne ($line = $sr.ReadLine())) {
                        if (-not [string]::IsNullOrWhiteSpace($line)) {
                            Write-Host ("[{0}] " -f $item.Tag) -NoNewline -ForegroundColor $item.Color
                            Write-Host $line
                        }
                    }
                    $item.Offset = $fs.Position
                } finally {
                    $sr.Dispose()
                }
            } finally {
                $fs.Dispose()
            }
        } catch {
            # Transient read lock; retry on next poll tick
        }
    }
}

function Stop-AllTrackedProcesses {
    if ($script:TrackedProcesses.Count -eq 0) {
        return
    }
    Write-Host ""
    Write-Host "Shutting down all worker processes..." -ForegroundColor Yellow
    foreach ($entry in $script:TrackedProcesses) {
        try {
            if (-not $entry.Process.HasExited) {
                $entry.Process.Kill()
            }
        } catch {
            # Process already exited
        }
    }
    foreach ($entry in $script:TrackedProcesses) {
        try {
            if (-not $entry.Process.HasExited) {
                [void]$entry.Process.WaitForExit(3000)
            }
        } catch {}
    }
    Write-Ok "All child processes terminated. Logs saved in $LogDir"
}

# ==============================================================================
# 1. Load Configuration (CLI > Env Vars > Saved Config File > Interactive Prompt)
# ==============================================================================
Write-Section "Configuration"

$cfgPath = $EnvFile
if ([string]::IsNullOrWhiteSpace($cfgPath)) {
    if (Test-Path -LiteralPath (Join-Path $RepoRoot ".env.desktop")) {
        $cfgPath = Join-Path $RepoRoot ".env.desktop"
    } elseif (Test-Path -LiteralPath $DefaultConfigFile) {
        $cfgPath = $DefaultConfigFile
    }
}

$savedCfg = @{}
if (-not [string]::IsNullOrWhiteSpace($cfgPath) -and (Test-Path -LiteralPath $cfgPath)) {
    $savedCfg = Load-EnvFile $cfgPath
    Write-Info "Loaded config from $cfgPath"
}

if ([string]::IsNullOrWhiteSpace($ApiUrl)) {
    if (-not [string]::IsNullOrWhiteSpace($env:ONTHERECORD_API_URL)) {
        $ApiUrl = $env:ONTHERECORD_API_URL
    } elseif ($savedCfg.ContainsKey("ONTHERECORD_API_URL")) {
        $ApiUrl = $savedCfg["ONTHERECORD_API_URL"]
    }
}
if ([string]::IsNullOrWhiteSpace($WorkerToken)) {
    if (-not [string]::IsNullOrWhiteSpace($env:WORKER_TOKEN)) {
        $WorkerToken = $env:WORKER_TOKEN
    } elseif ($savedCfg.ContainsKey("WORKER_TOKEN")) {
        $WorkerToken = $savedCfg["WORKER_TOKEN"]
    }
}
if ([string]::IsNullOrWhiteSpace($WhisperServerExe)) {
    if (-not [string]::IsNullOrWhiteSpace($env:WHISPER_SERVER_EXE)) {
        $WhisperServerExe = $env:WHISPER_SERVER_EXE
    } elseif ($savedCfg.ContainsKey("WHISPER_SERVER_EXE")) {
        $WhisperServerExe = $savedCfg["WHISPER_SERVER_EXE"]
    }
}
if ([string]::IsNullOrWhiteSpace($WhisperModelPath)) {
    if (-not [string]::IsNullOrWhiteSpace($env:WHISPER_MODEL_PATH)) {
        $WhisperModelPath = $env:WHISPER_MODEL_PATH
    } elseif ($savedCfg.ContainsKey("WHISPER_MODEL_PATH")) {
        $WhisperModelPath = $savedCfg["WHISPER_MODEL_PATH"]
    }
}
if ([string]::IsNullOrWhiteSpace($WorkerPrefix)) {
    if (-not [string]::IsNullOrWhiteSpace($env:WORKER_PREFIX)) {
        $WorkerPrefix = $env:WORKER_PREFIX
    } elseif ($savedCfg.ContainsKey("WORKER_PREFIX")) {
        $WorkerPrefix = $savedCfg["WORKER_PREFIX"]
    } else {
        $WorkerPrefix = "desktop"
    }
}
if ([string]::IsNullOrWhiteSpace($ExternalWhisperUrl) -and $savedCfg.ContainsKey("EXTERNAL_WHISPER_URL")) {
    $ExternalWhisperUrl = $savedCfg["EXTERNAL_WHISPER_URL"]
}

$runTranscriber = (-not $SkipTranscriber) -and ($TranscriberCount -gt 0)
$runDiarizer = (-not $SkipDiarizer) -and ($DiarizerCount -gt 0)
$runEmbedder = (-not $SkipEmbedder)

if (-not $SetupOnly -and ($runTranscriber -or $runDiarizer)) {
    if ([string]::IsNullOrWhiteSpace($ApiUrl)) {
        $ApiUrl = (Read-Host "Enter ONTHERECORD_API_URL (e.g. https://ontherecord.example.lan)").Trim()
    }
    if ([string]::IsNullOrWhiteSpace($WorkerToken)) {
        $WorkerToken = (Read-Host "Enter WORKER_TOKEN").Trim()
    }
    if ([string]::IsNullOrWhiteSpace($ApiUrl)) {
        throw "ONTHERECORD_API_URL is required."
    }
}
$ApiUrl = $ApiUrl.TrimEnd("/")

if ($SaveConfig) {
    $targetSave = if ([string]::IsNullOrWhiteSpace($EnvFile)) { $DefaultConfigFile } else { $EnvFile }
    Save-EnvFile -Path $targetSave -Values @{
        ONTHERECORD_API_URL  = $ApiUrl
        WORKER_TOKEN         = $WorkerToken
        WORKER_PREFIX        = $WorkerPrefix
        WHISPER_SERVER_EXE   = $WhisperServerExe
        WHISPER_MODEL_PATH   = $WhisperModelPath
        EXTERNAL_WHISPER_URL = $ExternalWhisperUrl
    }
}

# ==============================================================================
# 2. Check Prerequisites & Bootstrap Venvs / Models
# ==============================================================================
Write-Section "Prerequisites & Model Bootstrap"

$pyLauncher = Resolve-PythonLauncher
Write-Ok "Python launcher: $($pyLauncher.Exe) $($pyLauncher.Args -join ' ')"

if ($runTranscriber -or $runDiarizer) {
    $ffmpeg = Get-Command "ffmpeg.exe" -ErrorAction SilentlyContinue
    if (-not $ffmpeg) {
        throw "ffmpeg.exe not found in PATH (required by transcriber & diarizer). Install via 'winget install Gyan.FFmpeg'."
    }
    Write-Ok "ffmpeg: $($ffmpeg.Source)"
}

if (-not (Test-Path -LiteralPath $ModelsDir)) {
    New-Item -ItemType Directory -Path $ModelsDir -Force | Out-Null
}

$txPy = ""
$resolvedWhisperExe = ""
$resolvedWhisperModel = ""

if ($runTranscriber) {
    $txDir = Join-Path $RepoRoot "services\transcriber"
    $txReq = Join-Path $txDir "requirements-whisper-server.txt"
    $txPy = Ensure-Venv -ServiceDir $txDir -ProbeImport "onnxruntime" -PipArgs @("-r", $txReq) -PyLauncher $pyLauncher
    Write-Ok "Transcriber venv ready: $txPy"

    # Pre-download Silero VAD ONNX once to prevent parallel download file locks
    $vadPath = Join-Path $ModelsDir "silero_vad.onnx"
    if (-not (Test-Path -LiteralPath $vadPath)) {
        Write-Info "Pre-downloading silero_vad.onnx into $ModelsDir ..."
        Invoke-NativeChecked $txPy @("-c", "import sys; sys.path.insert(0, r'$txDir'); from pathlib import Path; from vad import SileroVAD; SileroVAD(Path(r'$vadPath'), num_threads=1)") "Failed to pre-download silero_vad.onnx"
    }
    Write-Ok "Silero VAD model ready: $vadPath"

    if ([string]::IsNullOrWhiteSpace($ExternalWhisperUrl)) {
        $resolvedWhisperExe = Find-WhisperServerExe -Preferred $WhisperServerExe
        if ([string]::IsNullOrWhiteSpace($resolvedWhisperExe)) {
            Write-WarnMsg "whisper-server.exe not found in PATH or common directories."
            Write-WarnMsg "Download a Vulkan/ROCm Windows build from https://github.com/ggml-org/whisper.cpp/releases"
            Write-WarnMsg "and pass -WhisperServerExe 'C:\path\to\whisper-server.exe' (or add it to PATH)."
            if ($runDiarizer -or $runEmbedder) {
                Write-WarnMsg "Continuing with Diarizer / Embedder only (Transcriber skipped for this run)."
                $runTranscriber = $false
            } else {
                throw "whisper-server.exe is required when running Transcriber."
            }
        } else {
            Write-Ok "whisper-server: $resolvedWhisperExe"
            $resolvedWhisperModel = Ensure-WhisperModel -Preferred $WhisperModelPath -ModelsRoot $ModelsDir -WhisperExeDir (Split-Path -Parent $resolvedWhisperExe)
            Write-Ok "Whisper GGML model: $resolvedWhisperModel"
        }
    } else {
        Write-Ok "Using external whisper-server URL: $ExternalWhisperUrl"
    }
}

$diarPy = ""
if ($runDiarizer) {
    $diarDir = Join-Path $RepoRoot "services\diarizer"
    $diarReq = Join-Path $diarDir "requirements.txt"
    $diarPy = Ensure-Venv -ServiceDir $diarDir -ProbeImport "sherpa_onnx" -PipArgs @("-r", $diarReq, "tzdata") -PyLauncher $pyLauncher
    Write-Ok "Diarizer venv ready: $diarPy"

    # Pre-download WeSpeaker ResNet34-LM ONNX once to prevent parallel .part file races
    Write-Info "Ensuring WeSpeaker ResNet34-LM ONNX model in $ModelsDir ..."
    Invoke-NativeChecked $diarPy @("-c", "import sys; sys.path.insert(0, r'$diarDir'); from pathlib import Path; from diarize import ensure_embedding_model; p = ensure_embedding_model(Path(r'$ModelsDir')); print(p)") "Failed to pre-download WeSpeaker diarization model"
    Write-Ok "Diarization model ready"
}

$embedPy = ""
if ($runEmbedder) {
    $embedDir = Join-Path $RepoRoot "services\embedder"
    $embedPy = Ensure-Venv -ServiceDir $embedDir -ProbeImport "fastembed" -PipArgs @("fastembed") -PyLauncher $pyLauncher
    Write-Ok "Embedder venv ready: $embedPy"
}

if ($SetupOnly) {
    Write-Section "Setup Complete"
    Write-Ok "All selected virtual environments and models are ready."
    exit 0
}

if (-not $runTranscriber -and -not $runDiarizer -and -not $runEmbedder) {
    throw "No workers enabled. Remove -Skip* flags or provide -WhisperServerExe."
}

# Quick API health check before launching fleet
if ($runTranscriber -or $runDiarizer) {
    Write-Info "Checking $ApiUrl/healthz ..."
    try {
        $health = Invoke-WebRequest -Uri "$ApiUrl/healthz" -TimeoutSec 5 -UseBasicParsing
        Write-Ok "ontherecord API reachable (HTTP $($health.StatusCode))"
    } catch {
        Write-WarnMsg "Could not reach $ApiUrl/healthz ($($_.Exception.Message)). Workers will keep retrying."
    }
}

New-Item -ItemType Directory -Path $LogDir -Force | Out-Null

# ==============================================================================
# 3. Launch Fleet (with guaranteed cleanup in finally block on Ctrl+C / exit)
# ==============================================================================
try {
    Write-Section "Launching Desktop Offload Fleet"
    Write-Info "Mode: $(if ($DrainOnly) { 'DRAIN_ONLY (exit when queues empty)' } else { 'Continuous (press Ctrl+C to stop)' })"
    Write-Info "Logs: $LogDir"

    # --- 3A. Transcribers (whisper-server GPU + Python worker) ---
    if ($runTranscriber) {
        $txDir = Join-Path $RepoRoot "services\transcriber"
        $modelLabel = if ($resolvedWhisperModel) { [System.IO.Path]::GetFileNameWithoutExtension($resolvedWhisperModel) } else { "whisper-server" }

        for ($i = 1; $i -le $TranscriberCount; $i++) {
            $serverUrl = $ExternalWhisperUrl
            if ([string]::IsNullOrWhiteSpace($serverUrl)) {
                $port = $WhisperBasePort + ($i - 1)
                $wsTag = "ws-$i"
                Write-Info "Starting $wsTag on 127.0.0.1:$port ..."
                $wsArgs = @(
                    "-m", $resolvedWhisperModel,
                    "--host", "127.0.0.1",
                    "--port", "$port",
                    "-t", "$WhisperServerThreads"
                )
                if ($WhisperExtraArgs -and $WhisperExtraArgs.Count -gt 0) {
                    $wsArgs += $WhisperExtraArgs
                }
                $wsEntry = Start-TrackedProcess `
                    -Tag $wsTag `
                    -Role "whisper_server" `
                    -FilePath $resolvedWhisperExe `
                    -ArgumentList $wsArgs `
                    -WorkingDirectory (Split-Path -Parent $resolvedWhisperExe) `
                    -EnvVars @{} `
                    -Color "DarkGray" `
                    -StreamLogs ([bool]$ShowWhisperServerLogs)

                $ready = Wait-HttpReady -Url "http://127.0.0.1:$port/" -TimeoutSec 90 -Proc $wsEntry.Process
                if (-not $ready) {
                    throw "$wsTag failed to become ready on port $port. Inspect $($wsEntry.ErrLog)"
                }
                Write-Ok "$wsTag ready on 127.0.0.1:$port (PID $($wsEntry.Process.Id))"
                $serverUrl = "http://127.0.0.1:$port/inference"
            }

            $txTag = "tx-$i"
            $txEnv = @{
                PYTHONUNBUFFERED    = "1"
                ONTHERECORD_API_URL = $ApiUrl
                WORKER_TOKEN        = $WorkerToken
                WORKER_ID           = "$WorkerPrefix-$i"
                WHISPER_BACKEND     = "whisper_server"
                WHISPER_SERVER_URL  = $serverUrl
                WHISPER_MODEL       = $modelLabel
                WHISPER_DEVICE      = $WhisperDeviceLabel
                MODELS_DIR          = $ModelsDir
                VAD_THREADS         = "$VadThreads"
                MAX_LOAD_AVG        = "0"
                POLL_INTERVAL_SEC   = "5"
                DRAIN_ONLY          = $(if ($DrainOnly) { "true" } else { "false" })
            }
            $txEntry = Start-TrackedProcess `
                -Tag $txTag `
                -Role "transcriber" `
                -FilePath $txPy `
                -ArgumentList @("worker.py") `
                -WorkingDirectory $txDir `
                -EnvVars $txEnv `
                -Color "Green" `
                -StreamLogs $true
            Write-Ok "Started $txTag ($WorkerPrefix-$i, PID $($txEntry.Process.Id))"
        }
    }

    # --- 3B. Speaker Diarizers (sherpa-onnx WeSpeaker on 5800X3D CPU) ---
    if ($runDiarizer) {
        $diarDir = Join-Path $RepoRoot "services\diarizer"
        for ($i = 1; $i -le $DiarizerCount; $i++) {
            $diarTag = "diar-$i"
            $diarEnv = @{
                PYTHONUNBUFFERED          = "1"
                ONTHERECORD_API_URL       = $ApiUrl
                WORKER_TOKEN              = $WorkerToken
                WORKER_ID                 = "$WorkerPrefix-diarizer-$i"
                MODELS_DIR                = $ModelsDir
                DIARIZE_THREADS           = "$DiarizeThreads"
                DIARIZE_CLUSTER_THRESHOLD = ([string]$ClusterThreshold)
                MAX_LOAD_AVG              = "0"
                POLL_INTERVAL_SEC         = "5"
                DRAIN_ONLY                = $(if ($DrainOnly) { "true" } else { "false" })
            }
            $diarEntry = Start-TrackedProcess `
                -Tag $diarTag `
                -Role "diarizer" `
                -FilePath $diarPy `
                -ArgumentList @("worker.py") `
                -WorkingDirectory $diarDir `
                -EnvVars $diarEnv `
                -Color "Magenta" `
                -StreamLogs $true
            Write-Ok "Started $diarTag ($WorkerPrefix-diarizer-$i, ${DiarizeThreads}T, PID $($diarEntry.Process.Id))"
        }
    }

    # --- 3C. Semantic Embedder HTTP Sidecar (FastEmbed ONNX) ---
    if ($runEmbedder) {
        $embedDir = Join-Path $RepoRoot "services\embedder"
        $embedCache = Join-Path $ModelsDir "fastembed"
        $embedEnv = @{
            PYTHONUNBUFFERED    = "1"
            LISTEN_HOST         = "0.0.0.0"
            LISTEN_PORT         = "$EmbedderPort"
            EMBEDDING_MODEL     = $EmbedderModel
            EMBEDDING_THREADS   = "$EmbedderThreads"
            FASTEMBED_CACHE_PATH = $embedCache
            HF_HOME             = (Join-Path $embedCache "hf")
            XDG_CACHE_HOME      = (Join-Path $embedCache "cache")
        }
        $embedEntry = Start-TrackedProcess `
            -Tag "embed" `
            -Role "embedder" `
            -FilePath $embedPy `
            -ArgumentList @("server.py") `
            -WorkingDirectory $embedDir `
            -EnvVars $embedEnv `
            -Color "Yellow" `
            -StreamLogs $true

        $lanIp = Get-LanIPv4
        Write-Ok "Started embedder sidecar (PID $($embedEntry.Process.Id))"
        Write-Host "        -> Optional NAS backfill URL: http://${lanIp}:${EmbedderPort}/v1/embeddings" -ForegroundColor Yellow
        Write-Host "        -> (Model: $EmbedderModel — switch NAS back to http://embedder:8081 when done)" -ForegroundColor DarkYellow
    }

    Write-Section "Live Worker Output (Ctrl+C to stop cleanly)"

    $hasPullWorkers = $runTranscriber -or $runDiarizer

    while ($true) {
        Flush-NewLogLines

        # Detect exited processes and log once
        $alivePullWorkers = 0
        $aliveServers = 0
        foreach ($entry in $script:TrackedProcesses) {
            if ($entry.Process.HasExited) {
                if (-not $entry.ExitLogged) {
                    $entry.ExitLogged = $true
                    $code = $entry.Process.ExitCode
                    if ($code -eq 0) {
                        Write-Host "[$($entry.Tag)] exited cleanly (code 0)" -ForegroundColor Cyan
                    } else {
                        Write-ErrMsg "[$($entry.Tag)] exited unexpectedly with code $code (see $($entry.ErrLog))"
                    }
                }
            } else {
                if ($entry.Role -in @("transcriber", "diarizer")) {
                    $alivePullWorkers++
                } else {
                    $aliveServers++
                }
            }
        }

        if ($DrainOnly -and $hasPullWorkers -and $alivePullWorkers -eq 0) {
            Flush-NewLogLines
            Write-Ok "All pull workers drained and exited cleanly."
            break
        }

        if (-not $hasPullWorkers -and $aliveServers -eq 0) {
            Flush-NewLogLines
            Write-WarnMsg "All services have exited."
            break
        }

        Start-Sleep -Milliseconds 1000
    }
} finally {
    Flush-NewLogLines
    Stop-AllTrackedProcesses
}
