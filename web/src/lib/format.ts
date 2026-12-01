import { formatUnits, parseUnits } from "viem";
import { SOLVER_FEE_BPS, TOKEN_DECIMALS } from "./chains";

/** "19.98" — trims trailing zeros, keeps at most `max` decimals, groups thousands. */
export function formatAmount(value: bigint, max = 2): string {
  const [int, frac = ""] = formatUnits(value, TOKEN_DECIMALS).split(".");
  const grouped = Number(int).toLocaleString("en-US");
  const f = frac.slice(0, max).replace(/0+$/, "");
  return f ? `${grouped}.${f}` : grouped;
}

/** Parses user input like "20", "20.5", ".5". Returns undefined for anything that is not a positive amount. */
export function parseAmount(input: string): bigint | undefined {
  const s = input.trim().replace(/,/g, "");
  if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return undefined;
  const [, frac = ""] = s.split(".");
  if (frac.length > TOKEN_DECIMALS) return undefined;
  try {
    const v = parseUnits(s.startsWith(".") ? `0${s}` : s, TOKEN_DECIMALS);
    return v > 0n ? v : undefined;
  } catch {
    return undefined;
  }
}

/** What the user receives after the solver's fee. */
export function quote(input: bigint, feeBps: bigint = SOLVER_FEE_BPS): { output: bigint; fee: bigint } {
  const output = (input * (10_000n - feeBps)) / 10_000n;
  return { output, fee: input - output };
}

export const shortHash = (h: string) => `${h.slice(0, 6)}…${h.slice(-4)}`;
export const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** 1310 -> "1.31 s"; 64000 -> "1 min 04 s" */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "–";
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${m} min ${String(s).padStart(2, "0")} s`;
}

/** Split time for the route map: "+1.31" (seconds, two decimals). */
export function formatSplit(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "–";
  if (ms >= 600_000) return `+${Math.round(ms / 60_000)}m`;
  return `+${(ms / 1000).toFixed(2)}`;
}

/** "just now", "42 s ago", "5 min ago", "3 h ago", "2 d ago" */
export function timeAgo(unixSeconds: number, nowMs = Date.now()): string {
  const d = Math.max(0, Math.round(nowMs / 1000 - unixSeconds));
  if (d < 5) return "just now";
  if (d < 60) return `${d} s ago`;
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86_400) return `${Math.floor(d / 3600)} h ago`;
  return `${Math.floor(d / 86_400)} d ago`;
}

/** "4:59" countdown, or "0:00" when passed. */
export function countdown(untilUnixSeconds: number, nowMs = Date.now()): string {
  const d = Math.max(0, Math.ceil(untilUnixSeconds - nowMs / 1000));
  return `${Math.floor(d / 60)}:${String(d % 60).padStart(2, "0")}`;
}
