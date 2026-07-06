param(
  [string]$PriceUsd = "60000",
  [ValidateRange(10, 3600)][int]$IntervalSeconds = 20
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$stack = Join-Path $root ".runtime\stack.env"
if (-not (Test-Path $stack)) { throw "Missing ignored runtime environment: $stack" }

Get-Content $stack | Where-Object { $_ -and -not $_.StartsWith("#") } | ForEach-Object {
  $pair = $_.Split("=", 2)
  [Environment]::SetEnvironmentVariable($pair[0], $pair[1], "Process")
}
$env:BTC_PRICE_USD = $PriceUsd

Write-Warning "Static controlled oracle for Arc Testnet only. Keep the publisher funded and stop this process outside test sessions."
while ($true) {
  & node (Join-Path $root "apps\relay-indexer\scripts\publish-testnet-oracle.mjs")
  if ($LASTEXITCODE -ne 0) { throw "Oracle publisher failed" }
  Start-Sleep -Seconds $IntervalSeconds
}
