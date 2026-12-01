// Visual + runtime QA: screenshots in several viewports/themes, console errors, failed requests, CSP violations,
// horizontal overflow. Usage: node shoot.mjs <url> <outdir>
import puppeteer from "puppeteer-core";

const url = process.argv[2] ?? "http://localhost:5198/snapfill/";
const out = process.argv[3] ?? ".";
const EDGE = process.env.BROWSER ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"; // any Chromium

const scenarios = [
  { name: "desktop-light", w: 1440, h: 900, scheme: "light" },
  { name: "desktop-dark", w: 1440, h: 900, scheme: "dark" },
  { name: "tablet-light", w: 820, h: 1180, scheme: "light", mobile: true, dpr: 2 },
  { name: "mobile-light", w: 390, h: 844, scheme: "light", mobile: true, dpr: 2 },
  { name: "mobile-dark", w: 360, h: 780, scheme: "dark", mobile: true, dpr: 2 },
];

const browser = await puppeteer.launch({ executablePath: EDGE, headless: true, args: ["--no-first-run"] });
let problems = 0;
for (const s of scenarios) {
  const page = await browser.newPage();
  const issues = [];
  page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && issues.push(`console.${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => issues.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => r.failure()?.errorText !== "net::ERR_ABORTED" && issues.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));
  page.on("response", (r) => r.status() >= 400 && issues.push(`http ${r.status()}: ${r.url()}`));
  await page.setViewport({ width: s.w, height: s.h, deviceScaleFactor: s.dpr ?? 1, isMobile: !!s.mobile, hasTouch: !!s.mobile });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: s.scheme }]);
  await page.goto(url, { waitUntil: "networkidle2", timeout: 60_000 });
  await page
    .waitForFunction(() => !document.body.innerText.includes("Reading orders from"), { timeout: 30_000 })
    .catch(() => issues.push("board still loading after 30 s"));
  await new Promise((r) => setTimeout(r, 1500));
  const overflow = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const wide = [];
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1 && getComputedStyle(el).position !== "fixed" && !el.closest(".table-scroll")) {
        wide.push(`${el.tagName.toLowerCase()}.${[...el.classList].join(".")} right=${Math.round(r.right)}`);
      }
    }
    return { scrollWidth: document.documentElement.scrollWidth, vw, wide: wide.slice(0, 8) };
  });
  if (overflow.scrollWidth > overflow.vw) issues.push(`horizontal overflow ${overflow.scrollWidth} > ${overflow.vw}: ${overflow.wide.join(", ")}`);
  await page.screenshot({ path: `${out}/${s.name}.png`, fullPage: true });
  console.log(`${s.name.padEnd(14)} ${issues.length ? "ISSUES" : "ok"}`);
  for (const i of issues) console.log("   - " + i);
  problems += issues.length;
  await page.close();
}
await browser.close();
process.exit(problems ? 1 : 0);
