$ErrorActionPreference = "Stop"

$required = @(
  "DEPLOYER_ADDRESS",
  "PROTOCOL_ADMIN_ADDRESS",
  "MARKET_ADMIN_ADDRESS",
  "RISK_ADMIN_ADDRESS",
  "SETTLEMENT_RELAY_ADDRESS",
  "KEEPER_ADDRESS",
  "PAUSER_ADDRESS",
  "ORACLE_PUBLISHER_ADDRESS",
  "ARC_TESTNET_RPC_URL"
)

foreach ($name in $required) {
  if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name))) {
    throw "Required environment variable is missing: $name"
  }
}

$useNamedAccount = -not [string]::IsNullOrWhiteSpace($env:FOUNDRY_ACCOUNT)
$useKeystore = -not [string]::IsNullOrWhiteSpace($env:DEPLOYER_KEYSTORE_PATH) -and
  -not [string]::IsNullOrWhiteSpace($env:DEPLOYER_PASSWORD_FILE)
if (-not $useNamedAccount -and -not $useKeystore) {
  throw "Set FOUNDRY_ACCOUNT or DEPLOYER_KEYSTORE_PATH + DEPLOYER_PASSWORD_FILE"
}

$chainId = & "$PSScriptRoot\..\.tools\foundry\cast.exe" chain-id --rpc-url $env:ARC_TESTNET_RPC_URL
if ($chainId -ne "5042002") { throw "Refusing deployment: RPC chain ID is $chainId, expected 5042002" }

$walletArgs = if ($useNamedAccount) {
  @("--account", $env:FOUNDRY_ACCOUNT)
} else {
  @("--keystore", $env:DEPLOYER_KEYSTORE_PATH, "--password-file", $env:DEPLOYER_PASSWORD_FILE)
}
$contractsRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\contracts")).Path
$forge = (Resolve-Path (Join-Path $PSScriptRoot "..\.tools\foundry\forge.exe")).Path
$forgeArgs = @(
  "script",
  "script/DeployArcPerp.s.sol:DeployArcPerp",
  "--root", ".",
  "--rpc-url", $env:ARC_TESTNET_RPC_URL
) + $walletArgs + @(
  "--broadcast",
  "--with-gas-price", $(if ($env:ARC_GAS_PRICE) { $env:ARC_GAS_PRICE } else { "25000000000" }),
  "--priority-gas-price", $(if ($env:ARC_PRIORITY_GAS_PRICE) { $env:ARC_PRIORITY_GAS_PRICE } else { "1000000000" }),
  "--gas-estimate-multiplier", $(if ($env:ARC_GAS_ESTIMATE_MULTIPLIER) { $env:ARC_GAS_ESTIMATE_MULTIPLIER } else { "110" }),
  "-vvvv"
)

Push-Location $contractsRoot
try {
  & $forge @forgeArgs
  $forgeExitCode = $LASTEXITCODE
} finally {
  Pop-Location
}

if ($forgeExitCode -ne 0) { throw "Arc Testnet deployment failed" }
