/**
 * Snapfill solver + live latency tracker.
 *
 * Watches both spokes for new orders, fills each one on its destination chain right away, then follows the
 * Reactive loop: the hub's SettlementRequested on Lasna, and the Settled callback back on the origin chain.
 * Every finished order is written to bot/results/orders.jsonl with tx hashes and block timestamps.
 *
 *   npm run solver
 */
import { decodeEventLog, isAddressEqual, maxUint256, type Hex, type Log } from "viem";
import { erc20Abi, hubAbi, spokeAbi } from "./abi.ts";
import { account, BASE, HUB, reactive, SPOKES, UNICHAIN, walletFor, type SpokeChain } from "./config.ts";
import { appendResult, blockTimeMs, log, secs, short, sleep, usd } from "./util.ts";

const solver = account("SOLVER_PRIVATE_KEY");
const POLL_MS = Number(process.env.POLL_MS ?? 300);

type Order = {
  user: Hex;
  inputToken: Hex;
  inputAmount: bigint;
  outputToken: Hex;
  outputAmount: bigint;
  recipient: Hex;
  originChainId: bigint;
  originSpoke: Hex;
  destinationChainId: bigint;
  destinationSpoke: Hex;
  fillDeadline: bigint;
  nonce: bigint;
};

interface Track {
  orderId: Hex;
  origin: SpokeChain;
  dest: SpokeChain;
  order: Order;
  openTx: Hex;
  openBlock: bigint;
  seenAt: number;
  fillTx?: Hex;
  fillBlock?: bigint;
  fillConfirmedAt?: number;
  reactiveTx?: Hex;
  reactiveBlock?: bigint;
  reactiveSeenAt?: number;
  settleTx?: Hex;
  settleBlock?: bigint;
  settleSeenAt?: number;
}

const tracks = new Map<Hex, Track>();
const queues = new Map<number, Promise<unknown>>();

/** Fills on the same chain go one after another so nonces never collide. */
function enqueue(chainId: number, job: () => Promise<void>) {
  const next = (queues.get(chainId) ?? Promise.resolve()).then(job).catch((e) => log("❌", errMsg(e)));
  queues.set(chainId, next);
}

const errMsg = (e: unknown) => (e as { shortMessage?: string; message?: string }).shortMessage ?? String((e as Error).message ?? e);

async function ensureApprovals() {
  for (const c of [BASE, UNICHAIN]) {
    const allowance = await c.client.readContract({
      address: c.token,
      abi: erc20Abi,
      functionName: "allowance",
      args: [solver.address, c.spoke],
    });
    if (allowance < maxUint256 / 2n) {
      const hash = await walletFor(solver, c).writeContract({
        address: c.token,
        abi: erc20Abi,
        functionName: "approve",
        args: [c.spoke, maxUint256],
      });
      await c.client.waitForTransactionReceipt({ hash });
      log("🔓", `approved ${c.short} spoke to spend solver tUSD`);
    }
    const bal = await c.client.readContract({ address: c.token, abi: erc20Abi, functionName: "balanceOf", args: [solver.address] });
    log("💰", `solver inventory on ${c.short}: ${usd(bal)}`);
  }
}

// ---------------------------------------------------------------- filling

function reasonToSkip(t: Track): string | undefined {
  const { order, origin, dest } = t;
  if (!isAddressEqual(order.destinationSpoke, dest.spoke)) return "unknown destination spoke";
  if (!isAddressEqual(order.inputToken, origin.token)) return "unsupported input token";
  if (!isAddressEqual(order.outputToken, dest.token)) return "unsupported output token";
  if (order.inputAmount < order.outputAmount) return "unprofitable (output > input)";
  if (Number(order.fillDeadline) < Date.now() / 1000 + 3) return "deadline too close";
  return undefined;
}

async function fill(t: Track) {
  const skip = reasonToSkip(t);
  if (skip) return log("⏭️ ", `skip ${short(t.orderId)}: ${skip}`);

  const hash = await walletFor(solver, t.dest).writeContract({
    address: t.dest.spoke,
    abi: spokeAbi,
    functionName: "fill",
    args: [t.order, solver.address],
    gas: 250_000n,
  });
  const receipt = await t.dest.client.waitForTransactionReceipt({ hash, pollingInterval: 100 });
  if (receipt.status !== "success") return log("❌", `fill reverted ${hash}`);
  t.fillTx = hash;
  t.fillBlock = receipt.blockNumber;
  t.fillConfirmedAt = Date.now();
  log("⚡", `FILLED   on ${t.dest.short.padEnd(8)} ${secs(t.fillConfirmedAt - t.seenAt)} after we saw the order   tx ${hash}`);
}

// ---------------------------------------------------------------- watchers

async function watch(name: string, client: typeof reactive, address: Hex, onLog: (l: Log) => void) {
  let last = await client.getBlockNumber();
  for (;;) {
    try {
      const head = await client.getBlockNumber();
      if (head > last) {
        const logs = await client.getLogs({ address, fromBlock: last + 1n, toBlock: head });
        last = head;
        for (const l of logs) onLog(l);
      }
    } catch (e) {
      log("⚠️ ", `${name} poll error: ${errMsg(e)}`);
      await sleep(1000);
    }
    await sleep(POLL_MS);
  }
}

function onSpokeLog(c: SpokeChain, l: Log) {
  let ev;
  try {
    ev = decodeEventLog({ abi: spokeAbi, data: l.data, topics: l.topics });
  } catch {
    return;
  }
  if (ev.eventName === "Opened") {
    const order = ev.args.order as Order;
    const dest = SPOKES[Number(order.destinationChainId)];
    if (!dest || Number(order.originChainId) !== c.id) return;
    const t: Track = {
      orderId: ev.args.orderId,
      origin: c,
      dest,
      order,
      openTx: l.transactionHash!,
      openBlock: l.blockNumber!,
      seenAt: Date.now(),
    };
    tracks.set(t.orderId, t);
    console.log("");
    log("📝", `OPENED   on ${c.short.padEnd(8)} ${short(t.orderId)}  ${usd(order.inputAmount)} → ${usd(order.outputAmount)} on ${dest.short}   tx ${t.openTx}`);
    enqueue(dest.id, () => fill(t));
  } else if (ev.eventName === "Settled") {
    const t = tracks.get(ev.args.orderId);
    if (!t) return;
    t.settleTx = l.transactionHash!;
    t.settleBlock = l.blockNumber!;
    t.settleSeenAt = Date.now();
    void finish(t);
  } else if (ev.eventName === "Refunded") {
    log("↩️ ", `REFUNDED on ${c.short} ${short(ev.args.orderId)} ${usd(ev.args.amount)}`);
  }
}

function onHubLog(l: Log) {
  let ev;
  try {
    ev = decodeEventLog({ abi: hubAbi, data: l.data, topics: l.topics });
  } catch {
    return;
  }
  if (ev.eventName === "SettlementRequested") {
    const t = tracks.get(ev.args.orderId);
    if (!t) return;
    t.reactiveTx = l.transactionHash!;
    t.reactiveBlock = l.blockNumber!;
    t.reactiveSeenAt = Date.now();
    const since = t.fillConfirmedAt ? `${secs(t.reactiveSeenAt - t.fillConfirmedAt)} after the fill` : "";
    log("🔁", `REACTIVE hub on Lasna requested settlement ${since}   tx ${t.reactiveTx}`);
  } else if (ev.eventName === "FillBuffered") {
    log("📥", `REACTIVE hub buffered a fill that arrived before its order ${short(ev.args.orderId)}`);
  } else if (ev.eventName === "RefundRequested") {
    log("↩️ ", `REACTIVE hub requested a refund for ${short(ev.args.orderId)}`);
  }
}

// ---------------------------------------------------------------- results

/** The callback can land before our Lasna poll sees the hub's log; look the reactive tx up by order id. */
async function findReactiveTx(t: Track) {
  if (t.reactiveTx) return;
  const head = await reactive.getBlockNumber();
  const logs = await reactive.getLogs({
    address: HUB,
    event: hubAbi.find((x) => x.type === "event" && x.name === "SettlementRequested")!,
    args: { orderId: t.orderId },
    fromBlock: head - 600n,
    toBlock: head,
  });
  const l = logs.at(-1);
  if (!l) return;
  t.reactiveTx = l.transactionHash!;
  t.reactiveBlock = l.blockNumber!;
  log("🔁", `REACTIVE hub on Lasna requested settlement   tx ${t.reactiveTx}`);
}

async function finish(t: Track) {
  tracks.delete(t.orderId);
  if (!t.fillBlock || !t.settleBlock) return;
  await findReactiveTx(t).catch((e) => log("⚠️ ", `reactive tx lookup failed: ${errMsg(e)}`));
  const [open, filled, settled] = await Promise.all([
    blockTimeMs(t.origin.client, t.openBlock),
    blockTimeMs(t.dest.client, t.fillBlock),
    blockTimeMs(t.origin.client, t.settleBlock),
  ]);
  const hub = t.reactiveBlock ? await blockTimeMs(reactive, t.reactiveBlock) : undefined;
  const loopMs = settled.ms - filled.ms;
  const wallLoop = t.fillConfirmedAt ? t.settleSeenAt! - t.fillConfirmedAt : undefined;

  log(
    "✅",
    `SETTLED  on ${t.origin.short.padEnd(8)} solver repaid ${usd(t.order.inputAmount)}   tx ${t.settleTx}`,
  );
  log(
    "⏱️ ",
    `Reactive loop (fill → repayment): ${secs(loopMs)} on-chain` +
      (wallLoop !== undefined ? `, ${secs(wallLoop)} observed` : "") +
      `   | open → repaid: ${secs(settled.ms - open.ms)}`,
  );

  appendResult({
    orderId: t.orderId,
    route: `${t.origin.short}→${t.dest.short}`,
    inputAmount: t.order.inputAmount,
    outputAmount: t.order.outputAmount,
    tx: { open: t.openTx, fill: t.fillTx, reactive: t.reactiveTx, settle: t.settleTx },
    block: { open: t.openBlock, fill: t.fillBlock, reactive: t.reactiveBlock, settle: t.settleBlock },
    chainTimeMs: { open: open.ms, fill: filled.ms, reactive: hub?.ms, settle: settled.ms },
    preciseMs: { open: open.precise, fill: filled.precise, settle: settled.precise },
    wallMs: { seen: t.seenAt, fillConfirmed: t.fillConfirmedAt, reactiveSeen: t.reactiveSeenAt, settleSeen: t.settleSeenAt },
    latencyMs: { fillToSettle: loopMs, openToFill: filled.ms - open.ms, openToSettle: settled.ms - open.ms, observedFillToSettle: wallLoop },
  });
}

// ---------------------------------------------------------------- main

log("🤖", `Snapfill solver ${solver.address}`);
log("🔗", `hub ${HUB} on Lasna · spokes ${BASE.spoke} on Base Sepolia + Unichain Sepolia`);
await ensureApprovals();
log("👀", `watching for orders (poll ${POLL_MS} ms)…`);
void watch("Base", BASE.client, BASE.spoke, (l) => onSpokeLog(BASE, l));
void watch("Unichain", UNICHAIN.client, UNICHAIN.spoke, (l) => onSpokeLog(UNICHAIN, l));
void watch("Lasna", reactive, HUB, onHubLog);
