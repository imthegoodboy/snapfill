import { useEffect, useState } from "react";
import { getAbiItem, type Hex } from "viem";
import { hubAbi, Phase, spokeAbi, Status } from "../lib/abi";
import { CHAINS, HUB, other, type ChainKey } from "../lib/chains";
import { findTx, type Located } from "../lib/txlookup";
import type { EscrowData, FillData } from "./useBoard";

/** The swap being followed on the route map. Persisted so a reload picks it up again. */
export interface ActiveSwap {
  orderId: Hex;
  origin: ChainKey;
  /** Browser time when the deposit transaction was confirmed (absent when resumed from history). */
  confirmedAt?: number;
  openTx?: Hex;
}

const KEY = "snapfill:active";
export function saveActive(a: ActiveSwap | null) {
  try {
    if (a) localStorage.setItem(KEY, JSON.stringify(a));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: the tracker just won't survive a reload */
  }
}
export function loadActive(): ActiveSwap | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as ActiveSwap) : null;
  } catch {
    return null;
  }
}

export interface Step {
  done: boolean;
  /** Browser time when this page first saw the step on-chain (only for swaps watched live). */
  seenAt?: number;
  /** The chain's own block time for the step, in seconds. */
  chainTime?: number;
  tx?: Hex;
}

export interface TrackerState {
  escrow?: EscrowData;
  fill?: FillData;
  hubPhase?: number;
  opened: Step;
  filled: Step;
  reacted: Step;
  closed: Step & { refunded?: boolean };
  error?: unknown;
}

const ZERO = "0x0000000000000000000000000000000000000000";
const empty = (): TrackerState => ({ opened: { done: false }, filled: { done: false }, reacted: { done: false }, closed: { done: false } });

const OPENED = getAbiItem({ abi: spokeAbi, name: "Opened" });
const FILLED = getAbiItem({ abi: spokeAbi, name: "Filled" });
const SETTLED = getAbiItem({ abi: spokeAbi, name: "Settled" });
const REFUNDED = getAbiItem({ abi: spokeAbi, name: "Refunded" });
const SETTLE_REQ = getAbiItem({ abi: hubAbi, name: "SettlementRequested" });
const REFUND_REQ = getAbiItem({ abi: hubAbi, name: "RefundRequested" });

/**
 * Follows one order across its origin chain, its destination chain and Reactive Lasna.
 *
 * Each network is polled by its own loop, so a slow RPC on one chain never delays the timestamp of a step on another
 * (a single combined poll made fills and repayments look simultaneous). State updates are functional merges, so loops
 * and transaction lookups can land in any order.
 */
export function useTracker(active: ActiveSwap | null) {
  const [state, setState] = useState<TrackerState>(empty);

  useEffect(() => {
    setState(empty());
    if (!active) return;
    const origin = CHAINS[active.origin];
    const dest = other(origin);
    const id = active.orderId;
    const live = !!active.confirmedAt;
    let alive = true;
    let closed = false;
    let fillTime: number | undefined; // block times, so the hub lookup can search around the right moment
    let closeTime: number | undefined;
    const timers = new Set<number>();
    const later = (fn: () => void, ms: number) => {
      const t = window.setTimeout(() => {
        timers.delete(t);
        fn();
      }, ms);
      timers.add(t);
    };
    const seen = (s?: number) => s ?? (live ? Date.now() : undefined);

    /** Runs `tick` every `every` ms (slower in a hidden tab) until it returns true. */
    const loop = (tick: () => Promise<boolean>, every: number) => {
      const run = async () => {
        if (!alive) return;
        let stop = false;
        try {
          stop = await tick();
        } catch (error) {
          if (alive) setState((s) => ({ ...s, error }));
        }
        if (alive && !stop) later(run, document.hidden ? 4_000 : every);
      };
      run();
    };

    /** Finds a step's transaction hash, retrying while the public RPC catches up. */
    const lookups = new Set<string>();
    const lookup = (key: keyof Pick<TrackerState, "opened" | "filled" | "reacted" | "closed">, c: Located, address: Hex, event: Parameters<typeof findTx>[2], at: number) => {
      if (lookups.has(key)) return;
      lookups.add(key);
      let tries = 0;
      const attempt = async () => {
        if (!alive) return;
        const tx = await findTx(c, address, event, id, at).catch(() => null);
        if (!alive) return;
        if (tx) setState((s) => ({ ...s, [key]: { ...s[key], tx } }));
        else if (++tries < 20) later(attempt, 3_000);
      };
      attempt();
    };

    // Origin chain: deposit opened, then settled or refunded.
    loop(async () => {
      const e = (await origin.client.readContract({ address: origin.spoke, abi: spokeAbi, functionName: "escrowOf", args: [id] })) as EscrowData;
      // Right after the deposit confirms, a load-balanced RPC node may not have the order yet and returns an empty
      // record (deadline 0, amounts 0). Treat that as "not visible yet", never as data.
      if (e.status === Status.None) return false;
      const isClosed = e.status === Status.Settled || e.status === Status.Refunded;
      setState((s) => ({
        ...s,
        escrow: e,
        opened: { ...s.opened, done: e.status !== Status.None, seenAt: s.opened.seenAt ?? active.confirmedAt, chainTime: Number(e.openedAt) || undefined, tx: s.opened.tx ?? active.openTx },
        closed: isClosed
          ? { ...s.closed, done: true, refunded: e.status === Status.Refunded, seenAt: seen(s.closed.seenAt), chainTime: Number(e.closedAt) }
          : s.closed,
        // A closed escrow proves the hub acted, even if its own poll hasn't caught up yet.
        reacted: isClosed && !s.reacted.done ? { ...s.reacted, done: true, seenAt: seen(undefined) } : s.reacted,
      }));
      if (e.status !== Status.None && !active.openTx) lookup("opened", origin, origin.spoke, OPENED, Number(e.openedAt));
      if (isClosed) {
        closed = true;
        closeTime = Number(e.closedAt);
        lookup("closed", origin, origin.spoke, e.status === Status.Refunded ? REFUNDED : SETTLED, Number(e.closedAt));
      }
      return isClosed;
    }, 400);

    // Destination chain: the solver's delivery.
    loop(async () => {
      if (closed) return true; // refunded orders never fill
      const f = await dest.client.readContract({ address: dest.spoke, abi: spokeAbi, functionName: "fills", args: [id] });
      if (f[0] === ZERO) return false;
      const fill: FillData = { solver: f[0], filledAt: f[1], repayTo: f[2] };
      fillTime = Number(fill.filledAt);
      setState((s) => ({ ...s, fill, filled: { ...s.filled, done: true, seenAt: seen(s.filled.seenAt), chainTime: Number(fill.filledAt) } }));
      lookup("filled", dest, dest.spoke, FILLED, Number(fill.filledAt));
      return true;
    }, 350);

    // Reactive Lasna: the hub's decision.
    let afterClose = 0;
    loop(async () => {
      const o = await HUB.client.readContract({ address: HUB.address, abi: hubAbi, functionName: "orders", args: [id] });
      const phase = Number(o[0]);
      const reacted = phase >= Phase.Settling;
      setState((s) => ({
        ...s,
        hubPhase: phase,
        reacted: reacted && !s.reacted.done ? { ...s.reacted, done: true, seenAt: seen(undefined) } : s.reacted,
      }));
      if (reacted) {
        const refund = phase === Phase.Refunding || phase === Phase.Refunded;
        const at = refund ? (closeTime ?? Math.floor(Date.now() / 1000)) : (fillTime ?? closeTime ?? Math.floor(Date.now() / 1000));
        lookup("reacted", HUB, HUB.address, refund ? REFUND_REQ : SETTLE_REQ, at);
      }
      return phase === Phase.Settled || phase === Phase.Refunded || (closed && ++afterClose > 10);
    }, 450);

    return () => {
      alive = false;
      for (const t of timers) window.clearTimeout(t);
    };
  }, [active?.orderId, active?.origin, active?.confirmedAt, active?.openTx]);

  return state;
}
