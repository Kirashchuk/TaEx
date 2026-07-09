// MakerVault v2 (self-custody) operations CLI (testnet). The vault IS the exchange
// trading account; a session key (the bot) signs orders on its behalf. Usage:
//   node scripts/vault-ops.mjs status
//   node scripts/vault-ops.mjs deposit <usdc>      LP deposit into the vault
//   node scripts/vault-ops.mjs withdraw <shares>   LP redemption from idle balance
//   node scripts/vault-ops.mjs allocate <usdc>     manager: idle -> vault exchange collateral
//   node scripts/vault-ops.mjs deallocate <usdc>   manager: vault exchange collateral -> idle
//   node scripts/vault-ops.mjs approve-signer <addr> [days]   manager: delegate a session key (default 30d)
//   node scripts/vault-ops.mjs revoke-signer <addr>          manager: revoke a session key
// Env: ARC_TESTNET_RPC_URL, MAKER_VAULT_ADDRESS, COLLATERAL_VAULT_ADDRESS,
//      SETTLEMENT_ENGINE_ADDRESS, MM_PRIVATE_KEY or MM_KEYSTORE_PATH+MM_KEYSTORE_PASSWORD.
// Amounts are USDC atomic units unless suffixed: "5.5u" = 5.5 USDC.
import { readFile } from "node:fs/promises";
import { Contract, JsonRpcProvider, Wallet, formatUnits } from "ethers";

const chainId = 5_042_002;
const usdcAddress = "0x3600000000000000000000000000000000000000";
// Arc buys gas from the same USDC balance the ERC-20 sees: keep reservations explicit.
const gasPrice = 20_400_000_000n;

const rpc = process.env.ARC_TESTNET_RPC_URL ?? "https://rpc.testnet.arc.network";
const makerVaultAddress = required("MAKER_VAULT_ADDRESS");
const collateralVaultAddress = required("COLLATERAL_VAULT_ADDRESS");
const engineAddress = required("SETTLEMENT_ENGINE_ADDRESS");

const provider = new JsonRpcProvider(rpc, chainId, { staticNetwork: true });
const wallet = await loadWallet();

const makerVault = new Contract(
  makerVaultAddress,
  [
    "function deposit(uint256,address) returns (uint256)",
    "function withdraw(uint256,address) returns (uint256)",
    "function allocate(uint256)",
    "function deallocate(uint256)",
    "function approveSessionSigner(address,uint256)",
    "function revokeSessionSigner(address)",
    "function totalAssets() view returns (uint256)",
    "function totalSupply() view returns (uint256)",
    "function sharePrice() view returns (uint256)",
    "function balanceOf(address) view returns (uint256)",
    "function sessionSigner() view returns (address)",
  ],
  wallet,
);
const collateralVault = new Contract(
  collateralVaultAddress,
  ["function collateralOf(address) view returns (uint256)"],
  provider,
);
const usdc = new Contract(
  usdcAddress,
  ["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"],
  wallet,
);
const engine = new Contract(
  engineAddress,
  [
    "function accountState(address) view returns (uint256 collateral,(int256 size,uint256 entryPrice,int256 realizedPnl,int256 lastFundingIndex) position,int256 equity,uint256 initialMargin,uint256 maintenanceMargin)",
  ],
  provider,
);

const [command, arg1, arg2] = process.argv.slice(2);
switch (command) {
  case "status": {
    // The vault itself is the trading account, so equity/position are read for it.
    const [assets, supply, price, idle, vaultCollateral, myShares, sessionSigner] = await Promise.all([
      makerVault.totalAssets().catch(() => null),
      makerVault.totalSupply(),
      makerVault.sharePrice().catch(() => null),
      usdc.balanceOf(makerVaultAddress),
      collateralVault.collateralOf(makerVaultAddress),
      makerVault.balanceOf(wallet.address),
      makerVault.sessionSigner(),
    ]);
    const state = await engine.accountState(makerVaultAddress).catch(() => null);
    console.log(
      JSON.stringify(
        {
          makerVault: makerVaultAddress,
          sessionSigner,
          navUsdc: assets === null ? "unavailable (oracle stale?)" : formatUnits(assets, 6),
          sharePriceUsdc: price === null ? "unavailable" : formatUnits(price, 6),
          totalShares: formatUnits(supply, 6),
          idleUsdc: formatUnits(idle, 6),
          vaultExchangeCollateralUsdc: formatUnits(vaultCollateral, 6),
          vaultEquityUsdc: state === null ? "unavailable" : formatUnits(state.equity, 6),
          vaultPositionBtc: state === null ? "unavailable" : formatUnits(state.position.size, 18),
          callerShares: formatUnits(myShares, 6),
        },
        null,
        2,
      ),
    );
    break;
  }
  case "deposit": {
    const amount = parseAmount(arg1);
    await confirmed(usdc.approve(makerVaultAddress, amount, { gasPrice, gasLimit: 80_000n }), "approve");
    await confirmed(makerVault.deposit(amount, wallet.address, { gasPrice, gasLimit: 260_000n }), "deposit");
    break;
  }
  case "withdraw": {
    const shares = parseAmount(arg1);
    await confirmed(makerVault.withdraw(shares, wallet.address, { gasPrice, gasLimit: 260_000n }), "withdraw");
    break;
  }
  case "allocate": {
    const amount = parseAmount(arg1);
    await confirmed(makerVault.allocate(amount, { gasPrice, gasLimit: 260_000n }), "allocate");
    break;
  }
  case "deallocate": {
    const amount = parseAmount(arg1);
    await confirmed(makerVault.deallocate(amount, { gasPrice, gasLimit: 260_000n }), "deallocate");
    break;
  }
  case "approve-signer": {
    if (!arg1) throw new Error("signer address required");
    const days = arg2 ? Number(arg2) : 30;
    const expiry = Math.floor(Date.now() / 1000) + days * 24 * 3600;
    await confirmed(makerVault.approveSessionSigner(arg1, expiry, { gasPrice, gasLimit: 120_000n }), "approveSessionSigner");
    break;
  }
  case "revoke-signer": {
    if (!arg1) throw new Error("signer address required");
    await confirmed(makerVault.revokeSessionSigner(arg1, { gasPrice, gasLimit: 100_000n }), "revokeSessionSigner");
    break;
  }
  default:
    console.error(
      "usage: vault-ops.mjs status|deposit <amt>|withdraw <shares>|allocate <amt>|deallocate <amt>|approve-signer <addr> [days]|revoke-signer <addr>",
    );
    process.exit(1);
}

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`missing env ${name}`);
  return value;
}

function parseAmount(raw) {
  if (!raw) throw new Error("amount required");
  if (raw.endsWith("u")) return BigInt(Math.round(Number(raw.slice(0, -1)) * 1e6));
  return BigInt(raw);
}

async function loadWallet() {
  if (process.env.MM_PRIVATE_KEY) return new Wallet(process.env.MM_PRIVATE_KEY, provider);
  if (process.env.MM_KEYSTORE_PATH && process.env.MM_KEYSTORE_PASSWORD) {
    const loaded = await Wallet.fromEncryptedJson(
      await readFile(process.env.MM_KEYSTORE_PATH, "utf8"),
      process.env.MM_KEYSTORE_PASSWORD,
    );
    return loaded.connect(provider);
  }
  throw new Error("set MM_PRIVATE_KEY or MM_KEYSTORE_PATH + MM_KEYSTORE_PASSWORD");
}

async function confirmed(txPromise, label) {
  const tx = await txPromise;
  const receipt = await tx.wait(1);
  if (receipt.status !== 1) throw new Error(`${label} failed: ${tx.hash}`);
  console.log(JSON.stringify({ step: label, hash: tx.hash, gasUsed: receipt.gasUsed.toString() }));
}
