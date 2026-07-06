import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Wallet } from "ethers";

const runtime = resolve(process.cwd(), ".runtime");
const keystoreDirectory = resolve(runtime, "keystores");
const keystorePath = resolve(keystoreDirectory, "relay.json");
const envPath = resolve(runtime, "relay.env");
const password = randomBytes(48).toString("base64url");
const wallet = Wallet.createRandom();

await mkdir(keystoreDirectory, { recursive: true });
await writeFile(keystorePath, await wallet.encrypt(password), { encoding: "utf8", mode: 0o600 });
await writeFile(
  envPath,
  [
    `RELAY_KEYSTORE_PATH=${keystorePath}`,
    `RELAY_KEYSTORE_PASSWORD=${password}`,
    `SETTLEMENT_RELAY_ADDRESS=${wallet.address}`,
    "",
  ].join("\n"),
  { encoding: "utf8", mode: 0o600 },
);

console.log(JSON.stringify({ address: wallet.address, keystorePath, envPath }));

