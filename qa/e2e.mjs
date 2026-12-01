// End-to-end test of the Snapfill web app against the live testnets.
// A test wallet is injected through EIP-6963; its key stays in this Node process (the page only sees an EIP-1193
// provider whose requests are answered here).
//
//   node e2e.mjs <scenario> <from> <url> <outdir>
//   scenario: swap | selffill | refund      from: base | unichain
import { readFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { createPublicClient, createWalletClient, http, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, unichainSepolia } from "viem/chains";

const [scenario = "swap", from = "base", url = "http://localhost:5198/snapfill/", out = "."] = process.argv.slice(2);
const env = Object.fromEntries(
  readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);
const account = privateKeyToAccount(env.PRIVATE_KEY);
const chains = {
  84532: { chain: baseSepolia, rpc: env.BASE_SEPOLIA_RPC },
  1301: { chain: unichainSepolia, rpc: env.UNICHAIN_SEPOLIA_RPC },
};
const pub = {}, wal = {};
for (const [id, c] of Object.entries(chains)) {
  pub[id] = createPublicClient({ chain: c.chain, transport: http(c.rpc) });
  wal[id] = createWalletClient({ account, chain: c.chain, transport: http(c.rpc) });
}
let chainId = 1301; // start on the "wrong" network so the app's switch flow is exercised

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s]`, ...a);

const browser = await puppeteer.launch({
  executablePath: process.env.BROWSER ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(e.message));

async function handle(method, params) {
  switch (method) {
    case "eth_requestAccounts":
    case "eth_accounts":
      return [account.address];
    case "eth_chainId":
      return toHex(chainId);
    case "wallet_switchEthereumChain": {
      const next = Number(params[0].chainId);
      if (!chains[next]) throw Object.assign(new Error("Unrecognized chain"), { code: 4902 });
      chainId = next;
      log(`wallet: switched to ${next}`);
      page.evaluate((h) => window.__e2eEmit("chainChanged", h), toHex(next)).catch(() => {});
      return null;
    }
    case "wallet_addEthereumChain":
    case "wallet_revokePermissions":
      return null;
    case "eth_sendTransaction": {
      const tx = params[0];
      const hash = await wal[chainId].sendTransaction({
        to: tx.to,
        data: tx.data,
        value: tx.value ? BigInt(tx.value) : 0n,
        gas: tx.gas ? BigInt(tx.gas) : undefined,
      });
      log(`wallet: sent ${tx.data?.slice(0, 10)} on ${chainId}: ${hash}`);
      return hash;
    }
    default:
      return pub[chainId].request({ method, params });
  }
}

await page.exposeFunction("__e2eRequest", async (method, json) => {
  try {
    return JSON.stringify({ result: await handle(method, JSON.parse(json)) });
  } catch (e) {
    return JSON.stringify({ error: { code: e.code ?? -32603, message: e.shortMessage ?? e.message } });
  }
});
await page.evaluateOnNewDocument(() => {
  const listeners = {};
  const provider = {
    request: async ({ method, params }) => {
      const r = JSON.parse(await window.__e2eRequest(method, JSON.stringify(params ?? [])));
      if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
      return r.result;
    },
    on: (ev, fn) => (listeners[ev] ??= []).push(fn),
    removeListener: (ev, fn) => (listeners[ev] = (listeners[ev] ?? []).filter((f) => f !== fn)),
  };
  window.__e2eEmit = (ev, data) => (listeners[ev] ?? []).forEach((f) => f(data));
  const info = {
    uuid: "e2e-wallet",
    name: "E2E Wallet",
    rdns: "dev.snapfill.e2e",
    icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect width='24' height='24' rx='6' fill='%23777'/%3E%3C/svg%3E",
  };
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
  window.__toasts = [];
  new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) if (n.classList?.contains("toast")) window.__toasts.push(n.textContent);
  }).observe(document, { childList: true, subtree: true });
});

const text = (sel) => page.$eval(sel, (e) => e.textContent.trim()).catch(() => "");
const clickByText = async (sel, needle) => {
  const ok = await page.$$eval(
    sel,
    (els, n) => {
      const el = els.find((e) => e.textContent.includes(n) && !e.disabled);
      el?.click();
      return !!el;
    },
    needle,
  );
  if (!ok) throw new Error(`no enabled "${sel}" containing "${needle}"`);
};
const waitFor = async (fn, label, timeout = 120_000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`timed out waiting for: ${label}`);
};
const shot = (name) => page.screenshot({ path: `${out}/${scenario}-${from}-${name}.png` });

try {
  await page.goto(url, { waitUntil: "networkidle2" });
  await clickByText(".top .wallet button", "Connect wallet");
  await clickByText(".menu button", "E2E Wallet");
  await waitFor(async () => (await text(".top .wallet button")).includes(account.address.slice(0, 6)), "connected");
  log("connected", account.address);

  if (scenario === "boardrefund") {
    // Refund an expired order from the board's details panel (not the route map).
    await page.evaluate(() => document.getElementById("orders").scrollIntoView());
    await clickByText(".segmented button", "Mine");
    await waitFor(async () => (await page.$$eval(".orders .status.expired", (e) => e.length)) > 0, "an expired order on the board", 30_000);
    // The oldest expired order is the one whose refund grace has surely passed.
    const row = await page.$$eval(".orders tbody tr", (rows) => rows.findLastIndex((r) => r.querySelector(".status.expired")));
    await page.$$eval(".orders tbody tr", (rows, i) => rows[i].querySelector("button").click(), row);
    await waitFor(async () => (await page.$$eval(".orders .detail button", (b) => b.map((x) => x.textContent))).some((t) => t.includes("Request refund")), "refund button in details", 30_000);
    await page.screenshot({ path: `${out}/boardrefund-1-details.png` });
    const before = await page.$$eval(".orders .status.refunded", (e) => e.length);
    await clickByText(".orders .detail button", "Request refund");
    log(`clicked Request refund on the board (${before} rows already refunded)`);
    await waitFor(async () => (await page.$$eval(".orders .status.refunded", (e) => e.length)) > before, "one more row shows Refunded", 180_000);
    await page.screenshot({ path: `${out}/boardrefund-2-refunded.png` });
    log("board row refunded; toasts:", JSON.stringify(await page.evaluate(() => window.__toasts)));
    log(errors.length ? `console errors: ${errors.join(" | ")}` : "no console errors");
    log("PASS");
    await browser.close();
    process.exit(0);
  }
  if (from === "unichain") await clickByText(".chain-toggle button", "Unichain");
  if (scenario === "refund") await clickByText(".segmented button", "2 min");
  await page.$eval(".amount input", (i) => i.focus());
  await page.keyboard.down("Control");
  await page.keyboard.press("a");
  await page.keyboard.up("Control");
  await page.keyboard.type("12.5");

  // Walk the ticket's single button through faucet / approve / swap.
  for (let i = 0; i < 6; i++) {
    await waitFor(async () => !/Reading|Confirm|Waiting|Updating/.test(await text(".btn.primary")), "ticket idle", 90_000);
    const label = await text(".btn.primary");
    log("ticket:", label);
    if (label.startsWith("Swap ")) break;
    if (/^(Approve|Get 10,000)/.test(label)) {
      await clickByText(".btn.primary", label.slice(0, 6));
      await waitFor(async () => (await text(".btn.primary")) !== label, `after "${label}"`, 90_000);
      continue;
    }
    throw new Error(`unexpected ticket state: ${label}`);
  }
  await shot("1-ready");
  const swapLabel = await text(".btn.primary");
  await clickByText(".btn.primary", "Swap ");
  log(`clicked "${swapLabel}"`);
  await waitFor(async () => (await text(".route h2")) === "Following your swap", "route map following", 90_000);
  log("route map: following");

  let lastDone = -1;
  const watchSteps = async (until) =>
    waitFor(
      async () => {
        const done = await page.$$eval(".station.done", (e) => e.length);
        if (done !== lastDone) {
          lastDone = done;
          log(`stations done: ${done}/4`);
          await shot(`2-step${done}`);
        }
        return until();
      },
      "final state",
      scenario === "refund" ? 360_000 : 150_000,
    );

  if (scenario === "selffill") {
    await waitFor(async () => (await page.$$eval(".notice button", (b) => b.map((x) => x.textContent))).some((t) => t.includes("Deliver it myself")), "self-fill offer", 60_000);
    await shot("2-offer");
    await clickByText(".notice button", "Deliver it myself");
    log("clicked Deliver it myself");
  }
  if (scenario === "refund") {
    await watchSteps(async () => (await page.$$eval(".notice button", (b) => b.map((x) => x.textContent))).some((t) => t.includes("Request refund")));
    await shot("2-refund-offer");
    await clickByText(".notice button", "Request refund");
    log("clicked Request refund");
  }

  await watchSteps(async () => /Swap complete|Swap refunded/.test(await text(".route h2")));
  const splits = await page.$$eval(".station", (els) =>
    els.map((e) => `${e.querySelector("h3")?.textContent.replace(/Step \d, \w+( \w+)?: /, "")} | ${e.querySelector(".split")?.textContent} | ${e.querySelector(".tx")?.textContent}`),
  );
  log("FINAL:", await text(".route h2"), "| elapsed", await text(".elapsed"));
  for (const s of splits) log("   ", s);
  log("notice:", await text(".notice p"));
  await waitFor(async () => !(await page.$$eval(".station .tx", (e) => e.map((x) => x.textContent))).some((t) => t.includes("Finding")), "all tx links", 60_000).catch(() =>
    log("some tx links still resolving"),
  );
  await shot("3-final");

  // The board must list this order; open its details.
  await page.evaluate(() => document.getElementById("orders").scrollIntoView());
  await clickByText(".segmented button", "Mine");
  await waitFor(async () => (await page.$$(".orders tbody tr")).length > 0, "board rows", 30_000);
  await clickByText(".orders button", "Details");
  await waitFor(async () => !(await text(".trail")).includes("Looking up"), "trail lookups", 60_000).catch(() => log("trail still looking up"));
  log("trail:", (await text(".trail")).replace(/\s+/g, " "));
  await page.screenshot({ path: `${out}/${scenario}-${from}-4-board.png`, fullPage: false });
  log(errors.length ? `console errors: ${errors.join(" | ")}` : "no console errors");
  log("PASS");
} catch (e) {
  log("FAIL:", e.message);
  log("toasts:", JSON.stringify(await page.evaluate(() => window.__toasts).catch(() => [])));
  log("ticket:", await text(".btn.primary"), "| route:", await text(".route h2"), "| notice:", await text(".notice p"));
  if (errors.length) log("console errors:", errors.join(" | "));
  await shot("fail");
  process.exitCode = 1;
} finally {
  await browser.close();
}
