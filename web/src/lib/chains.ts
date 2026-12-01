import { createPublicClient, defineChain, fallback, http, type Address, type Chain, type PublicClient } from "viem";
import { baseSepolia, unichainSepolia } from "viem/chains";
import deployment from "../../../deployments/testnet.json";

const MULTICALL3 = { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" as Address } };

export const lasna = defineChain({
  id: 5318007,
  name: "Reactive Lasna",
  nativeCurrency: { name: "lREACT", symbol: "lREACT", decimals: 18 },
  rpcUrls: { default: { http: ["https://lasna-rpc.rnk.dev/"] } },
  blockExplorers: { default: { name: "Reactscan", url: "https://lasna.reactscan.net" } },
});

export type ChainKey = "base" | "unichain";

export interface SpokeChain {
  key: ChainKey;
  id: number;
  name: string;
  short: string;
  chain: Chain;
  rpcs: string[];
  explorer: string;
  spoke: Address;
  token: Address;
  /** Average seconds per block, used to locate a block by timestamp. */
  blockTime: number;
  /** Largest eth_getLogs block range the public RPC accepts. */
  logRange: number;
  ethFaucet: string;
  client: PublicClient;
}

function makeClient(chain: Chain, rpcs: string[]): PublicClient {
  return createPublicClient({
    chain,
    // Rank endpoints by measured latency and stability at runtime, so every viewer reads through whichever public RPC
    // is fastest for them (on Unichain Sepolia one endpoint answers ~3x faster than the other from our tests).
    transport: fallback(
      rpcs.map((url) => http(url, { retryCount: 2, retryDelay: 400, timeout: 12_000 })),
      {
        rank: {
          interval: 30_000,
          sampleCount: 5,
          timeout: 2_000,
          weights: { latency: 0.4, stability: 0.6 },
          // viem's default probe (net_listening) is refused by the official Base and Unichain RPCs (401/403).
          ping: ({ transport }) => transport.request({ method: "eth_blockNumber" }),
        },
      },
    ),
    batch: { multicall: { wait: 16 } },
    pollingInterval: 1_000,
  }) as PublicClient;
}

function spoke(
  key: ChainKey,
  id: 84532 | 1301,
  base: Chain,
  short: string,
  rpcs: string[],
  blockTime: number,
  logRange: number,
  ethFaucet: string,
): SpokeChain {
  const d = deployment.chains[String(id) as "84532" | "1301"];
  const chain = { ...base, contracts: { ...base.contracts, ...MULTICALL3 } } as Chain;
  return {
    key,
    id,
    name: d.name,
    short,
    chain,
    rpcs,
    explorer: d.explorer,
    spoke: d.spoke as Address,
    token: d.token as Address,
    blockTime,
    logRange,
    ethFaucet,
    client: makeClient(chain, rpcs),
  };
}

export const BASE = spoke(
  "base",
  84532,
  baseSepolia,
  "Base",
  ["https://sepolia.base.org", "https://base-sepolia-rpc.publicnode.com"],
  0.2,
  200,
  "https://console.optimism.io/faucet",
);

export const UNICHAIN = spoke(
  "unichain",
  1301,
  unichainSepolia,
  "Unichain",
  ["https://sepolia.unichain.org", "https://unichain-sepolia-rpc.publicnode.com"],
  1,
  1000,
  "https://console.optimism.io/faucet",
);

export const CHAINS: Record<ChainKey, SpokeChain> = { base: BASE, unichain: UNICHAIN };
export const BY_ID: Record<number, SpokeChain> = { [BASE.id]: BASE, [UNICHAIN.id]: UNICHAIN };
export const other = (c: SpokeChain): SpokeChain => (c.key === "base" ? UNICHAIN : BASE);

export const HUB = {
  address: deployment.reactive.hub as Address,
  explorer: deployment.reactive.explorer as string,
  blockTime: 1.08,
  logRange: 5000,
  client: createPublicClient({
    chain: lasna,
    // No Multicall3 on Lasna: batch at the JSON-RPC level instead.
    transport: http(deployment.reactive.rpc, { batch: { wait: 16 }, retryCount: 2, retryDelay: 400, timeout: 12_000 }),
    pollingInterval: 1_000,
  }) as PublicClient,
};

export const TOKEN_DECIMALS = 6;
export const SOLVER_FEE_BPS = 10n; // 0.1 %
export const REPO_URL = "https://github.com/imthegoodboy/snapfill";
