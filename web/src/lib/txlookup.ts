import type { AbiEvent, Address, Hex, PublicClient } from "viem";

/**
 * Finds the transaction that emitted an event for an order, using the timestamp the contracts store.
 * Public RPCs only serve logs for small ranges (Base Sepolia: 200 blocks), so we first locate the block for that
 * second, then search a window around it.
 */
export interface Located {
  client: PublicClient;
  blockTime: number;
  logRange: number;
}

const cache = new Map<string, Hex | null>();

async function blockAt(c: Located, unixSeconds: number): Promise<bigint> {
  const head = await c.client.getBlock();
  let guess = head.number - BigInt(Math.max(0, Math.round((Number(head.timestamp) - unixSeconds) / c.blockTime)));
  // Two refinement steps absorb block-time drift.
  for (let i = 0; i < 2; i++) {
    if (guess < 0n) guess = 0n;
    if (guess > head.number) guess = head.number;
    const b = await c.client.getBlock({ blockNumber: guess });
    const delta = Math.round((unixSeconds - Number(b.timestamp)) / c.blockTime);
    if (Math.abs(delta) <= 2) break;
    guess += BigInt(delta);
  }
  if (guess > head.number) guess = head.number;
  return guess < 0n ? 0n : guess;
}

export async function findTx(
  c: Located,
  address: Address,
  event: AbiEvent,
  orderId: Hex,
  unixSeconds: number,
): Promise<Hex | null> {
  const key = `${address}:${event.name}:${orderId}`;
  if (cache.has(key)) return cache.get(key)!;
  const center = await blockAt(c, unixSeconds);
  const half = BigInt(Math.floor((c.logRange - 2) / 2));
  const head = await c.client.getBlockNumber();
  const fromBlock = center > half ? center - half : 0n;
  const toBlock = center + half > head ? head : center + half;
  const logs = await c.client.getLogs({ address, event, args: { orderId } as never, fromBlock, toBlock });
  const hash = logs.at(-1)?.transactionHash ?? null;
  if (hash) cache.set(key, hash);
  return hash;
}
