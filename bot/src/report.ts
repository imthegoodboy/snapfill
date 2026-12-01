/**
 * Turns bot/results/orders.jsonl into docs/LATENCY.md: per-route statistics and every order's transaction trail.
 *
 *   npm run report
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { formatUnits } from "viem";
import { deployment, ROOT } from "./config.ts";
import { RESULTS } from "./util.ts";

type Row = {
  orderId: string;
  route: string;
  inputAmount: string;
  outputAmount: string;
  tx: { open: string; fill: string; reactive?: string; settle: string };
  latencyMs: { fillToSettle: number; openToSettle: number; observedFillToSettle?: number };
  wallMs: { seen: number; fillConfirmed?: number; reactiveSeen?: number; settleSeen?: number };
};

const rows: Row[] = readFileSync(RESULTS, "utf8")
  .trim()
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l));

const explorer: Record<string, string> = {
  Base: deployment.chains["84532"].explorer,
  Unichain: deployment.chains["1301"].explorer,
  Lasna: deployment.reactive.explorer,
};
const link = (chain: string, tx?: string) => (tx ? `[${tx.slice(0, 10)}…](${explorer[chain]}/tx/${tx})` : "–");
const s = (ms?: number) => (ms === undefined ? "–" : (ms / 1000).toFixed(2));

function stats(values: number[]) {
  const v = [...values].sort((a, b) => a - b);
  const q = (p: number) => v[Math.min(v.length - 1, Math.floor(p * (v.length - 1)))];
  return { n: v.length, min: v[0], median: q(0.5), p90: q(0.9), max: v.at(-1)!, mean: v.reduce((a, b) => a + b, 0) / v.length };
}

const routes = [...new Set(rows.map((r) => r.route))];
let md = `# Snapfill latency\n\n`;
md += `Measured live on Base Sepolia, Unichain Sepolia and Reactive Lasna (Omni) by the solver bot (\`bot/src/solver.ts\`).\n\n`;
md += `**Reactive loop** = from the solver's fill being confirmed on the destination chain to the solver's repayment `;
md += `(\`Settled\`) being visible on the origin chain: destination event → Reactive hub → callback on the origin chain.\n\n`;
md += `Times are taken from one clock (the bot), polling public RPCs every 300 ms, so they include RPC propagation and `;
md += `polling delay: they are what a solver actually experiences, an upper bound on the protocol latency. `;
md += `Block timestamps are not used for cross-chain differences because the chains' clocks disagree by about a second.\n\n`;

md += `| Route | Orders | Median | p90 | Min | Max | Mean |\n|---|---|---|---|---|---|---|\n`;
const observedAll: number[] = [];
for (const route of routes) {
  const v = rows.filter((r) => r.route === route && r.latencyMs.observedFillToSettle !== undefined).map((r) => r.latencyMs.observedFillToSettle!);
  if (!v.length) continue;
  observedAll.push(...v);
  const st = stats(v);
  md += `| ${route} | ${st.n} | **${s(st.median)} s** | ${s(st.p90)} s | ${s(st.min)} s | ${s(st.max)} s | ${s(st.mean)} s |\n`;
}
if (observedAll.length) {
  const st = stats(observedAll);
  md += `| **All** | ${st.n} | **${s(st.median)} s** | ${s(st.p90)} s | ${s(st.min)} s | ${s(st.max)} s | ${s(st.mean)} s |\n`;
}

md += `\n## Per-hop breakdown (median, bot clock)\n\n| Route | Fill → hub reaction seen | Hub reaction → repayment seen |\n|---|---|---|\n`;
for (const route of routes) {
  const rs = rows.filter((r) => r.route === route && r.wallMs.reactiveSeen && r.wallMs.fillConfirmed && r.wallMs.settleSeen);
  if (!rs.length) continue;
  const a = stats(rs.map((r) => r.wallMs.reactiveSeen! - r.wallMs.fillConfirmed!));
  const b = stats(rs.map((r) => r.wallMs.settleSeen! - r.wallMs.reactiveSeen!));
  md += `| ${route} | ${s(a.median)} s | ${s(b.median)} s |\n`;
}

md += `\n## Every order: the full loop on-chain\n\n`;
md += `| # | Route | Amount | Opened | Filled | Reactive (Lasna) | Settled | Loop |\n|---|---|---|---|---|---|---|---|\n`;
rows.forEach((r, i) => {
  const [from, to] = r.route.split("→");
  md += `| ${i + 1} | ${r.route} | ${formatUnits(BigInt(r.inputAmount), 6)} → ${formatUnits(BigInt(r.outputAmount), 6)} tUSD | `;
  md += `${link(from, r.tx.open)} | ${link(to, r.tx.fill)} | ${link("Lasna", r.tx.reactive)} | ${link(from, r.tx.settle)} | `;
  md += `${s(r.latencyMs.observedFillToSettle)} s |\n`;
});

const out = path.join(ROOT, "docs", "LATENCY.md");
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, md);
console.log(md);
console.log(`\nwritten to ${out}`);
