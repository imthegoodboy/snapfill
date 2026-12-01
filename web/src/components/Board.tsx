import { Fragment, useEffect, useState } from "react";
import { getAbiItem, type Hex } from "viem";
import { useOrderActions } from "../hooks/useAction";
import { useBoard, useNetworkStats, type OrderRow } from "../hooks/useBoard";
import { useWallet } from "../hooks/useWallet";
import { hubAbi, spokeAbi } from "../lib/abi";
import { HUB } from "../lib/chains";
import { countdown, formatAmount, shortAddr, timeAgo } from "../lib/format";
import { findTx } from "../lib/txlookup";
import type { ActiveSwap } from "../hooks/useTracker";
import { TxLink } from "./TxLink";

const STATUS_TEXT: Record<OrderRow["status"], string> = {
  waiting: "Waiting for a solver",
  settling: "Delivered, repaying",
  settled: "Settled",
  expired: "Expired",
  refunded: "Refunded",
};

const OPENED = getAbiItem({ abi: spokeAbi, name: "Opened" });
const FILLED = getAbiItem({ abi: spokeAbi, name: "Filled" });
const SETTLED = getAbiItem({ abi: spokeAbi, name: "Settled" });
const REFUNDED = getAbiItem({ abi: spokeAbi, name: "Refunded" });
const SETTLE_REQ = getAbiItem({ abi: hubAbi, name: "SettlementRequested" });
const REFUND_REQ = getAbiItem({ abi: hubAbi, name: "RefundRequested" });

/** Block timestamps are whole seconds on chains whose clocks differ slightly, so sub-second gaps can read 0 or less. */
function repaidText(seconds?: number): string {
  if (seconds === undefined) return "–";
  return seconds <= 0 ? "< 1 s" : `≈ ${seconds} s`;
}

function median(xs: number[]): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

type Trail = { open?: Hex | null; fill?: Hex | null; hub?: Hex | null; close?: Hex | null };

/** Looks up the four transactions of one order, only when its row is opened (public RPC log limits are tight). */
function useTrail(row: OrderRow): Trail {
  const [trail, setTrail] = useState<Trail>({});
  useEffect(() => {
    let alive = true;
    const set = (k: keyof Trail) => (tx: Hex | null) => alive && setTrail((t) => ({ ...t, [k]: tx }));
    const fail = (k: keyof Trail) => () => alive && setTrail((t) => ({ ...t, [k]: null }));
    const { origin, dest, escrow, fill, id } = row;
    findTx(origin, origin.spoke, OPENED, id, Number(escrow.openedAt)).then(set("open"), fail("open"));
    if (fill) findTx(dest, dest.spoke, FILLED, id, Number(fill.filledAt)).then(set("fill"), fail("fill"));
    if (row.status === "settled" || row.status === "refunded") {
      const refunded = row.status === "refunded";
      findTx(origin, origin.spoke, refunded ? REFUNDED : SETTLED, id, Number(escrow.closedAt)).then(set("close"), fail("close"));
      if (!refunded || !fill) {
        const at = fill ? Number(fill.filledAt) : Number(escrow.closedAt);
        findTx(HUB, HUB.address, refunded ? REFUND_REQ : SETTLE_REQ, id, at).then(set("hub"), fail("hub"));
      }
    } else if (row.status === "settling" && fill) {
      findTx(HUB, HUB.address, SETTLE_REQ, id, Number(fill.filledAt)).then(set("hub"), fail("hub"));
    }
    return () => {
      alive = false;
    };
  }, [row.id, row.status]);
  return trail;
}

function TrailCell({ label, explorer, hash, done }: { label: string; explorer: string; hash?: Hex | null; done: boolean }) {
  return (
    <div>
      <span>{label}</span>
      {!done ? "Not yet" : hash ? <TxLink explorer={explorer} hash={hash} /> : hash === null ? "Not found by the public RPC" : "Looking up…"}
    </div>
  );
}

function Detail({ row, refundGrace, onFollow, onChanged }: { row: OrderRow; refundGrace: number; onFollow: (a: ActiveSwap) => void; onChanged: () => void }) {
  const trail = useTrail(row);
  const { busy, fill, resolve, account } = useOrderActions(onChanged);
  const now = Date.now() / 1000;
  const o = row.escrow.order;
  const refundable = row.status === "expired" && now > Number(o.fillDeadline) + refundGrace;
  const stuck = row.status === "settling" && row.fill && now - Number(row.fill.filledAt) > 45;
  const closedLabel = row.status === "refunded" ? `Refund on ${row.origin.short}` : `Repayment on ${row.origin.short}`;

  return (
    <>
      <div className="trail">
        <TrailCell label={`Deposit on ${row.origin.short}`} explorer={row.origin.explorer} hash={trail.open} done />
        <TrailCell label={`Delivery on ${row.dest.short}`} explorer={row.dest.explorer} hash={trail.fill} done={!!row.fill} />
        <TrailCell
          label="Reactive hub on Lasna"
          explorer={HUB.explorer}
          hash={trail.hub}
          done={row.status === "settled" || row.status === "refunded" || row.status === "settling"}
        />
        <TrailCell label={closedLabel} explorer={row.origin.explorer} hash={trail.close} done={row.status === "settled" || row.status === "refunded"} />
      </div>
      {row.status === "expired" && !refundable && (
        <p className="hint warn">
          No solver delivered before the deadline. Refunds open in {countdown(Number(o.fillDeadline) + refundGrace)}, once a
          last-second delivery would have reached the hub.
        </p>
      )}
      {row.status === "waiting" && (
        <p className="hint">Waiting for a solver. Deadline in {countdown(Number(o.fillDeadline))}.</p>
      )}
      <p className="hint">
        Sender {shortAddr(o.user)}, recipient {shortAddr(o.recipient)}
        {row.fill ? `, solver ${shortAddr(row.fill.solver)}` : ""}. Order {row.id.slice(0, 10)}…
      </p>
      <div className="notice-actions" style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 12 }}>
        <button className="btn small" onClick={() => onFollow({ orderId: row.id, origin: row.origin.key })}>
          Show on the route map
        </button>
        {row.status === "waiting" && (
          <button className="btn small" disabled={!!busy || !account} onClick={() => fill(row.dest, o)} title={account ? undefined : "Connect a wallet first"}>
            {busy ?? `Deliver it from ${row.dest.short}`}
          </button>
        )}
        {refundable && (
          <button className="btn small" disabled={!!busy || !account} onClick={() => resolve(row.origin, row.id, "refund")}>
            {busy ?? "Request refund"}
          </button>
        )}
        {stuck && (
          <button className="btn small" disabled={!!busy || !account} onClick={() => resolve(row.origin, row.id, "retry")}>
            {busy ?? "Resend repayment"}
          </button>
        )}
      </div>
    </>
  );
}

type Stats = ReturnType<typeof useNetworkStats>["data"];

export function Board({ onFollow, stats, refreshKey }: { onFollow: (a: ActiveSwap) => void; stats: Stats; refreshKey: number }) {
  const { account } = useWallet();
  const [mine, setMine] = useState(false);
  const [limit, setLimit] = useState(20);
  const [openId, setOpenId] = useState<Hex | null>(null);
  const board = useBoard(mine && account ? account : undefined, limit);
  const rows = board.data ?? [];
  const med = median(rows.flatMap((r) => (r.repaidAfter !== undefined ? [r.repaidAfter] : [])));
  const grace = Number(stats?.refundGrace ?? 60n);

  // Re-read right away when something happened elsewhere on the page (e.g. a swap was just opened).
  useEffect(() => {
    if (refreshKey) board.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  useEffect(() => {
    if (!account) setMine(false);
  }, [account]);

  return (
    <section className="board" id="orders" aria-labelledby="orders-h">
      <div className="wrap">
        <div className="board-head">
          <div>
            <h2 id="orders-h">Every swap, read from the contracts</h2>
            <p>
              {stats
                ? `The Reactive hub has settled ${stats.settled} swaps and refunded ${stats.refunded} since it went live.`
                : "Reading the hub on Reactive Lasna…"}
              {med !== undefined
                ? ` Among the swaps below, the solver was repaid a median of ${med <= 0 ? "under a second" : `about ${med} s`} after delivering (block clocks).`
                : ""}
            </p>
          </div>
          <div className="segmented" role="group" aria-label="Which swaps">
            <button aria-pressed={!mine} onClick={() => setMine(false)}>
              All swaps
            </button>
            <button aria-pressed={mine} onClick={() => setMine(true)} disabled={!account} title={account ? undefined : "Connect a wallet to see yours"}>
              Mine
            </button>
          </div>
        </div>

        {board.loading && !board.data ? (
          <div className="empty">Reading orders from Base Sepolia and Unichain Sepolia…</div>
        ) : board.error && !board.data ? (
          <div className="empty">Couldn't reach the networks. Retrying automatically.</div>
        ) : !rows.length ? (
          <div className="empty">{mine ? "You haven't opened a swap from this wallet yet." : "No swaps yet. Start one above."}</div>
        ) : (
          <div className="table-scroll">
          <table className="orders">
            <thead>
              <tr>
                <th scope="col">Route</th>
                <th scope="col" className="num hide-sm">
                  Amount
                </th>
                <th scope="col">Status</th>
                <th scope="col" className="hide-sm">
                  Opened
                </th>
                <th scope="col" className="num hide-sm">
                  Repaid after
                </th>
                <th scope="col">
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const isOpen = openId === r.id;
                return (
                  <Fragment key={r.id}>
                    <tr>
                      <td>
                        <span className="route-cell">
                          <span className={`dot ${r.origin.key}`} aria-hidden="true" />
                          {r.origin.short}
                          <span style={{ color: "var(--ink-2)", fontWeight: 400 }}>to</span>
                          <span className={`dot ${r.dest.key}`} aria-hidden="true" />
                          {r.dest.short}
                        </span>
                      </td>
                      <td className="num hide-sm">{formatAmount(r.escrow.order.inputAmount)} tUSD</td>
                      <td>
                        <span className={`status ${r.status}`}>{STATUS_TEXT[r.status]}</span>
                        {r.repaidAfter !== undefined && <span className="status-sub show-sm">repaid {repaidText(r.repaidAfter)} after delivery</span>}
                      </td>
                      <td className="hide-sm">{timeAgo(Number(r.escrow.openedAt))}</td>
                      <td className="num hide-sm">{repaidText(r.repaidAfter)}</td>
                      <td className="num">
                        <button
                          className="btn small quiet"
                          aria-expanded={isOpen}
                          aria-label={isOpen ? "Hide details" : "Show details"}
                          onClick={() => setOpenId(isOpen ? null : r.id)}
                        >
                          <span className="hide-sm">{isOpen ? "Hide" : "Details"}</span>
                          <svg className="show-sm" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" style={{ rotate: isOpen ? "180deg" : "0deg" }}>
                            <path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </button>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="detail">
                        <td colSpan={6}>
                          <Detail row={r} refundGrace={grace} onFollow={onFollow} onChanged={board.refresh} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
        {rows.length >= limit && (
          <button className="btn more" onClick={() => setLimit((l) => l + 20)}>
            Show 20 more
          </button>
        )}
      </div>
    </section>
  );
}
