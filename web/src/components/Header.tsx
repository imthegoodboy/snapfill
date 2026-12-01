import { useEffect, useRef, useState } from "react";
import { useWallet } from "../hooks/useWallet";
import { useToasts } from "../hooks/useToasts";
import { BY_ID } from "../lib/chains";
import { explainError } from "../lib/errors";
import { shortAddr } from "../lib/format";

export function Mark() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="var(--ink)" />
      <path d="M8 22 L16 10 L24 22" fill="none" stroke="var(--paper)" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="8" cy="22" r="3.4" fill="var(--base)" />
      <circle cx="24" cy="22" r="3.4" fill="var(--uni)" />
      <circle cx="16" cy="10" r="3" fill="var(--paper)" />
    </svg>
  );
}

/** Opens the wallet menu from anywhere (e.g. the ticket's "Connect wallet" button). */
export const openWalletMenu = () => window.dispatchEvent(new Event("snapfill:connect"));

export function WalletButton() {
  const { wallets, wallet, account, chainId, connecting, connect, disconnect } = useWallet();
  const { push } = useToasts();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("snapfill:connect", onOpen);
    return () => window.removeEventListener("snapfill:connect", onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const network = chainId ? BY_ID[chainId] : undefined;

  return (
    <div className="wallet" ref={box}>
      <button className="btn" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((o) => !o)} disabled={connecting}>
        {account ? (
          <>
            <span className={`dot ${network?.key ?? ""}`} aria-hidden="true" />
            <span>{shortAddr(account)}</span>
            <span className="sr-only">on {network?.name ?? "another network"}</span>
          </>
        ) : connecting ? (
          "Connecting…"
        ) : (
          "Connect wallet"
        )}
      </button>
      {open && (
        <div className="menu" role="menu">
          {account ? (
            <>
              <p>
                {wallet?.info.name} on {network ? network.name : "a network Snapfill doesn't use. It will ask to switch when you act."}
              </p>
              <button
                role="menuitem"
                onClick={() => {
                  navigator.clipboard?.writeText(account).then(
                    () => push({ kind: "ok", title: "Address copied" }),
                    () => push({ kind: "err", title: "Couldn't copy the address" }),
                  );
                  setOpen(false);
                }}
              >
                Copy address
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  disconnect();
                  setOpen(false);
                }}
              >
                Disconnect
              </button>
            </>
          ) : wallets.length ? (
            <>
              <p>Choose a wallet. Snapfill only asks it to sign transactions you start.</p>
              {wallets.map((w) => (
                <button
                  key={w.info.uuid}
                  role="menuitem"
                  onClick={async () => {
                    setOpen(false);
                    try {
                      await connect(w);
                    } catch (e) {
                      push({ kind: "err", title: "Wallet not connected", body: explainError(e) });
                    }
                  }}
                >
                  {w.info.icon ? <img src={w.info.icon} alt="" /> : <span className="dot" aria-hidden="true" />}
                  {w.info.name}
                </button>
              ))}
            </>
          ) : (
            <>
              <p>No browser wallet found. Install one, then reload this page.</p>
              <a role="menuitem" href="https://metamask.io/download/" target="_blank" rel="noreferrer noopener">
                Get MetaMask
              </a>
              <a role="menuitem" href="https://rabby.io/" target="_blank" rel="noreferrer noopener">
                Get Rabby
              </a>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function Header() {
  return (
    <header className="top">
      <div className="wrap">
        <a className="brand" href="#top">
          <Mark />
          Snapfill
        </a>
        <nav aria-label="Sections">
          <a href="#swap">Swap</a>
          <a href="#orders">Orders</a>
          <a href="#how">How it works</a>
        </nav>
        <WalletButton />
      </div>
    </header>
  );
}
