import { useCallback, useState } from "react";
import type { Hex } from "viem";
import { TxLink } from "../components/TxLink";
import { spokeAbi, tokenAbi } from "../lib/abi";
import type { SpokeChain } from "../lib/chains";
import { explainError } from "../lib/errors";
import type { OrderData } from "./useBoard";
import { useToasts } from "./useToasts";
import { useWallet } from "./useWallet";

/**
 * Order-level actions anyone can take: deliver an order as a solver, ask the hub to refund an expired order, or ask
 * it to resend a settlement. Each shows progress and explains failures in plain words.
 */
export function useOrderActions(onDone?: () => void) {
  const { account, send } = useWallet();
  const { push } = useToasts();
  const [busy, setBusy] = useState<string | null>(null);

  const run = useCallback(
    async (title: string, fn: (progress: (label: string) => void, submitted: (c: SpokeChain, h: Hex) => void) => Promise<void>) => {
      setBusy("Confirm in your wallet…");
      try {
        await fn(setBusy, (c, h) => {
          setBusy(`Waiting for ${c.name}…`);
          push({ kind: "info", title: `${title}: transaction sent`, body: <TxLink explorer={c.explorer} hash={h} label="View transaction" /> });
        });
        return true;
      } catch (e) {
        push({ kind: "err", title: `${title} didn't go through`, body: explainError(e) });
        return false;
      } finally {
        setBusy(null);
        onDone?.();
      }
    },
    [push, onDone],
  );

  /** Deliver `order` from the connected wallet on its destination chain; the hub repays the wallet on the origin. */
  const fill = useCallback(
    (dest: SpokeChain, order: OrderData) =>
      run("Delivery", async (progress, submitted) => {
        if (!account) throw new Error("Connect a wallet first.");
        const [balance, allowance] = await Promise.all([
          dest.client.readContract({ address: dest.token, abi: tokenAbi, functionName: "balanceOf", args: [account] }),
          dest.client.readContract({ address: dest.token, abi: tokenAbi, functionName: "allowance", args: [account, dest.spoke] }),
        ]);
        if (balance < order.outputAmount) {
          progress(`Getting test tUSD on ${dest.short}…`);
          await send(dest, { address: dest.token, abi: tokenAbi, functionName: "faucet", args: [] }, (h) => submitted(dest, h));
        }
        if (allowance < order.outputAmount) {
          progress("Approve the delivery amount…");
          await send(dest, { address: dest.token, abi: tokenAbi, functionName: "approve", args: [dest.spoke, order.outputAmount] }, (h) => submitted(dest, h));
        }
        progress("Confirm the delivery…");
        await send(dest, { address: dest.spoke, abi: spokeAbi, functionName: "fill", args: [order, account] }, (h) => submitted(dest, h));
        push({ kind: "ok", title: "Delivered. The hub will repay you on the other chain." });
      }),
    [run, send, account, push],
  );

  /** Emits ResolutionRequested on the origin spoke: the hub then refunds an expired order or resends a settlement. */
  const resolve = useCallback(
    (origin: SpokeChain, orderId: Hex, what: "refund" | "retry") =>
      run(what === "refund" ? "Refund request" : "Repayment retry", async (_p, submitted) => {
        await send(origin, { address: origin.spoke, abi: spokeAbi, functionName: "requestResolution", args: [orderId] }, (h) => submitted(origin, h));
        push({ kind: "ok", title: what === "refund" ? "Refund requested. The hub will return the deposit." : "Retry requested. The hub will resend the repayment." });
      }),
    [run, send, push],
  );

  return { busy, fill, resolve, account };
}
