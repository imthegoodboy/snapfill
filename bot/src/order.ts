/**
 * Open cross-chain swap orders as the demo user.
 *
 *   npm run order                                   # 10 tUSD Base → Unichain
 *   npm run order -- --from unichain --amount 25    # 25 tUSD Unichain → Base
 *   npm run order -- --count 5 --gap 20             # 5 orders, 20 s apart
 *
 * Options: --from base|unichain  --amount <tUSD>  --fee-bps <solver fee, default 10 = 0.1%>
 *          --count <n>  --gap <seconds between orders>  --ttl <seconds until the fill deadline, default 300>
 */
import { decodeEventLog, maxUint256, parseUnits } from "viem";
import { erc20Abi, spokeAbi } from "./abi.ts";
import { account, BASE, byKey, TOKEN_DECIMALS, UNICHAIN, walletFor } from "./config.ts";
import { log, sleep, usd } from "./util.ts";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const from = byKey(arg("from", "base"));
const to = from.id === BASE.id ? UNICHAIN : BASE;
const amount = parseUnits(arg("amount", "10"), TOKEN_DECIMALS);
const feeBps = BigInt(arg("fee-bps", "10"));
const outAmount = (amount * (10_000n - feeBps)) / 10_000n;
const count = Number(arg("count", "1"));
const gap = Number(arg("gap", "20"));
const ttl = Number(arg("ttl", "300"));

const user = account("PRIVATE_KEY");
const wallet = walletFor(user, from);

const balance = await from.client.readContract({ address: from.token, abi: erc20Abi, functionName: "balanceOf", args: [user.address] });
if (balance < amount * BigInt(count)) {
  log("🚰", `topping up tUSD on ${from.short} from the test-token faucet`);
  const hash = await wallet.writeContract({ address: from.token, abi: erc20Abi, functionName: "faucet" });
  await from.client.waitForTransactionReceipt({ hash });
}
const allowance = await from.client.readContract({
  address: from.token,
  abi: erc20Abi,
  functionName: "allowance",
  args: [user.address, from.spoke],
});
if (allowance < amount * BigInt(count)) {
  const hash = await wallet.writeContract({ address: from.token, abi: erc20Abi, functionName: "approve", args: [from.spoke, maxUint256] });
  await from.client.waitForTransactionReceipt({ hash });
  // Public RPCs are load-balanced: wait until the node we read from sees the approval before opening orders.
  for (let i = 0; i < 20; i++) {
    const seen = await from.client.readContract({ address: from.token, abi: erc20Abi, functionName: "allowance", args: [user.address, from.spoke] });
    if (seen >= amount * BigInt(count)) break;
    await sleep(1000);
  }
  log("🔓", `approved the ${from.short} spoke`);
}

for (let i = 0; i < count; i++) {
  const fillDeadline = BigInt(Math.floor(Date.now() / 1000) + ttl);
  const hash = await wallet.writeContract({
    address: from.spoke,
    abi: spokeAbi,
    functionName: "open",
    args: [
      {
        inputToken: from.token,
        inputAmount: amount,
        outputToken: to.token,
        outputAmount: outAmount,
        recipient: user.address,
        destinationChainId: BigInt(to.id),
        destinationSpoke: to.spoke,
        fillDeadline,
      },
    ],
  });
  const receipt = await from.client.waitForTransactionReceipt({ hash, pollingInterval: 100 });
  const opened = receipt.logs
    .map((l) => {
      try {
        return decodeEventLog({ abi: spokeAbi, data: l.data, topics: l.topics });
      } catch {
        return undefined;
      }
    })
    .find((e) => e?.eventName === "Opened");
  const orderId = opened && opened.eventName === "Opened" ? opened.args.orderId : "?";
  log(
    "📝",
    `order ${i + 1}/${count}: ${usd(amount)} on ${from.short} → ${usd(outAmount)} on ${to.short}  id ${orderId}\n` +
      `            ${from.explorer}/tx/${hash}`,
  );
  if (i < count - 1) await sleep(gap * 1000);
}
