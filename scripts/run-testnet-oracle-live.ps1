param(
  [ValidateRange(10, 3600)][int]$IntervalSeconds = 25
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$stack = Join-Path $root ".runtime\stack.env"
if (-not (Test-Path $stack)) { throw "Missing ignored runtime environment: $stack" }

Get-Content $stack | Where-Object { $_ -and -not $_.StartsWith("#") } | ForEach-Object {
  $pair = $_.Split("=", 2)
  [Environment]::SetEnvironmentVariable($pair[0], $pair[1], "Process")
}
$env:ORACLE_INTERVAL_SECONDS = "$IntervalSeconds"

Write-Warning "Live Pyth-sourced oracle for Arc Testnet only. Publishing spends USDC gas every interval; the loop stops when the publisher balance falls below ORACLE_MIN_BALANCE_WEI."
& node (Join-Path $root "apps\relay-indexer\scripts\publish-live-oracle.mjs")
if ($LASTEXITCODE -ne 0) { throw "Live oracle publisher exited with code $LASTEXITCODE" }
