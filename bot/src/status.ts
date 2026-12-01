/** Balances, hub stats and funding at a glance:  npm run status */
import { formatEther, type Address } from "viem";
import { erc20Abi, hubAbi, systemAbi } from "./abi.ts";
import { account, BASE, HUB, reactive, UNICHAIN } from "./config.ts";
import { usd } from "./util.ts";

const SYSTEM: Address = "0x8888888888888888888888888888888888888888";
const user = account("PRIVATE_KEY").address;
const solver = account("SOLVER_PRIVATE_KEY").address;

for (const c of [BASE, UNICHAIN]) {
  const [u, s, escrow, uEth, sEth] = await Promise.all([
    c.client.readContract({ address: c.token, abi: erc20Abi, functionName: "balanceOf", args: [user] }),
    c.client.readContract({ address: c.token, abi: erc20Abi, functionName: "balanceOf", args: [solver] }),
    c.client.readContract({ address: c.token, abi: erc20Abi, functionName: "balanceOf", args: [c.spoke] }),
    c.client.getBalance({ address: user }),
    c.client.getBalance({ address: solver }),
  ]);
  console.log(`${c.name}`);
  console.log(`  user   ${user}  ${usd(u)}  ${formatEther(uEth)} ETH`);
  console.log(`  solver ${solver}  ${usd(s)}  ${formatEther(sEth)} ETH`);
  console.log(`  spoke  ${c.spoke}  ${usd(escrow)} in escrow`);
}

const [settled, refunded, reserves, debt] = await Promise.all([
  reactive.readContract({ address: HUB, abi: hubAbi, functionName: "settledCount" }),
  reactive.readContract({ address: HUB, abi: hubAbi, functionName: "refundedCount" }),
  reactive.readContract({ address: SYSTEM, abi: systemAbi, functionName: "reserves", args: [HUB] }),
  reactive.readContract({ address: SYSTEM, abi: systemAbi, functionName: "debt", args: [HUB] }),
]);
console.log(`Reactive Lasna hub ${HUB}`);
console.log(`  settled ${settled} · refunded ${refunded} · reserves ${formatEther(reserves)} lREACT · debt ${formatEther(debt)}`);
