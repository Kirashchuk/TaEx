# Single-command startup for the Templars Exchange testnet stack (launch plan, Phase 0):
#   Postgres -> matcher -> relay-indexer -> oracle (supervised) -> web,
# with a health check after each stage and a gas pre-flight before the oracle starts.
#
# Usage:
#   scripts/start-stack.ps1                 # full stack
#   scripts/start-stack.ps1 -SkipOracle     # everything except the gas-burning oracle
#   scripts/start-stack.ps1 -SkipWeb        # headless (services only)
#   scripts/start-stack.ps1 -Rebuild        # force rebuild of matcher + relay before start
#
# PIDs are recorded in .runtime/stack-pids.json; use scripts/stop-stack.ps1 to shut down.
param(
  [switch]$SkipOracle,
  [switch]$SkipWeb,
  [switch]$SkipKeeper,
  [switch]$Rebuild,
  [switch]$ForceOracle  # start the oracle even when the gas pre-flight reports critical
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$runtime = Join-Path $root ".runtime"
$pidFile = Join-Path $runtime "stack-pids.json"
New-Item -ItemType Directory -Force -Path $runtime | Out-Null

$stackEnv = Join-Path $runtime "stack.env"
if (-not (Test-Path $stackEnv)) { throw "Missing $stackEnv - copy the runtime environment before starting the stack" }

function Load-EnvFile([string]$path) {
  Get-Content $path | Where-Object { $_ -and -not $_.StartsWith("#") } | ForEach-Object {
    $pair = $_.Split("=", 2)
    [Environment]::SetEnvironmentVariable($pair[0], $pair[1], "Process")
  }
}

function Wait-Http([string]$name, [string]$url, [int]$timeoutSeconds = 30) {
  $deadline = (Get-Date).AddSeconds($timeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
      if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 500) {
        Write-Host "[ok] $name is healthy ($url)" -ForegroundColor Green
        return
      }
    } catch { Start-Sleep -Milliseconds 800 }
  }
  throw "$name failed its health check at $url within ${timeoutSeconds}s - see logs in .runtime"
}

function Start-Logged([string]$name, [string]$exe, [string[]]$arguments) {
  $out = Join-Path $runtime "$name.out.log"
  $err = Join-Path $runtime "$name.err.log"
  $startParams = @{
    FilePath = $exe; WorkingDirectory = $root; PassThru = $true; WindowStyle = "Hidden"
    RedirectStandardOutput = $out; RedirectStandardError = $err
  }
  if ($arguments -and $arguments.Count -gt 0) {
    # quote arguments with spaces (the repo path contains them)
    $startParams.ArgumentList = $arguments | ForEach-Object { if ($_ -match "\s") { '"{0}"' -f $_ } else { $_ } }
  }
  $process = Start-Process @startParams
  Write-Host "[..] $name started (pid $($process.Id)); logs: $out" -ForegroundColor Cyan
  return $process.Id
}

$pids = @{}
if (Test-Path $pidFile) {
  Write-Warning "stack-pids.json already exists - run scripts/stop-stack.ps1 first if the stack is running. Continuing will overwrite it."
}

# --- 1. Postgres ------------------------------------------------------------
& (Join-Path $PSScriptRoot "start-postgres-fallback.ps1")
Load-EnvFile (Join-Path $runtime "postgres.env")   # canonical DATABASE_URL
Load-EnvFile $stackEnv                              # stack config (does not clobber later stages)
Write-Host "[ok] postgres is ready" -ForegroundColor Green

# --- 2. Matcher ---------------------------------------------------------------
$matcherBin = Join-Path $root "target\release\templars-exchange-service.exe"
if ($Rebuild -or -not (Test-Path $matcherBin)) {
  $debugBin = Join-Path $root "target\debug\templars-exchange-service.exe"
  if (-not $Rebuild -and (Test-Path $debugBin)) {
    $matcherBin = $debugBin
  } else {
    Write-Host "[..] building matcher (cargo build --release)" -ForegroundColor Cyan
    Push-Location $root
    cargo build --release --package templars-exchange-service
    if ($LASTEXITCODE -ne 0) { Pop-Location; throw "matcher build failed" }
    Pop-Location
  }
}
if (-not $env:JOURNAL_PATH) { $env:JOURNAL_PATH = Join-Path $runtime "matcher-final.jsonl" }
if (-not $env:MATCHER_BIND) { $env:MATCHER_BIND = "127.0.0.1:8080" }
$pids.matcher = Start-Logged "matcher" $matcherBin @()
Wait-Http "matcher" "http://127.0.0.1:8080/health" 30

# --- 3. Relay-indexer ---------------------------------------------------------
$relayDist = Join-Path $root "apps\relay-indexer\dist\main.js"
if ($Rebuild -or -not (Test-Path $relayDist)) {
  Write-Host "[..] building relay-indexer" -ForegroundColor Cyan
  Push-Location $root
  cmd /c "pnpm --filter @templars/relay-indexer build"
  if ($LASTEXITCODE -ne 0) { Pop-Location; throw "relay-indexer build failed" }
  Pop-Location
}
$apiPort = if ($env:API_PORT) { $env:API_PORT } else { "8787" }
$pids.relay = Start-Logged "relay" "node" @($relayDist)
Wait-Http "relay-indexer" "http://127.0.0.1:$apiPort/health" 45
Wait-Http "relay-indexer readiness" "http://127.0.0.1:$apiPort/ready" 45

# --- 4. Oracle (supervised) ----------------------------------------------------
if (-not $SkipOracle) {
  Write-Host "[..] gas pre-flight" -ForegroundColor Cyan
  node (Join-Path $PSScriptRoot "gas-status.mjs")
  $gasStatus = $LASTEXITCODE
  if ($gasStatus -eq 2 -and -not $ForceOracle) {
    Write-Warning "gas balance CRITICAL - oracle NOT started (override with -ForceOracle). Refill first: docs/runbooks/gas-refill.md"
  } else {
    if ($gasStatus -eq 1) { Write-Warning "gas balance in warning range - refill soon (docs/runbooks/gas-refill.md)" }
    $pids.oracle = Start-Logged "oracle-supervisor" "node" @((Join-Path $PSScriptRoot "oracle-supervisor.mjs"))
    $oracleLog = Join-Path $runtime "oracle-supervisor.log"
    $deadline = (Get-Date).AddSeconds(90)
    $published = $false
    while ((Get-Date) -lt $deadline) {
      if ((Test-Path $oracleLog) -and (Select-String -Path $oracleLog -Pattern "transactionHash" | Select-Object -Last 1)) {
        $lastPublish = Select-String -Path $oracleLog -Pattern "transactionHash" | Select-Object -Last 1
        # only accept a publish line written after this startup
        if ((Get-Item $oracleLog).LastWriteTime -gt (Get-Date).AddSeconds(-95)) { $published = $true; break }
      }
      Start-Sleep -Seconds 3
    }
    if ($published) { Write-Host "[ok] oracle published a price" -ForegroundColor Green }
    else { Write-Warning "oracle has not published within 90s - check $oracleLog" }
  }
} else {
  Write-Host "[--] oracle skipped (-SkipOracle)" -ForegroundColor Yellow
}

# --- 5. Keeper (funding + liquidations) -----------------------------------------
$keeperEnvFile = Join-Path $runtime "keeper.env"
if ($SkipKeeper) {
  Write-Host "[--] keeper skipped (-SkipKeeper)" -ForegroundColor Yellow
} elseif (-not (Test-Path $keeperEnvFile)) {
  Write-Warning "keeper wallet not configured (.runtime/keeper.env missing) - run create-keeper-wallet.mjs + setup-keeper.mjs; continuing without keeper"
} else {
  $pids.keeper = Start-Logged "keeper" "node" @((Join-Path $root "apps\relay-indexer\scripts\keeper.mjs"))
  $keeperLog = Join-Path $runtime "keeper.log"
  $deadline = (Get-Date).AddSeconds(30)
  $keeperUp = $false
  while ((Get-Date) -lt $deadline) {
    if ((Test-Path $keeperLog) -and (Select-String -Path $keeperLog -Pattern '"started":true' | Select-Object -Last 1)) { $keeperUp = $true; break }
    if (-not (Get-Process -Id $pids.keeper -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Seconds 2
  }
  if ($keeperUp) { Write-Host "[ok] keeper is running" -ForegroundColor Green }
  else { Write-Warning "keeper did not report startup - check $keeperLog and .runtime/keeper.err.log" }
}

# --- 5b. Metrics alerter --------------------------------------------------------
$pids.metrics = Start-Logged "metrics-alerter" "node" @((Join-Path $PSScriptRoot "metrics-alerter.mjs"))
Write-Host "[ok] metrics alerter watching relay/indexer health -> .runtime/alerts.log" -ForegroundColor Green

# --- 6. Web --------------------------------------------------------------------
if (-not $SkipWeb) {
  $viteBin = Join-Path $root "apps\web\node_modules\vite\bin\vite.js"
  if (-not (Test-Path $viteBin)) { $viteBin = Join-Path $root "node_modules\vite\bin\vite.js" }
  if (-not (Test-Path $viteBin)) { throw "vite not found - run pnpm install" }
  $pids.web = Start-Logged "web" "node" @($viteBin, (Join-Path $root "apps\web"), "--host", "0.0.0.0")
  Wait-Http "web" "http://127.0.0.1:5173/" 60
  $lanIp = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -like "192.168.*" } | Select-Object -First 1).IPAddress
  if ($lanIp) { Write-Host "[ok] web UI: http://${lanIp}:5173 (LAN) / http://127.0.0.1:5173" -ForegroundColor Green }
} else {
  Write-Host "[--] web skipped (-SkipWeb)" -ForegroundColor Yellow
}

$pids | ConvertTo-Json | Out-File -FilePath $pidFile -Encoding utf8
Write-Host "`nStack is up. PIDs written to $pidFile. Stop with scripts/stop-stack.ps1" -ForegroundColor Green
