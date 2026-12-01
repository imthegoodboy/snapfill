// Viewport-sized images of the live site for the README. Usage: node readme-shots.mjs <url> <outdir>
import puppeteer from "puppeteer-core";

const [url = "https://imthegoodboy.github.io/snapfill/", out = "."] = process.argv.slice(2);
const browser = await puppeteer.launch({ executablePath: process.env.BROWSER ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });

async function shot(name, { w, h, dpr = 1, mobile = false, scheme = "light", scrollTo, expand }) {
  const page = await browser.newPage();
  await page.setViewport({ width: w, height: h, deviceScaleFactor: dpr, isMobile: mobile, hasTouch: mobile });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }]);
  await page.goto(url, { waitUntil: "networkidle2" });
  await page.waitForFunction(() => !document.body.innerText.includes("Reading orders from"), { timeout: 30_000 });
  if (scrollTo) await page.evaluate((id) => document.getElementById(id).scrollIntoView({ block: "start" }), scrollTo);
  if (expand) {
    await page.$$eval(".orders tbody tr button", (b) => b[0]?.click());
    await page.waitForFunction(() => !document.querySelector(".trail")?.innerText.includes("Looking up"), { timeout: 30_000 }).catch(() => {});
  }
  await new Promise((r) => setTimeout(r, 1200));
  await page.screenshot({ path: `${out}/${name}.png` });
  await page.close();
  console.log("saved", name);
}

await shot("app-light", { w: 1440, h: 900 });
await shot("app-dark", { w: 1440, h: 900, scheme: "dark" });
await shot("board", { w: 1440, h: 900, scrollTo: "orders", expand: true });
await shot("mobile", { w: 390, h: 844, dpr: 2, mobile: true });
await browser.close();
