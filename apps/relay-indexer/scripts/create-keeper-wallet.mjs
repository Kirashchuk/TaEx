// Creates the keeper wallet (funding + liquidation service) following the relay wallet pattern.
// The keeper gets its own key so its gas spend is accounted separately and its nonce stream
// never races the deployer-driven oracle publisher.
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { Wallet } from "ethers";

const runtime = resolve(process.cwd(), ".runtime");
const keystoreDirectory = resolve(runtime, "keystores");
const keystorePath = resolve(keystoreDirectory, "keeper.json");
const envPath = resolve(runtime, "keeper.env");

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
    `KEEPER_KEYSTORE_PATH=${keystorePath}`,
    `KEEPER_KEYSTORE_PASSWORD=${password}`,
    `KEEPER_ADDRESS=${wallet.address}`,
    "",
  ].join("\n"),
  { encoding: "utf8", mode: 0o600 },
);

console.log(JSON.stringify({ address: wallet.address, keystorePath, envPath }));
