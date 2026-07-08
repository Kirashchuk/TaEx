import { useState } from "react";
import { ARC_CHAIN_ID, signerRegistryAbi } from "@templars/shared";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import { signerRegistryAddress } from "../config";
import { useSessionKey } from "../hooks/useSessionKey";

const SESSION_DAYS = 7;

export function SessionKeyPanel() {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { session, active, create, clear } = useSessionKey(address);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("Sign orders without a wallet popup for 7 days on this device.");

  const onArc = chainId === ARC_CHAIN_ID;
  const canTransact = Boolean(address && publicClient && signerRegistryAddress && onArc && !pending);

  async function enable() {
    if (!address || !publicClient) return;
    try {
      setPending(true);
      const expiry = Math.floor(Date.now() / 1000) + SESSION_DAYS * 24 * 3600;
      // generate + persist the ephemeral key first so a confirmed tx is never orphaned
      const created = create(expiry);
      setStatus("Approving session key…");
      const hash = await writeContractAsync({
        address: signerRegistryAddress,
        abi: signerRegistryAbi,
        functionName: "approveSigner",
        args: [created.address, BigInt(expiry)],
      });
      await publicClient.waitForTransactionReceipt({ hash });
      setStatus("1-click trading enabled. Orders now sign silently.");
    } catch (error) {
      clear();
      setStatus(error instanceof Error ? error.message : "Failed to enable");
    } finally {
      setPending(false);
    }
  }

  async function revoke() {
    if (!address || !publicClient || !session) return;
    try {
      setPending(true);
      setStatus("Revoking session key…");
      const hash = await writeContractAsync({
        address: signerRegistryAddress,
        abi: signerRegistryAbi,
        functionName: "revokeSigner",
        args: [session.address],
      });
      await publicClient.waitForTransactionReceipt({ hash });
      clear();
      setStatus("Session key revoked.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Failed to revoke");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="panel session-panel">
      <div className="panel-title"><h2>1-click trading</h2>{active ? <span className="session-live">● live</span> : null}</div>
      {active && session ? (
        <div className="session-body">
          <p className="session-remaining">Expires in {formatRemaining(session.expiry)}</p>
          <p className="session-key">Key {session.address.slice(0, 8)}…{session.address.slice(-6)}</p>
          <button type="button" disabled={!canTransact} onClick={() => void revoke()}>Revoke session key</button>
        </div>
      ) : (
        <div className="session-body">
          <button type="button" disabled={!canTransact} onClick={() => void enable()}>
            {pending ? "Enabling…" : `Enable 1-click trading (${SESSION_DAYS}d)`}
          </button>
        </div>
      )}
      <p className="session-status" role="status">{onArc ? status : "Switch to Arc Testnet to manage session keys."}</p>
    </section>
  );
}

function formatRemaining(expiry: number): string {
  const seconds = Math.max(0, expiry - Math.floor(Date.now() / 1000));
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  if (days > 0) return `${days}d ${hours}h`;
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours}h ${minutes}m`;
}
