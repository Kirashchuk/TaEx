# Launches the market-maker quoting bot (ADR-0005 v2 self-custody).
#
# The bot reads pure process.env, so this loads .runtime/market-maker.env (contract
# addresses + session-key keystore + MM_TRADING_ACCOUNT = the MakerVault) into the
# process and runs the built bot. It is NOT part of start-stack (opt-in liquidity).
#
# Prereqs: stack up (matcher/relay/oracle), MakerVault funded (manager allocate),
# and the bot key delegated (vault-ops.mjs approve-signer). Logs: .runtime/market-maker.*.log
param(
  [switch]$Rebuild,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$runtime = Join-Path $root ".runtime"
$envFile = Join-Path $runtime "market-maker.env"
$dist = Join-Path $root "apps\market-maker\dist\main.js"

if (-not (Test-Path $envFile)) { throw "Missing $envFile (contract addresses + session key). See apps/market-maker/.env.example" }

if ($Rebuild -or -not (Test-Path $dist)) {
  Write-Host "[..] building market-maker" -ForegroundColor Cyan
  Push-Location $root
  cmd /c "pnpm --filter @templars/market-maker build"
  if ($LASTEXITCODE -ne 0) { Pop-Location; throw "market-maker build failed" }
  Pop-Location
}

Get-Content $envFile | Where-Object { $_ -and -not $_.StartsWith("#") } | ForEach-Object {
  $pair = $_.Split("=", 2)
  [Environment]::SetEnvironmentVariable($pair[0], $pair[1], "Process")
}
if ($DryRun) { $env:MM_DRY_RUN = "true" }

$out = Join-Path $runtime "market-maker.out.log"
$err = Join-Path $runtime "market-maker.err.log"
$proc = Start-Process -FilePath "node" -ArgumentList "`"$dist`"" -WorkingDirectory $root `
  -RedirectStandardOutput $out -RedirectStandardError $err -PassThru -WindowStyle Hidden
$proc.Id | Out-File -FilePath (Join-Path $runtime "market-maker.pid") -Encoding ascii
Write-Host "[ok] market-maker started (pid $($proc.Id)); trading account $env:MM_TRADING_ACCOUNT" -ForegroundColor Green
Write-Host "     logs: $out ; stop: taskkill /PID $($proc.Id) /F" -ForegroundColor Cyan
