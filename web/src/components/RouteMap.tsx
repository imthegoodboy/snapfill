import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { Step, TrackerState, ActiveSwap } from "../hooks/useTracker";
import { useOrderActions } from "../hooks/useAction";
import { CHAINS, HUB, other } from "../lib/chains";
import { countdown, formatAmount, formatDuration, formatSplit } from "../lib/format";
import { TxLink } from "./TxLink";

interface Props {
  active: ActiveSwap | null;
  t: TrackerState;
  refundGrace?: bigint;
  onClear: () => void;
  onChanged: () => void;
}

type Station = {
  key: string;
  chain: "base" | "unichain" | "hub";
  title: string;
  where: string;
  step?: Step;
  explorer?: string;
  next?: "base" | "unichain" | "hub";
};

const colorVar = (k?: "base" | "unichain" | "hub") => (k === "base" ? "var(--base)" : k === "unichain" ? "var(--uni)" : "var(--hub)");

function useNow(ms: number, on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms, on]);
  return now;
}

/**
 * When this page saw each step. A later step proves the earlier ones already happened (the hub only reacts to a
 * delivery, and only the hub can close an escrow), so if a slower RPC reported an earlier step late, its time is
 * capped at the later step's: "no later than".
 */
function seenTimes(t: TrackerState): Map<Step, number | undefined> {
  const order = [t.opened, t.filled, t.reacted, t.closed];
  const out = new Map<Step, number | undefined>();
  let cap = Infinity;
  for (let i = order.length - 1; i >= 0; i--) {
    const s = order[i].seenAt;
    if (s !== undefined) cap = Math.min(cap, s);
    out.set(order[i], s === undefined ? undefined : Math.min(s, cap));
  }
  return out;
}

/** Split for a station: browser-clock time when this page watched it happen, else the chains' block times (≈). */
function split(step: Step | undefined, t: TrackerState, seen: Map<Step, number | undefined>) {
  if (!step?.done) return { text: "–", approx: false };
  if (step === t.opened) return { text: "0.00", approx: false };
  const at = seen.get(step);
  if (at && t.opened.seenAt) {
    // Seen only after a later step (its network's RPC was slower): we know an upper bound, so say so.
    const capped = step.seenAt !== undefined && step.seenAt - at > 150;
    return { text: `${capped ? "≤" : ""}${formatSplit(at - t.opened.seenAt)}`, approx: false };
  }
  if (step.chainTime && t.opened.chainTime) return { text: formatSplit((step.chainTime - t.opened.chainTime) * 1000), approx: true };
  return { text: "", approx: false };
}

export function RouteMap({ active, t, refundGrace, onClear, onChanged }: Props) {
  const closed = t.closed.done;
  const live = !!active && !closed;
  const now = useNow(live && t.opened.seenAt ? 100 : 1000, !!active);
  const { busy, fill, resolve, account } = useOrderActions(onChanged);

  const origin = active ? CHAINS[active.origin] : CHAINS.base;
  const dest = other(origin);
  // Only trust order details once the deposit is visible on-chain (see useTracker: stale nodes return empty records).
  const order = t.opened.done ? t.escrow?.order : undefined;
  const refunding = t.closed.refunded || t.hubPhase === 4 || t.hubPhase === 6;
  const toYou = !!order && !!account && order.recipient.toLowerCase() === account.toLowerCase();

  const stations: Station[] = [
    { key: "opened", chain: origin.key, title: "Deposit locked", where: origin.name, step: t.opened, explorer: origin.explorer, next: dest.key },
    {
      key: "filled",
      chain: dest.key,
      title:
        refunding && !t.filled.done
          ? "No solver delivered before the deadline"
          : order
            ? `${t.filled.done ? "Solver delivered" : "A solver delivers"} ${formatAmount(order.outputAmount)} tUSD${toYou ? " to you" : ""}`
            : "Solver delivers on the other chain",
      where: dest.name,
      step: t.filled,
      explorer: dest.explorer,
      next: "hub",
    },
    {
      key: "reacted",
      chain: "hub",
      title: refunding ? "Reactive hub ordered a refund" : "Reactive hub saw it and ordered repayment",
      where: "Reactive Lasna",
      step: t.reacted,
      explorer: HUB.explorer,
      next: origin.key,
    },
    {
      key: "closed",
      chain: origin.key,
      title: refunding ? "Deposit returned to you" : "Solver repaid from your deposit",
      where: origin.name,
      step: t.closed,
      explorer: origin.explorer,
    },
  ];
  const current = active ? stations.findIndex((s) => !s.step?.done) : -1;
  const seen = seenTimes(t);

  const elapsed =
    t.opened.seenAt && (closed ? t.closed.seenAt : now) ? (closed ? t.closed.seenAt! : now) - t.opened.seenAt : undefined;

  // ------------------------------------------------------------ what to tell the user, and what they can do
  const nowSec = now / 1000;
  const deadline = order ? Number(order.fillDeadline) : 0;
  const refundAt = deadline + Number(refundGrace ?? 60n);
  const sinceOpen = t.opened.chainTime ? nowSec - t.opened.chainTime : 0;
  const sinceFill = t.filled.seenAt ? (now - t.filled.seenAt) / 1000 : t.filled.chainTime ? nowSec - t.filled.chainTime : 0;

  let notice: ReactNode = null;
  if (active && order && t.escrow) {
    if (closed && !t.closed.refunded) {
      // Use the browser clock only if the delivery was seen on its own; a capped ("no later than") time would
      // understate the gap, so fall back to block times then.
      const fSeen = t.filled.seenAt;
      const capped = fSeen !== undefined && seen.get(t.filled) !== fSeen;
      const loop =
        t.closed.seenAt && fSeen && !capped && t.closed.seenAt - fSeen >= 50
          ? formatDuration(t.closed.seenAt - fSeen)
          : t.closed.chainTime && t.filled.chainTime
            ? `about ${t.closed.chainTime - t.filled.chainTime} s`
            : undefined;
      notice = (
        <div className="notice ok">
          <p>
            Done. {formatAmount(order.outputAmount)} tUSD arrived on {dest.name}
            {loop ? `, and the solver was repaid ${loop} after delivering` : ""}.
          </p>
          <div className="actions">
            <button className="btn small" onClick={onClear}>
              New swap
            </button>
          </div>
        </div>
      );
    } else if (closed) {
      notice = (
        <div className="notice ok">
          <p>
            Refunded. {formatAmount(order.inputAmount)} tUSD is back with {toYou || order.user.toLowerCase() === account?.toLowerCase() ? "you" : "the sender"} on {origin.name}.
          </p>
          <div className="actions">
            <button className="btn small" onClick={onClear}>
              New swap
            </button>
          </div>
        </div>
      );
    } else if (t.filled.done) {
      if (sinceFill > 45 && !t.closed.done)
        notice = (
          <div className="notice warn">
            <p>Delivered, but the repayment hasn't landed yet. Ask the hub to send it again; it can only pay once.</p>
            <div className="actions">
              <button className="btn small" disabled={!!busy || !account} onClick={() => resolve(origin, active.orderId, "retry")}>
                {busy ?? "Resend repayment"}
              </button>
            </div>
          </div>
        );
    } else if (nowSec > refundAt) {
      notice = (
        <div className="notice warn">
          <p>No solver delivered before the deadline. Ask the hub to return the deposit.</p>
          <div className="actions">
            <button className="btn small" disabled={!!busy || !account || refunding} onClick={() => resolve(origin, active.orderId, "refund")}>
              {busy ?? (refunding ? "Refund on its way" : "Request refund")}
            </button>
          </div>
        </div>
      );
    } else if (nowSec > deadline) {
      notice = (
        <div className="notice warn">
          <p>The deadline passed without a delivery. Refunds open in {countdown(refundAt, now)}, once any late delivery would have reached the hub.</p>
        </div>
      );
    } else if (sinceOpen > 15) {
      notice = (
        <div className="notice">
          <p>
            No solver has delivered yet. You can deliver it yourself from {dest.short} and be repaid on {origin.short}, or wait.
            The deadline is in {countdown(deadline, now)}; after that you can get a refund.
          </p>
          <div className="actions">
            <button className="btn small" disabled={!!busy || !account} onClick={() => fill(dest, order)}>
              {busy ?? "Deliver it myself"}
            </button>
          </div>
        </div>
      );
    }
  }

  return (
    <div className="route" aria-live="polite">
      <div className="leg-head">
        <h2>{!active ? "Your swap, step by step" : closed ? (t.closed.refunded ? "Swap refunded" : "Swap complete") : "Following your swap"}</h2>
        {elapsed !== undefined && (
          <span className="elapsed" aria-label={`Elapsed ${formatDuration(elapsed)}`}>
            {(elapsed / 1000).toFixed(elapsed < 600_000 ? 2 : 0)} s
          </span>
        )}
      </div>
      <p className="sub">
        {!active
          ? "Each step appears here the moment it lands on-chain, timed from when your deposit is locked."
          : !t.opened.seenAt && t.opened.done
            ? "Times marked ≈ come from each chain's block clock, which can differ by about a second."
            : `Order ${active.orderId.slice(0, 10)}…, from ${origin.name} to ${dest.name}.`}
      </p>

      <ol className="stations">
        {stations.map((s, i) => {
          const sp = split(s.step, t, seen);
          const cls = ["station", s.chain, s.step?.done ? "done" : "", i === current ? "current" : ""].join(" ");
          return (
            <li key={s.key} className={cls} style={{ "--next": colorVar(s.next) } as CSSProperties}>
              <span className="pin" aria-hidden="true" />
              <h3>
                <span className="sr-only">
                  Step {i + 1}, {s.step?.done ? "done" : i === current ? "in progress" : "pending"}:{" "}
                </span>
                {s.title}
              </h3>
              <span className={`split${sp.approx ? " approx" : ""}`} title={sp.approx ? "From block timestamps (approximate)" : undefined}>
                {sp.text}
                {sp.text && sp.text !== "–" && <small>s</small>}
              </span>
              <span className="where">{s.where}</span>
              <span className="tx">
                {s.step?.tx ? <TxLink explorer={s.explorer!} hash={s.step.tx} label="View transaction" /> : s.step?.done ? "Finding transaction…" : ""}
              </span>
            </li>
          );
        })}
      </ol>

      {notice}
      {active && !closed && (
        <p className="hint">
          <button className="linklike" onClick={onClear}>
            Stop following this swap
          </button>{" "}
          (it keeps running on-chain and stays in the list below).
        </p>
      )}
    </div>
  );
}
