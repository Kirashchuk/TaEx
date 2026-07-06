import { useQuery } from "@tanstack/react-query";
import { ARC_CHAIN_ID, ARC_USDC, erc20Abi, vaultAbi } from "@templars/shared";
import { useState } from "react";
import { parseUnits } from "viem";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import { collateralVaultAddress, relayUrl } from "../config";

export function AccountRisk() {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const [amount, setAmount] = useState("100");
  const [status, setStatus] = useState("Approve and deposit Arc Testnet USDC, or withdraw available collateral.");
  const [pending, setPending] = useState(false);
  const account = useQuery({
    queryKey: ["account", address],
    enabled: Boolean(address),
    queryFn: async () => {
      const response = await fetch(`${relayUrl}/v1/accounts/${address}`);
      if (!response.ok) throw new Error("account unavailable");
      return response.json() as Promise<{ collateral: string }>;
    },
  });
  const isDemo = !address || !account.data;
  const collateral = Number(account.data?.collateral ?? 10_845_320_000) / 1e6;
  const canTransact = Boolean(address && publicClient && collateralVaultAddress && chainId === ARC_CHAIN_ID && !pending);

  async function deposit() {
    if (!address || !publicClient || !collateralVaultAddress) return;
    try {
      setPending(true);
      const value = parseUnits(amount, 6);
      if (value <= 0n) throw new Error("Enter a positive amount");
      setStatus("Approving Arc USDC…");
      const approval = await writeContractAsync({ address: ARC_USDC, abi: erc20Abi, functionName: "approve", args: [collateralVaultAddress, value] });
      await publicClient.waitForTransactionReceipt({ hash: approval });
      setStatus("Depositing collateral…");
      const hash = await writeContractAsync({ address: collateralVaultAddress, abi: vaultAbi, functionName: "deposit", args: [value] });
      await publicClient.waitForTransactionReceipt({ hash });
      setStatus("Deposit confirmed on Arc Testnet.");
      await account.refetch();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Deposit failed");
    } finally {
      setPending(false);
    }
  }

  async function withdraw() {
    if (!address || !publicClient || !collateralVaultAddress) return;
    try {
      setPending(true);
      const value = parseUnits(amount, 6);
      if (value <= 0n) throw new Error("Enter a positive amount");
      setStatus("Withdrawing collateral…");
      const hash = await writeContractAsync({ address: collateralVaultAddress, abi: vaultAbi, functionName: "withdraw", args: [value, address] });
      await publicClient.waitForTransactionReceipt({ hash });
      setStatus("Withdrawal confirmed on Arc Testnet.");
      await account.refetch();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Withdrawal failed");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="panel collateral-panel" id="collateral">
      <div className="panel-title"><h2>Collateral (USDC) {isDemo ? "· Demo" : ""}</h2><button type="button" onClick={() => void account.refetch()}>Refresh</button></div>
      <dl className="risk-list">
        <div><dt>Available</dt><dd>{collateral.toLocaleString(undefined, { minimumFractionDigits: 2 })}</dd></div>
        <div><dt>Margin used</dt><dd>{isDemo ? "2,154.68" : "—"}</dd></div>
        <div><dt>Margin ratio</dt><dd>{isDemo ? "20.00%" : "—"}</dd></div>
        <div><dt>Maintenance margin</dt><dd>{isDemo ? "1,077.34" : "—"}</dd></div>
        <div><dt>Account equity</dt><dd>{isDemo ? "13,000.00" : collateral.toFixed(2)}</dd></div>
      </dl>
      <div className="collateral-actions">
        <label>Amount<input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" /></label>
        <div><button type="button" disabled={!canTransact} onClick={() => void deposit()}>Deposit</button><button type="button" disabled={!canTransact} onClick={() => void withdraw()}>Withdraw</button></div>
        <p role="status">{chainId && chainId !== ARC_CHAIN_ID ? "Switch to Arc Testnet to transact." : status}</p>
      </div>
      <div className="risk-meter"><span>Risk · margin ratio</span><b>{isDemo ? "20.0%" : "—"}</b><i><span /></i></div>
    </section>
  );
}
