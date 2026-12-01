import { useCallback, useState } from "react";
import { Board } from "./components/Board";
import { Header } from "./components/Header";
import { HowItWorks } from "./components/HowItWorks";
import { RouteMap } from "./components/RouteMap";
import { Ticket } from "./components/Ticket";
import { useBalances } from "./hooks/useBalances";
import { useNetworkStats } from "./hooks/useBoard";
import { loadActive, saveActive, useTracker, type ActiveSwap } from "./hooks/useTracker";
import { useWallet } from "./hooks/useWallet";
import { REPO_URL } from "./lib/chains";

export function App() {
  const { account } = useWallet();
  const balances = useBalances(account);
  const stats = useNetworkStats();
  const [active, setActive] = useState<ActiveSwap | null>(loadActive);
  const [boardKey, setBoardKey] = useState(0);
  const tracker = useTracker(active);

  const follow = useCallback((a: ActiveSwap) => {
    saveActive(a);
    setActive(a);
    setBoardKey((k) => k + 1);
    // Bring the ticket and route map into view (scroll-margin keeps them clear of the sticky header).
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById("swap")?.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  }, []);

  const clear = useCallback(() => {
    saveActive(null);
    setActive(null);
  }, []);

  const changed = useCallback(() => {
    balances.refresh();
    setBoardKey((k) => k + 1);
  }, [balances.refresh]);

  return (
    <>
      <Header />
      <main id="top">
        <div className="wrap">
          <div className="hero">
            <h1>Move tUSD between Base and Unichain in seconds.</h1>
            <p>
              A solver delivers your tokens on the other chain. A Reactive contract sees the delivery and repays the solver
              from your deposit, usually within a few seconds. No bridge queue, no off-chain relayer.
            </p>
          </div>
          <div className="swap">
            <Ticket balances={balances.data} refreshBalances={balances.refresh} onOpened={follow} />
            <RouteMap active={active} t={tracker} refundGrace={stats.data?.refundGrace} onClear={clear} onChanged={changed} />
          </div>
        </div>
        <Board onFollow={follow} stats={stats.data} refreshKey={boardKey} />
        <HowItWorks />
      </main>
      <footer className="foot">
        <div className="wrap">
          <span>Snapfill runs on testnets. tUSD is a test token with no value.</span>
          <span>
            <a href={REPO_URL}>Source on GitHub</a>. Built for the Reactive Omni Buildathon.
          </span>
        </div>
      </footer>
    </>
  );
}
