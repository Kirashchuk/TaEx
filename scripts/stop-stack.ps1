# Stops the processes started by scripts/start-stack.ps1 using .runtime/stack-pids.json.
# Postgres is left running by default (shared fallback instance); pass -IncludePostgres to stop it too.
param(
  [switch]$IncludePostgres
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$runtime = Join-Path $root ".runtime"
$pidFile = Join-Path $runtime "stack-pids.json"

if (Test-Path $pidFile) {
  $pids = Get-Content $pidFile -Raw | ConvertFrom-Json
  foreach ($name in $pids.PSObject.Properties.Name) {
    $processId = $pids.$name
    try {
      $process = Get-Process -Id $processId -ErrorAction Stop
      # /T kills the whole tree (the oracle supervisor owns a child publisher process)
      taskkill /PID $processId /T /F | Out-Null
      Write-Host "[ok] stopped $name (pid $processId)" -ForegroundColor Green
    } catch {
      Write-Host "[--] $name (pid $processId) was not running" -ForegroundColor Yellow
    }
  }
  Remove-Item $pidFile -Confirm:$false
} else {
  Write-Warning "$pidFile not found - nothing tracked to stop"
}

if ($IncludePostgres) {
  & (Join-Path $PSScriptRoot "stop-postgres-fallback.ps1")
}
