import type { Hex } from "viem";
import { shortHash } from "../lib/format";

export function TxLink({ explorer, hash, label }: { explorer: string; hash?: Hex | null; label?: string }) {
  if (!hash) return null;
  return (
    <a href={`${explorer}/tx/${hash}`} target="_blank" rel="noreferrer noopener" title={hash}>
      {label ?? shortHash(hash)}
    </a>
  );
}

export function AddressLink({ explorer, address, label }: { explorer: string; address: string; label?: string }) {
  return (
    <a href={`${explorer}/address/${address}`} target="_blank" rel="noreferrer noopener" title={address}>
      {label ?? `${address.slice(0, 6)}…${address.slice(-4)}`}
    </a>
  );
}
