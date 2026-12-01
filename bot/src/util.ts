import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { formatUnits, type Hex, type PublicClient } from "viem";
import { ROOT, TOKEN_DECIMALS } from "./config.ts";

export const RESULTS = path.join(ROOT, "bot", "results", "orders.jsonl");

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function ts(d = new Date()): string {
  return d.toISOString().slice(11, 23);
}

export function log(icon: string, msg: string) {
  console.log(`[${ts()}] ${icon} ${msg}`);
}

export const short = (h: string) => `${h.slice(0, 10)}…`;
export const usd = (v: bigint) => `${formatUnits(v, TOKEN_DECIMALS)} tUSD`;
export const secs = (ms: number) => `${(ms / 1000).toFixed(2)}s`;

export function appendResult(row: object) {
  mkdirSync(path.dirname(RESULTS), { recursive: true });
  appendFileSync(RESULTS, JSON.stringify(row, (_, v) => (typeof v === "bigint" ? v.toString() : v)) + "\n");
}

/**
 * Block time in milliseconds. Base Sepolia (200 ms blocks) exposes `timestampMs` over RPC; other chains only
 * have second-resolution `timestamp`.
 */
export async function blockTimeMs(client: PublicClient, blockNumber: bigint): Promise<{ ms: number; precise: boolean }> {
  const b = (await client.request({
    method: "eth_getBlockByNumber",
    params: [`0x${blockNumber.toString(16)}` as Hex, false],
  })) as { timestamp: Hex; timestampMs?: Hex | number } | null;
  if (!b) throw new Error(`block ${blockNumber} not found`);
  if (b.timestampMs !== undefined) return { ms: Number(b.timestampMs), precise: true };
  return { ms: Number(BigInt(b.timestamp)) * 1000, precise: false };
}
