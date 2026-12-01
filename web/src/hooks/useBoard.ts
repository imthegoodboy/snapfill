import type { Address, Hex } from "viem";
import { hubAbi, spokeAbi, Status } from "../lib/abi";
import { BASE, HUB, other, UNICHAIN, type SpokeChain } from "../lib/chains";
import { usePolling } from "./usePolling";

export interface OrderData {
  user: Address;
  inputToken: Address;
  inputAmount: bigint;
  outputToken: Address;
  outputAmount: bigint;
  recipient: Address;
  originChainId: bigint;
  originSpoke: Address;
  destinationChainId: bigint;
  destinationSpoke: Address;
  fillDeadline: bigint;
  nonce: bigint;
}

export interface EscrowData {
  status: number;
  closedAt: bigint;
  paidTo: Address;
  openedAt: bigint;
  order: OrderData;
}

export interface FillData {
  solver: Address;
  filledAt: bigint;
  repayTo: Address;
}

export type RowStatus = "waiting" | "settling" | "settled" | "refunded" | "expired";

export interface OrderRow {
  id: Hex;
  origin: SpokeChain;
  dest: SpokeChain;
  escrow: EscrowData;
  fill?: FillData;
  status: RowStatus;
  /** closedAt - filledAt in seconds, from the two chains' block clocks (approximate). */
  repaidAfter?: number;
}

export interface HubStats {
  settled: bigint;
  refunded: bigint;
  refundGrace: bigint;
}

const ZERO = "0x0000000000000000000000000000000000000000";

export function rowStatus(escrow: EscrowData, fill: FillData | undefined, nowSec: number): RowStatus {
  if (escrow.status === Status.Settled) return "settled";
  if (escrow.status === Status.Refunded) return "refunded";
  if (fill) return "settling";
  return nowSec > Number(escrow.order.fillDeadline) ? "expired" : "waiting";
}

async function readSpoke(c: SpokeChain, account: Address | undefined, limit: number): Promise<OrderRow[]> {
  const [ids, escrows] = account
    ? await c.client.readContract({ address: c.spoke, abi: spokeAbi, functionName: "userOrders", args: [account, 0n, BigInt(limit)] })
    : await c.client.readContract({ address: c.spoke, abi: spokeAbi, functionName: "recentOrders", args: [0n, BigInt(limit)] });
  if (!ids.length) return [];
  const dest = other(c);
  const fills = await dest.client.readContract({ address: dest.spoke, abi: spokeAbi, functionName: "fillsOf", args: [ids] });
  const now = Date.now() / 1000;
  return ids.map((id, i) => {
    const escrow = escrows[i] as EscrowData;
    const f = fills[i] as FillData;
    const fill = f.solver !== ZERO ? f : undefined;
    const status = rowStatus(escrow, fill, now);
    const repaidAfter = status === "settled" && fill ? Number(escrow.closedAt) - Number(fill.filledAt) : undefined;
    return { id, origin: c, dest, escrow, fill, status, repaidAfter };
  });
}

export function useBoard(account: Address | undefined, limit: number) {
  return usePolling(
    async () => {
      const [base, uni] = await Promise.all([readSpoke(BASE, account, limit), readSpoke(UNICHAIN, account, limit)]);
      return [...base, ...uni].sort((a, b) => Number(b.escrow.openedAt - a.escrow.openedAt)).slice(0, limit);
    },
    8_000,
    [account, limit],
  );
}

export function useNetworkStats() {
  return usePolling(
    async () => {
      const [settled, refunded, refundGrace, onBase, onUni] = await Promise.all([
        HUB.client.readContract({ address: HUB.address, abi: hubAbi, functionName: "settledCount" }),
        HUB.client.readContract({ address: HUB.address, abi: hubAbi, functionName: "refundedCount" }),
        HUB.client.readContract({ address: HUB.address, abi: hubAbi, functionName: "refundGrace" }),
        BASE.client.readContract({ address: BASE.spoke, abi: spokeAbi, functionName: "openedCount" }),
        UNICHAIN.client.readContract({ address: UNICHAIN.spoke, abi: spokeAbi, functionName: "openedCount" }),
      ]);
      return { settled, refunded, refundGrace, onBase, onUni };
    },
    15_000,
    [],
  );
}
