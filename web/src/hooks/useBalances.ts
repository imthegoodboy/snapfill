import type { Address } from "viem";
import { tokenAbi } from "../lib/abi";
import { BASE, UNICHAIN, type ChainKey, type SpokeChain } from "../lib/chains";
import { usePolling } from "./usePolling";

export interface ChainBalances {
  token: bigint;
  eth: bigint;
  /** Allowance granted to this chain's spoke. */
  allowance: bigint;
}

async function read(c: SpokeChain, account: Address): Promise<ChainBalances> {
  const [token, allowance, eth] = await Promise.all([
    c.client.readContract({ address: c.token, abi: tokenAbi, functionName: "balanceOf", args: [account] }),
    c.client.readContract({ address: c.token, abi: tokenAbi, functionName: "allowance", args: [account, c.spoke] }),
    c.client.getBalance({ address: account }),
  ]);
  return { token, allowance, eth };
}

export function useBalances(account?: Address) {
  return usePolling<Record<ChainKey, ChainBalances> | undefined>(
    async () => {
      if (!account) return undefined;
      const [base, unichain] = await Promise.all([read(BASE, account), read(UNICHAIN, account)]);
      return { base, unichain };
    },
    10_000,
    [account],
  );
}
