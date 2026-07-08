import { useCallback, useEffect, useState } from "react";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { PrivateKeyAccount } from "viem/accounts";

// 1-click trading session key. The ephemeral private key lives ONLY in this browser's
// localStorage — that is what binds the delegation to this device. A leaked key can sign
// orders (trade margin) until expiry/revoke but can never move funds: withdrawals go
// straight from the owner wallet to the vault and never consult the SignerRegistry.
const STORAGE_PREFIX = "taex.sessionKey.";

export interface SessionKeyState {
  privateKey: `0x${string}`;
  address: `0x${string}`;
  expiry: number; // unix seconds
}

function storageKey(owner: string) {
  return `${STORAGE_PREFIX}${owner.toLowerCase()}`;
}

function load(owner: string | undefined): SessionKeyState | null {
  if (!owner || typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(storageKey(owner));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SessionKeyState;
    if (!parsed.privateKey || !parsed.address || !parsed.expiry) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function useSessionKey(owner: string | undefined) {
  const [session, setSession] = useState<SessionKeyState | null>(() => load(owner));

  useEffect(() => {
    setSession(load(owner));
  }, [owner]);

  const create = useCallback(
    (expiry: number): SessionKeyState => {
      if (!owner) throw new Error("connect a wallet first");
      const privateKey = generatePrivateKey();
      const address = privateKeyToAccount(privateKey).address;
      const next: SessionKeyState = { privateKey, address, expiry };
      window.localStorage.setItem(storageKey(owner), JSON.stringify(next));
      setSession(next);
      return next;
    },
    [owner],
  );

  const clear = useCallback(() => {
    if (!owner) return;
    window.localStorage.removeItem(storageKey(owner));
    setSession(null);
  }, [owner]);

  const now = Math.floor(Date.now() / 1000);
  const active = session !== null && session.expiry > now;
  const signerAccount: PrivateKeyAccount | null = active ? privateKeyToAccount(session!.privateKey) : null;

  return { session: active ? session : null, active, signerAccount, create, clear };
}
