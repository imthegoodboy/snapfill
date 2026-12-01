import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, unichainSepolia } from "viem/chains";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Reads KEY=VALUE pairs from the repo's .env (never printed). */
export function loadEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  const text = readFileSync(path.join(ROOT, ".env"), "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return env;
}

export const deployment = JSON.parse(readFileSync(path.join(ROOT, "deployments/testnet.json"), "utf8"));

export const lasna = defineChain({
  id: 5318007,
  name: "Reactive Lasna",
  nativeCurrency: { name: "lREACT", symbol: "lREACT", decimals: 18 },
  rpcUrls: { default: { http: [deployment.reactive.rpc] } },
  blockExplorers: { default: { name: "Reactscan", url: deployment.reactive.explorer } },
});

export type ChainKey = "base" | "unichain";

export interface SpokeChain {
  key: ChainKey;
  id: number;
  name: string;
  short: string;
  chain: Chain;
  rpc: string;
  explorer: string;
  spoke: Address;
  token: Address;
  client: PublicClient;
}

function spokeChain(key: ChainKey, id: number, chain: Chain, short: string): SpokeChain {
  const d = deployment.chains[String(id)];
  return {
    key,
    id,
    name: d.name,
    short,
    chain,
    rpc: d.rpc,
    explorer: d.explorer,
    spoke: d.spoke,
    token: d.token,
    client: createPublicClient({ chain, transport: http(d.rpc, { retryCount: 5, retryDelay: 300 }) }) as PublicClient,
  };
}

export const BASE = spokeChain("base", 84532, baseSepolia, "Base");
export const UNICHAIN = spokeChain("unichain", 1301, unichainSepolia, "Unichain");
export const SPOKES: Record<number, SpokeChain> = { [BASE.id]: BASE, [UNICHAIN.id]: UNICHAIN };

export const HUB: Address = deployment.reactive.hub;
export const reactive = createPublicClient({
  chain: lasna,
  transport: http(deployment.reactive.rpc, { retryCount: 5, retryDelay: 300 }),
}) as PublicClient;

export function byKey(key: string): SpokeChain {
  if (key === "base") return BASE;
  if (key === "unichain" || key === "uni") return UNICHAIN;
  throw new Error(`unknown chain "${key}" (use base or unichain)`);
}

export function account(envKey: "PRIVATE_KEY" | "SOLVER_PRIVATE_KEY") {
  const pk = loadEnv()[envKey];
  if (!pk) throw new Error(`${envKey} missing in .env`);
  return privateKeyToAccount(pk as Hex);
}

export function walletFor(acct: ReturnType<typeof account>, c: SpokeChain) {
  return createWalletClient({ account: acct, chain: c.chain, transport: http(c.rpc, { retryCount: 5, retryDelay: 300 }) });
}

export const TOKEN_DECIMALS = 6;
