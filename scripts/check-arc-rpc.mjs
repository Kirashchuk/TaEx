import { createPublicClient, http, parseAbi } from "viem";

const expectedChainId = 5_042_002;
const rpcUrl = process.env.ARC_TESTNET_RPC_URL ?? "https://rpc.testnet.arc.network";
const wsUrl = process.env.ARC_TESTNET_WS_URL ?? "wss://rpc.testnet.arc.network";
const usdc = "0x3600000000000000000000000000000000000000";
const abi = parseAbi(["function decimals() view returns (uint8)"]);

const httpClient = createPublicClient({ transport: http(rpcUrl) });
const [httpChainId, wsChainId, blockNumber, code, decimals, clientVersion] = await Promise.all([
  httpClient.getChainId(),
  checkWsChainId(wsUrl),
  httpClient.getBlockNumber(),
  httpClient.getCode({ address: usdc }),
  httpClient.readContract({ address: usdc, abi, functionName: "decimals" }),
  httpClient.request({ method: "web3_clientVersion" }),
]);

if (httpChainId !== expectedChainId || wsChainId !== expectedChainId) throw new Error("Arc chain ID mismatch");
if (!code || code === "0x") throw new Error("Arc USDC interface has no code");
if (decimals !== 6) throw new Error(`Arc USDC decimals mismatch: ${decimals}`);
if ((process.env.REQUIRE_RETH_RPC ?? "true") !== "false" && !/reth/i.test(clientVersion)) {
  throw new Error(`Arc RPC is not backed by Reth: ${clientVersion}`);
}

console.log(JSON.stringify({ httpChainId, wsChainId, blockNumber: blockNumber.toString(), usdc, decimals, clientVersion }));

function checkWsChainId(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error("Arc WSS timed out"));
    }, 10_000);
    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }));
    });
    socket.addEventListener("message", (event) => {
      clearTimeout(timeout);
      const response = JSON.parse(String(event.data));
      const chainId = Number.parseInt(response.result, 16);
      socket.addEventListener("close", () => resolve(chainId), { once: true });
      socket.close();
    });
    socket.addEventListener("error", () => {
      clearTimeout(timeout);
      reject(new Error("Arc WSS failed"));
    });
  });
}
