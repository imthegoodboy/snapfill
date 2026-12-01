import type { EIP1193Provider } from "viem";

/** EIP-6963 multi-wallet discovery, with a fallback to the legacy `window.ethereum`. */
export interface WalletInfo {
  uuid: string;
  name: string;
  icon: string;
  rdns: string;
}

export interface InjectedWallet {
  info: WalletInfo;
  provider: EIP1193Provider;
}

let wallets: InjectedWallet[] = [];
const listeners = new Set<() => void>();
let started = false;

function emit() {
  for (const l of listeners) l();
}

export function startDiscovery() {
  if (started || typeof window === "undefined") return;
  started = true;
  window.addEventListener("eip6963:announceProvider", (event: Event) => {
    const detail = (event as CustomEvent<InjectedWallet>).detail;
    if (!detail?.info?.uuid || wallets.some((w) => w.info.uuid === detail.info.uuid)) return;
    wallets = [...wallets.filter((w) => w.info.rdns !== "legacy"), detail];
    emit();
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  window.setTimeout(() => {
    const legacy = (window as unknown as { ethereum?: EIP1193Provider & { isMetaMask?: boolean } }).ethereum;
    if (!wallets.length && legacy) {
      wallets = [
        {
          info: { uuid: "legacy", name: legacy.isMetaMask ? "MetaMask" : "Browser wallet", icon: "", rdns: "legacy" },
          provider: legacy,
        },
      ];
      emit();
    }
  }, 600);
}

export const walletStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot: () => wallets,
};

const KEY = "snapfill:wallet";
export const rememberWallet = (rdns: string | null) => {
  try {
    if (rdns) localStorage.setItem(KEY, rdns);
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: the user just reconnects next time */
  }
};
export const rememberedWallet = (): string | null => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};
