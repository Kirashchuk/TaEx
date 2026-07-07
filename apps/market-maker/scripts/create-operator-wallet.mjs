// Creates the market-maker operator wallet (the MakerVault trading account, ADR-0005)
// following the relay/keeper wallet pattern. The operator gets its own key so vault
// funds never mix with deployer/relay balances and its nonce stream stays isolated.
import { randomBytes } from "node:crypto";
import { mkdir, writeFile, access } from "node:fs/promises";
import { resolve } from "node:path";
import { Wallet } from "ethers";

const runtime = resolve(process.cwd(), ".runtime");
const keystoreDirectory = resolve(runtime, "keystores");
const keystorePath = resolve(keystoreDirectory, "market-maker.json");
const envPath = resolve(runtime, "market-maker.env");

try {
  await access(keystorePath);
  console.error(`refusing to overwrite existing keystore: ${keystorePath}`);
  process.exit(1);
} catch {
  // keystore does not exist yet — proceed
}

const password = randomBytes(48).toString("base64url");
const wallet = Wallet.createRandom();

await mkdir(keystoreDirectory, { recursive: true });
await writeFile(keystorePath, await wallet.encrypt(password), { encoding: "utf8", mode: 0o600 });
await writeFile(
  envPath,
  [
    `MM_OPERATOR_ADDRESS=${wallet.address}`,
    `MM_KEYSTORE_PATH=${keystorePath}`,
    `MM_KEYSTORE_PASSWORD=${password}`,
    "",
  ].join("\n"),
  { encoding: "utf8", mode: 0o600 },
);

console.log(JSON.stringify({ operator: wallet.address, keystorePath, envPath }, null, 2));
