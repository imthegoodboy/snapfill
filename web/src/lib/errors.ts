import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";

const REVERTS: Record<string, string> = {
  WrongChain: "This order belongs to another chain.",
  WrongSpoke: "This order is for a different Snapfill contract.",
  SameChain: "Pick a different chain to receive on.",
  ZeroAmount: "Enter an amount above zero.",
  ZeroAddress: "Enter a recipient address.",
  BadDeadline: "The deadline must be between now and one hour from now.",
  OrderExists: "This exact order already exists. Change the amount and try again.",
  OrderNotOpen: "This order is already settled or refunded.",
  AlreadyFilled: "Another solver filled this order first.",
  FillExpired: "The order's deadline has passed, so it can no longer be filled.",
  NotUser: "Only the person who opened the order can do this.",
  TooEarly: "Too early: the emergency refund opens one day after the deadline.",
  TransferFailed: "The token transfer failed. Check your balance and approval.",
};

/** Turns any wallet, RPC or contract error into one plain sentence that says what happened and what to do. */
export function explainError(err: unknown): string {
  const anyErr = err as { code?: number; message?: string };
  if (anyErr?.code === 4001 || anyErr?.code === -32003) return "You declined the request in your wallet.";

  if (err instanceof BaseError) {
    if (err.walk((e) => e instanceof UserRejectedRequestError)) return "You declined the request in your wallet.";

    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    const name = revert?.data?.errorName;
    if (name && REVERTS[name]) return REVERTS[name];
    if (revert?.reason) return `The contract rejected this: ${revert.reason}.`;

    const msg = `${err.shortMessage} ${err.details ?? ""}`.toLowerCase();
    if (msg.includes("insufficient funds")) return "Not enough ETH to pay for gas on this network.";
    if (msg.includes("nonce")) return "Your wallet's transaction count is out of sync. Wait a few seconds and try again.";
    if (msg.includes("chain") && msg.includes("mismatch")) return "Your wallet is on a different network. Switch and try again.";
    if (msg.includes("timed out") || msg.includes("timeout") || msg.includes("fetch")) {
      return "The network did not answer in time. Try again in a moment.";
    }
    return err.shortMessage;
  }
  return anyErr?.message ?? "Something went wrong. Try again.";
}
