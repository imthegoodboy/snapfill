import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  BaseError,
  ContractFunctionRevertedError,
  createWalletClient,
  custom,
  getAddress,
  numberToHex,
  type Abi,
  type Address,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type Hex,
  type TransactionReceipt,
} from "viem";
import type { SpokeChain } from "../lib/chains";
import {
  rememberedWallet,
  rememberWallet,
  startDiscovery,
  walletStore,
  type InjectedWallet,
} from "../lib/wallet";

export interface WriteRequest<
  abi extends Abi,
  fn extends ContractFunctionName<abi, "nonpayable" | "payable">,
> {
  address: Address;
  abi: abi;
  functionName: fn;
  args: ContractFunctionArgs<abi, "nonpayable" | "payable", fn>;
}

interface WalletState {
  wallets: InjectedWallet[];
  wallet?: InjectedWallet;
  account?: Address;
  chainId?: number;
  connecting: boolean;
  connect: (w: InjectedWallet) => Promise<void>;
  disconnect: () => void;
  ensureChain: (c: SpokeChain) => Promise<void>;
  /** Switches network if needed, simulates (so reverts are explained before the wallet opens), sends, waits. */
  send: <abi extends Abi, fn extends ContractFunctionName<abi, "nonpayable" | "payable">>(
    c: SpokeChain,
    req: WriteRequest<abi, fn>,
    onSubmitted?: (hash: Hex) => void,
  ) => Promise<TransactionReceipt>;
}

const Ctx = createContext<WalletState | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  useEffect(startDiscovery, []);
  const wallets = useSyncExternalStore(walletStore.subscribe, walletStore.getSnapshot, walletStore.getSnapshot);
  const [wallet, setWallet] = useState<InjectedWallet>();
  const [account, setAccount] = useState<Address>();
  const [chainId, setChainId] = useState<number>();
  const [connecting, setConnecting] = useState(false);
  const tried = useRef(false);

  // Follow account and network changes made inside the wallet.
  useEffect(() => {
    if (!wallet) return;
    const p = wallet.provider;
    const onAccounts = (accs: string[]) => {
      if (!accs.length) {
        setAccount(undefined);
        setWallet(undefined);
        rememberWallet(null);
      } else setAccount(getAddress(accs[0]));
    };
    const onChain = (id: string) => setChainId(Number(id));
    p.on("accountsChanged", onAccounts as never);
    p.on("chainChanged", onChain as never);
    return () => {
      p.removeListener("accountsChanged", onAccounts as never);
      p.removeListener("chainChanged", onChain as never);
    };
  }, [wallet]);

  const attach = useCallback(async (w: InjectedWallet, prompt: boolean) => {
    const accs = (await w.provider.request({
      method: prompt ? "eth_requestAccounts" : "eth_accounts",
    } as never)) as string[];
    if (!accs?.length) return false;
    const id = (await w.provider.request({ method: "eth_chainId" } as never)) as string;
    setWallet(w);
    setAccount(getAddress(accs[0]));
    setChainId(Number(id));
    rememberWallet(w.info.rdns);
    return true;
  }, []);

  // Reconnect silently to the wallet used last time (no popup).
  useEffect(() => {
    if (tried.current || wallet) return;
    const rdns = rememberedWallet();
    const w = rdns && wallets.find((x) => x.info.rdns === rdns);
    if (!w) return;
    tried.current = true;
    attach(w, false).catch(() => rememberWallet(null));
  }, [wallets, wallet, attach]);

  const connect = useCallback(
    async (w: InjectedWallet) => {
      setConnecting(true);
      try {
        await attach(w, true);
      } finally {
        setConnecting(false);
      }
    },
    [attach],
  );

  const disconnect = useCallback(() => {
    const p = wallet?.provider;
    setWallet(undefined);
    setAccount(undefined);
    setChainId(undefined);
    rememberWallet(null);
    // Ask the wallet to forget this site too, where supported (MetaMask). Failing here is harmless.
    p?.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] } as never).catch(() => {});
  }, [wallet]);

  const ensureChain = useCallback(
    async (c: SpokeChain) => {
      if (!wallet) throw new Error("Connect a wallet first.");
      const current = Number(await wallet.provider.request({ method: "eth_chainId" } as never));
      if (current === c.id) return;
      try {
        await wallet.provider.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: numberToHex(c.id) }],
        } as never);
      } catch (e) {
        const code = (e as { code?: number; data?: { originalError?: { code?: number } } }).code;
        const nested = (e as { data?: { originalError?: { code?: number } } }).data?.originalError?.code;
        if (code !== 4902 && nested !== 4902 && code !== -32603) throw e;
        await wallet.provider.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: numberToHex(c.id),
              chainName: c.name,
              nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
              rpcUrls: c.rpcs,
              blockExplorerUrls: [c.explorer],
            },
          ],
        } as never);
      }
      const after = Number(await wallet.provider.request({ method: "eth_chainId" } as never));
      if (after !== c.id) throw new Error(`Switch your wallet to ${c.name} and try again.`);
      setChainId(after);
    },
    [wallet],
  );

  const send = useCallback<WalletState["send"]>(
    async (c, req, onSubmitted) => {
      if (!wallet || !account) throw new Error("Connect a wallet first.");
      await ensureChain(c);
      // Public RPCs are load-balanced: right after an approval confirms, the node answering the simulation may not
      // have seen it yet and report a failed token transfer. Retry that case briefly before treating it as real.
      let request: unknown;
      for (let attempt = 0; ; attempt++) {
        try {
          ({ request } = await c.client.simulateContract({ ...(req as object), account } as never));
          break;
        } catch (e) {
          const revert = e instanceof BaseError ? (e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null) : null;
          if (attempt >= 4 || revert?.data?.errorName !== "TransferFailed") throw e;
          await new Promise((r) => setTimeout(r, 1_500));
        }
      }
      const client = createWalletClient({ account, chain: c.chain, transport: custom(wallet.provider) });
      const hash = await client.writeContract(request as never);
      onSubmitted?.(hash);
      const receipt = await c.client.waitForTransactionReceipt({ hash, pollingInterval: 400, timeout: 120_000 });
      if (receipt.status !== "success") throw new Error("The transaction was included but reverted.");
      return receipt;
    },
    [wallet, account, ensureChain],
  );

  const value = useMemo<WalletState>(
    () => ({ wallets, wallet, account, chainId, connecting, connect, disconnect, ensureChain, send }),
    [wallets, wallet, account, chainId, connecting, connect, disconnect, ensureChain, send],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet outside WalletProvider");
  return v;
}
