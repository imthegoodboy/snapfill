// Records the Snapfill demo: drives the live site through a real swap and writes frame segments + a timeline.
//   node record.mjs   (run from qa/video; the solver bot must be running)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { createPublicClient, createWalletClient, http, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, unichainSepolia } from "viem/chains";

const SITE = "https://imthegoodboy.github.io/snapfill/";
const FALLBACK_TX = "https://lasna.reactscan.net/tx/0xe8805e7ca9ded843060d61db1e90dbdf900b8f60e32acb013edb9b49fae259d9";
const W = 1920, H = 1080;
const durs = JSON.parse(readFileSync("audio/durations.json", "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s]`, ...a);

// ------------------------------------------------------------------ test wallet (key stays in Node)
const env = Object.fromEntries(
  readFileSync(new URL("../../.env", import.meta.url), "utf8").split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);
const account = privateKeyToAccount(env.PRIVATE_KEY);
const chains = { 84532: { chain: baseSepolia, rpc: env.BASE_SEPOLIA_RPC }, 1301: { chain: unichainSepolia, rpc: env.UNICHAIN_SEPOLIA_RPC } };
const pub = {}, wal = {};
for (const [id, c] of Object.entries(chains)) {
  pub[id] = createPublicClient({ chain: c.chain, transport: http(c.rpc) });
  wal[id] = createWalletClient({ account, chain: c.chain, transport: http(c.rpc) });
}
let chainId = 84532;

// ------------------------------------------------------------------ page decorations (cursor, cards, zoom)
const CURSOR = () => {
  const install = () => {
    if (document.getElementById("__cursor")) return;
    const c = document.createElement("div");
    c.id = "__cursor";
    c.innerHTML = '<svg width="30" height="30" viewBox="0 0 24 24"><path d="M5 2.5 19.5 12l-6.6 1.5-3.4 6.8z" fill="#0C1230" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    Object.assign(c.style, { position: "fixed", left: "0", top: "0", zIndex: "2147483647", pointerEvents: "none", transform: "translate(-200px,-200px)", filter: "drop-shadow(0 2px 4px rgba(0,0,0,.35))" });
    document.documentElement.appendChild(c);
    addEventListener("mousemove", (e) => (c.style.transform = `translate(${e.clientX - 4}px, ${e.clientY - 3}px)`), true);
    addEventListener("mousedown", (e) => {
      const r = document.createElement("div");
      Object.assign(r.style, { position: "fixed", left: `${e.clientX - 20}px`, top: `${e.clientY - 20}px`, width: "40px", height: "40px", borderRadius: "50%", border: "3px solid #0052FF", zIndex: "2147483646", pointerEvents: "none", transition: "transform .5s ease-out, opacity .5s ease-out" });
      document.documentElement.appendChild(r);
      requestAnimationFrame(() => requestAnimationFrame(() => { r.style.transform = "scale(1.9)"; r.style.opacity = "0"; }));
      setTimeout(() => r.remove(), 700);
    }, true);
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", install);
  else install();
};

const MARK = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0C1230"/><path d="M8 22 L16 10 L24 22" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="8" cy="22" r="3.4" fill="#0052FF"/><circle cx="24" cy="22" r="3.4" fill="#F50DB4"/><circle cx="16" cy="10" r="3" fill="#fff"/></svg>`;

async function showCard(page, kind) {
  await page.evaluate((kind, mark) => {
    document.getElementById("__card")?.remove();
    const card = document.createElement("div");
    card.id = "__card";
    Object.assign(card.style, { position: "fixed", inset: "0", zIndex: "2147483600", background: "#ECEEF3", display: "grid", placeItems: "center", opacity: kind === "intro" ? "1" : "0", transition: "opacity .8s ease" });
    const route = `
      <div style="display:flex;align-items:center;margin-top:56px;width:760px">
        <span style="width:34px;height:34px;border-radius:50%;background:#0052FF;flex:none"></span>
        <span class="__seg" style="height:8px;flex:1;background:#0052FF;transform:scaleX(0);transform-origin:left;transition:transform .9s cubic-bezier(.3,.7,.2,1) .3s"></span>
        <span style="width:34px;height:34px;border-radius:50%;background:#fff;box-shadow:inset 0 0 0 9px #0C1230;flex:none"></span>
        <span class="__seg" style="height:8px;flex:1;background:#F50DB4;transform:scaleX(0);transform-origin:left;transition:transform .9s cubic-bezier(.3,.7,.2,1) 1.1s"></span>
        <span style="width:34px;height:34px;border-radius:50%;background:#F50DB4;flex:none"></span>
      </div>
      <div style="display:flex;justify-content:space-between;width:760px;margin-top:16px;font:600 26px/1 Overpass,sans-serif;color:#545B78">
        <span>Base</span><span>Reactive</span><span>Unichain</span>
      </div>`;
    card.innerHTML = kind === "intro"
      ? `<div><div style="display:flex;align-items:center;gap:36px">${mark}<div style="font:800 168px/1 Overpass,sans-serif;letter-spacing:-0.045em;color:#0C1230">Snapfill</div></div>
         <div style="font:400 46px/1.3 Overpass,sans-serif;color:#545B78;margin-top:30px">Cross-chain swaps, repaid in seconds.</div>${route}</div>`
      : `<div><div style="display:flex;align-items:center;gap:32px">${mark}<div style="font:800 140px/1 Overpass,sans-serif;letter-spacing:-0.045em;color:#0C1230">Snapfill</div></div>
         <div style="font:600 40px/1.6 Overpass,sans-serif;color:#0C1230;margin-top:44px">imthegoodboy.github.io/snapfill</div>
         <div style="font:400 36px/1.6 Overpass,sans-serif;color:#545B78">github.com/imthegoodboy/snapfill</div>
         <div style="font:400 30px/1.6 Overpass,sans-serif;color:#545B78;margin-top:36px">Built on Reactive Omni, live on Base Sepolia and Unichain Sepolia</div></div>`;
    document.documentElement.appendChild(card);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      card.style.opacity = "1";
      card.querySelectorAll(".__seg").forEach((s) => (s.style.transform = "scaleX(1)"));
    }));
  }, kind, MARK(kind === "intro" ? 150 : 120));
}

const hideCard = (page) => page.evaluate(() => {
  const c = document.getElementById("__card");
  if (!c) return;
  c.style.opacity = "0";
  setTimeout(() => c.remove(), 900);
});

let mouse = { x: W * 0.8, y: H * 0.85 };
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
async function moveTo(page, x, y, ms = 700) {
  const from = { ...mouse }, steps = Math.max(8, Math.round(ms / 16));
  for (let i = 1; i <= steps; i++) {
    const k = ease(i / steps);
    await page.mouse.move(from.x + (x - from.x) * k, from.y + (y - from.y) * k);
    await sleep(ms / steps);
  }
  mouse = { x, y };
}
async function box(page, selector, textIncludes) {
  const handle = await page.evaluateHandle((sel, txt) => {
    const els = [...document.querySelectorAll(sel)];
    return (txt ? els.find((e) => e.textContent.includes(txt)) : els[0]) ?? null;
  }, selector, textIncludes ?? null);
  const el = handle.asElement();
  if (!el) throw new Error(`not found: ${selector} ${textIncludes ?? ""}`);
  return el.boundingBox();
}
async function moveToEl(page, selector, text, ms, dx = 0.5, dy = 0.5) {
  const b = await box(page, selector, text);
  await moveTo(page, b.x + b.width * dx, b.y + b.height * dy, ms);
}
async function clickEl(page, selector, text, ms = 700) {
  await moveToEl(page, selector, text, ms);
  await sleep(180);
  await page.mouse.down();
  await sleep(90);
  await page.mouse.up();
}
/** Moves to the smallest element whose own text contains `text` (leaf-most match). */
async function moveToText(page, text, ms = 800) {
  const b = await page.evaluate((t) => {
    let best = null;
    for (const e of document.querySelectorAll("body *")) {
      if (!e.textContent.includes(t)) continue;
      if ([...e.children].some((c) => c.textContent.includes(t))) continue; // a child holds it: go deeper
      const r = e.getBoundingClientRect();
      if (r.width && r.height && r.top >= 0 && r.bottom <= innerHeight) { best = { x: r.left, y: r.top, w: r.width, h: r.height }; break; }
    }
    return best;
  }, text);
  if (!b) throw new Error(`text not visible: ${text}`);
  await moveTo(page, b.x + Math.min(b.w / 2, 160), b.y + b.h / 2, ms);
}
async function scrollTo(page, y, ms = 1500) {
  await page.evaluate(async (y, ms) => {
    document.documentElement.style.scrollBehavior = "auto";
    const from = scrollY, to = Math.max(0, Math.min(y, document.documentElement.scrollHeight - innerHeight));
    const e = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const start = performance.now();
    await new Promise((done) => {
      const step = (now) => {
        const k = Math.min(1, (now - start) / ms);
        scrollTo(0, from + (to - from) * e(k));
        k < 1 ? requestAnimationFrame(step) : done();
      };
      requestAnimationFrame(step);
    });
  }, y, ms);
}
const yOf = (page, selector, offset = 0) => page.evaluate((s, o) => document.querySelector(s).getBoundingClientRect().top + scrollY + o, selector, offset);

async function zoomInto(page, selector, maxScale = 1.45, ms = 1000) {
  await page.evaluate((sel, maxScale, ms) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    const s = Math.min(maxScale, (innerWidth * 0.86) / r.width, (innerHeight * 0.86) / r.height);
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const b = document.body;
    b.style.transformOrigin = `${cx + scrollX}px ${cy + scrollY}px`;
    b.style.transition = `transform ${ms}ms cubic-bezier(.2,.7,.2,1)`;
    b.style.transform = `translate(${innerWidth / 2 - cx}px, ${innerHeight / 2 - cy}px) scale(${s})`;
    document.querySelector(".top").style.opacity = "0";
    document.querySelector(".toasts").style.display = "none";
    // Dim everything but the zoom target so the eye goes straight to it.
    const t = document.querySelector(".ticket");
    t.style.transition = `opacity ${ms}ms ease`;
    t.style.opacity = "0.12";
  }, selector, maxScale, ms);
  await sleep(ms + 50);
}
async function zoomOut(page, ms = 900) {
  await page.evaluate((ms) => {
    document.body.style.transition = `transform ${ms}ms cubic-bezier(.2,.7,.2,1)`;
    document.body.style.transform = "";
    document.querySelector(".top").style.opacity = "1";
    document.querySelector(".ticket").style.opacity = "1";
  }, ms);
  await sleep(ms + 50);
}

// ------------------------------------------------------------------ recording: frames + scene timeline
rmSync("frames", { recursive: true, force: true });
mkdirSync("frames", { recursive: true });
const frames = []; // { file, ts, segment }
const scenes = []; // { id, start }
const segments = []; // { index, start, end }
let cdp = null, frameNo = 0, segIndex = -1;

async function camera(page) {
  const now = Date.now() / 1000;
  if (cdp) {
    await cdp.send("Page.stopScreencast").catch(() => {});
    cdp.removeAllListeners("Page.screencastFrame");
    segments[segIndex].end = now;
  }
  if (!page) return;
  await page.bringToFront(); // only the visible tab paints frames (and the app polls at full speed)
  segIndex++;
  segments.push({ index: segIndex, start: now });
  cdp = await page.createCDPSession();
  const seg = segIndex;
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    const file = `frames/${String(frameNo++).padStart(6, "0")}.jpg`;
    writeFileSync(file, Buffer.from(data, "base64"));
    frames.push({ file, ts: metadata.timestamp, segment: seg });
    cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
}

/** Runs a scene and keeps it on screen at least as long as its narration (+ a short breath). */
async function scene(id, fn, tail = 0.7) {
  const start = Date.now() / 1000;
  scenes.push({ id, start, segment: segIndex });
  log(`scene ${id} (${durs[id]} s narration)`);
  await fn(start);
  const left = start + durs[id] + tail - Date.now() / 1000;
  if (left > 0) await sleep(left * 1000);
}
const until = (start, seconds) => sleep(Math.max(0, (start + seconds - Date.now() / 1000) * 1000));

// ------------------------------------------------------------------ browser
const browser = await puppeteer.launch({
  executablePath: process.env.BROWSER ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
  args: [`--window-size=${W},${H}`, "--force-color-profile=srgb", "--hide-scrollbars"],
});

async function preparePage({ wallet }) {
  const p = await browser.newPage();
  await p.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  await p.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await p.evaluateOnNewDocument(CURSOR);
  if (wallet) {
    await p.exposeFunction("__e2eRequest", async (method, json) => {
      const params = JSON.parse(json);
      try {
        let result;
        if (method === "eth_requestAccounts" || method === "eth_accounts") result = [account.address];
        else if (method === "eth_chainId") result = toHex(chainId);
        else if (method === "wallet_switchEthereumChain") {
          chainId = Number(params[0].chainId);
          p.evaluate((h) => window.__e2eEmit("chainChanged", h), toHex(chainId)).catch(() => {});
          result = null;
        } else if (method === "wallet_addEthereumChain" || method === "wallet_revokePermissions") result = null;
        else if (method === "eth_sendTransaction") {
          const tx = params[0];
          result = await wal[chainId].sendTransaction({ to: tx.to, data: tx.data, value: tx.value ? BigInt(tx.value) : 0n, gas: tx.gas ? BigInt(tx.gas) : undefined });
          log("wallet sent", result);
        } else result = await pub[chainId].request({ method, params });
        return JSON.stringify({ result });
      } catch (e) {
        return JSON.stringify({ error: { code: e.code ?? -32603, message: e.shortMessage ?? e.message } });
      }
    });
    await p.evaluateOnNewDocument(() => {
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
      const info = { uuid: "test-wallet", name: "Test wallet", rdns: "dev.snapfill.test", icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect width='24' height='24' rx='6' fill='%23545B78'/%3E%3Cpath d='M6 9h12v8H6z' fill='none' stroke='%23fff' stroke-width='2'/%3E%3C/svg%3E" };
      const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
      window.addEventListener("eip6963:requestProvider", announce);
      announce();
    });
  }
  return p;
}

const app = await preparePage({ wallet: true });
const fallback = await preparePage({ wallet: false });
fallback.goto(FALLBACK_TX, { waitUntil: "domcontentloaded", timeout: 90_000 }).catch(() => {});
// A new tab becomes the visible one; the app pauses polling while hidden, so keep it in front.
await app.bringToFront();

await app.goto(SITE, { waitUntil: "networkidle2", timeout: 90_000 });
await app.waitForFunction(() => !document.body.innerText.includes("Reading orders from"), { timeout: 60_000 });
await app.evaluate(() => document.fonts.ready);
await showCard(app, "intro");
await app.mouse.move(mouse.x, mouse.y);
await sleep(300);
await camera(app);

// 1. Title
await scene("intro", async (start) => {
  await until(start, durs.intro - 0.6);
  await hideCard(app);
}, 0.4);

// 2. Landing page tour
await scene("landing", async () => {
  await moveTo(app, 700, 330, 900);
  await sleep(1200);
  await scrollTo(app, await yOf(app, ".swap", -110), 2600);
  await moveTo(app, 1240, 640, 1000);
  await sleep(900);
  await scrollTo(app, await yOf(app, "#orders", -40), 3000);
  await sleep(1200);
  await scrollTo(app, await yOf(app, "#how", -40), 2200);
  await sleep(700);
  await scrollTo(app, 0, 2400);
});

// 3. Connect and set up
await scene("setup", async () => {
  await clickEl(app, ".top .wallet button", "Connect wallet", 900);
  await app.waitForSelector(".menu button");
  await sleep(400);
  await clickEl(app, ".menu button", "Test wallet", 600);
  await app.waitForFunction(() => document.querySelector(".top .wallet button").textContent.includes("0x"), { timeout: 20_000 });
  await scrollTo(app, await yOf(app, ".swap", -130), 1200);
  await clickEl(app, ".amount input", null, 800);
  await app.keyboard.down("Control"); await app.keyboard.press("a"); await app.keyboard.up("Control");
  await sleep(200);
  await app.keyboard.type("20", { delay: 220 });
  await sleep(500);
  await moveToEl(app, ".ticket section:nth-of-type(2) .amount", null, 900, 0.3, 0.5);
  await app.waitForFunction(() => /^(Swap|Approve|Get)/.test(document.querySelector(".btn.primary").textContent), { timeout: 30_000 });
});

// Ticket may need an approval first (exact-amount approvals); handle it off-narration.
for (let i = 0; i < 3; i++) {
  const label = await app.$eval(".btn.primary", (b) => b.textContent);
  if (label.startsWith("Swap")) break;
  log("ticket needs:", label);
  await clickEl(app, ".btn.primary", null, 600);
  await app.waitForFunction((l) => { const t = document.querySelector(".btn.primary").textContent; return t !== l && !/Confirm|Waiting|Updating/.test(t); }, { timeout: 90_000 }, label);
}

// 4. Swap: click and watch the route map fill in
let hubTx = null;
await scene("swap", async () => {
  await clickEl(app, ".btn.primary", "Swap", 700);
  await app.waitForFunction(() => document.querySelector(".route h2")?.textContent === "Following your swap", { timeout: 60_000 });
  await sleep(600);
  await zoomInto(app, ".route", 1.4, 1100);
  await moveTo(app, W * 0.5, H * 0.86, 600);
  await app.waitForFunction(() => document.querySelector(".route h2")?.textContent === "Swap complete", { timeout: 120_000 });
  log("swap complete");
}, 1.2);

// 5. Walk through the four stations (the hub tx page preloads meanwhile)
let explorer = null;
await scene("walkthrough", async (start) => {
  const at = [0.2, 3.1, 6.8, 15.2, 19.6];
  const stations = await app.$$(".station");
  for (let i = 0; i < 4; i++) {
    await until(start, at[i]);
    const b = await stations[i].boundingBox();
    await moveTo(app, b.x + Math.min(b.width * 0.35, 420), b.y + 22, 650);
    if (i === 2 && !explorer) {
      hubTx = await app.waitForFunction(() => document.querySelectorAll(".station")[2].querySelector("a")?.href, { timeout: 15_000 }).then((h) => h.jsonValue()).catch(() => null);
      log("hub tx", hubTx);
      if (hubTx) {
        explorer = await preparePage({ wallet: false });
        explorer.goto(hubTx, { waitUntil: "domcontentloaded", timeout: 90_000 }).catch(() => {});
        await app.bringToFront();
      }
    }
  }
  await until(start, at[4]);
  await moveToEl(app, ".route .elapsed", null, 700);
  await until(start, durs.walkthrough - 0.6);
  await zoomOut(app, 900);
}, 0.3);

// 6. The reactive transaction on Reactscan
const ready = async (p) => p && (await p.evaluate(() => /CALLBACKS/.test(document.body.innerText) && !/Fetching transaction data/.test(document.body.innerText)).catch(() => false));
for (let i = 0; i < 40 && !(await ready(explorer)); i++) await sleep(500);
const shown = (await ready(explorer)) ? explorer : fallback;
log("explorer page:", shown === explorer ? "live swap's hub tx" : "fallback tx");
await shown.waitForFunction(() => /CALLBACKS/.test(document.body.innerText), { timeout: 60_000 }).catch(() => {});
await shown.mouse.move(W * 0.62, H * 0.3);
mouse = { x: W * 0.62, y: H * 0.3 };
await camera(shown);
await scene("explorer", async (start) => {
  await moveToText(shown, "of 900", 900).catch(() => moveTo(shown, W * 0.45, H * 0.46, 900));
  await until(start, 2.6);
  const y = await shown.evaluate(() => {
    const el = [...document.querySelectorAll("*")].find((e) => e.children.length === 0 && /CALLBACKS/.test(e.textContent));
    return el ? el.getBoundingClientRect().top + scrollY - 90 : 700;
  });
  await scrollTo(shown, y, 1800);
  await moveToText(shown, "Base Sepolia", 800).catch(() => {});
  await until(start, 6.2);
  await moveToText(shown, "POSTED", 900).catch(() => {});
});

// 7. The order board
await app.mouse.move(W * 0.6, H * 0.5);
mouse = { x: W * 0.6, y: H * 0.5 };
await camera(app);
await scene("board", async () => {
  await scrollTo(app, await yOf(app, "#orders", -30), 1600);
  await clickEl(app, ".board .segmented button", "Mine", 800);
  await app.waitForFunction(() => document.querySelectorAll(".orders tbody tr").length > 0, { timeout: 20_000 });
  await sleep(500);
  await clickEl(app, ".orders tbody tr button", null, 900);
  await app.waitForFunction(() => !document.querySelector(".trail")?.innerText.includes("Looking up"), { timeout: 20_000 }).catch(() => {});
  for (const label of ["Deposit", "Delivery", "Reactive hub", "Repayment"]) {
    await moveToEl(app, ".trail div", label, 650, 0.25, 0.75).catch(() => {});
    await sleep(350);
  }
});

// 8. Safety and the ways out
await scene("safety", async () => {
  await scrollTo(app, await yOf(app, ".guarantees", -140), 2200);
  await moveTo(app, 640, 380, 900);
  const lis = await app.$$(".guarantees li");
  for (const li of lis.slice(0, 2)) {
    const b = await li.boundingBox();
    await moveTo(app, b.x + 360, b.y + 22, 700);
    await sleep(1300);
  }
  await scrollTo(app, await yOf(app, "#swap", -140), 2200);
  await sleep(600);
  await moveToEl(app, ".ticket .btn.primary", null, 900);
});

// 9. Outro
await scene("outro", async () => {
  await showCard(app, "outro");
  await moveTo(app, W + 40, H + 40, 800);
}, 1.6);

await camera(null);
writeFileSync("timeline.json", JSON.stringify({ frames, scenes, segments, t0: segments[0].start }, null, 1));
log(`recorded ${frames.length} frames in ${segments.length} segments`);
await browser.close();
