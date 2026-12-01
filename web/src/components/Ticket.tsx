import { useEffect, useId, useState } from "react";
import { getAddress, isAddress, parseEventLogs, type Hex } from "viem";
import type { ChainBalances } from "../hooks/useBalances";
import type { ActiveSwap } from "../hooks/useTracker";
import { useToasts } from "../hooks/useToasts";
import { useWallet } from "../hooks/useWallet";
import { spokeAbi, tokenAbi } from "../lib/abi";
import { CHAINS, other, SOLVER_FEE_BPS, type ChainKey } from "../lib/chains";
import { explainError } from "../lib/errors";
import { formatAmount, parseAmount, quote } from "../lib/format";
import { openWalletMenu } from "./Header";
import { TxLink } from "./TxLink";

const DEADLINES = [2, 5, 15, 60];

interface Props {
  balances?: Record<ChainKey, ChainBalances>;
  refreshBalances: () => Promise<void>;
  onOpened: (swap: ActiveSwap) => void;
}

type Step = { label: string; run?: () => Promise<void>; disabled?: boolean };

export function Ticket({ balances, refreshBalances, onOpened }: Props) {
  const { account, chainId, send } = useWallet();
  const { push } = useToasts();
  const [fromKey, setFromKey] = useState<ChainKey>("base");
  const [amountText, setAmountText] = useState("20");
  const [minutes, setMinutes] = useState(5);
  const [toOther, setToOther] = useState(false);
  const [recipientText, setRecipientText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  // What this page has just done on-chain, applied on top of polled balances until the RPC reflects it.
  // Prevents a stale read from asking for the same approval or faucet twice.
  const [known, setKnown] = useState<{ chain: ChainKey; allowance: bigint; balance: bigint } | null>(null);
  const ids = { amount: useId(), recipient: useId(), deadline: useId() };

  useEffect(() => setKnown(null), [account]);

  const from = CHAINS[fromKey];
  const to = other(from);
  const amount = parseAmount(amountText);
  const q = amount ? quote(amount) : undefined;
  const polled = balances?.[fromKey];
  const bal: ChainBalances | undefined =
    polled && known?.chain === fromKey
      ? {
          ...polled,
          allowance: polled.allowance > known.allowance ? polled.allowance : known.allowance,
          token: polled.token > known.balance ? polled.token : known.balance,
        }
      : polled;
  const recipientOk = !toOther || isAddress(recipientText.trim());
  const recipient = toOther ? (recipientOk ? getAddress(recipientText.trim()) : undefined) : account;

  /** Runs a wallet action with progress labels and plain-language errors. */
  const act = async (title: string, fn: (submitted: (h: Hex) => void) => Promise<void>) => {
    setBusy("Confirm in your wallet…");
    try {
      await fn((h) => {
        setBusy(`Waiting for ${from.name}…`);
        push({ kind: "info", title: `${title} sent`, body: <TxLink explorer={from.explorer} hash={h} label="View transaction" /> });
      });
    } catch (e) {
      push({ kind: "err", title: `${title} didn't go through`, body: explainError(e) });
    } finally {
      // Keep the button busy until fresh balances are in, so it never offers a step that just happened.
      setBusy("Updating balances…");
      await refreshBalances().catch(() => {});
      setBusy(null);
    }
  };

  const faucet = () =>
    act("Test tUSD request", async (submitted) => {
      await send(from, { address: from.token, abi: tokenAbi, functionName: "faucet", args: [] }, submitted);
      setKnown({ chain: fromKey, allowance: bal?.allowance ?? 0n, balance: (bal?.token ?? 0n) + 10_000_000_000n });
      push({ kind: "ok", title: `10,000 test tUSD added on ${from.name}` });
    });

  const approve = () =>
    act("Approval", async (submitted) => {
      await send(from, { address: from.token, abi: tokenAbi, functionName: "approve", args: [from.spoke, amount!] }, submitted);
      setKnown({ chain: fromKey, allowance: amount!, balance: bal?.token ?? 0n });
      push({ kind: "ok", title: `Snapfill can now move ${formatAmount(amount!)} tUSD for this swap` });
    });

  const open = () =>
    act("Swap", async (submitted) => {
      // Use the chain's clock, not this computer's, so a wrong system clock can't produce a rejected deadline.
      const head = await from.client.getBlock();
      const fillDeadline = head.timestamp + BigInt(minutes * 60);
      let openTx: Hex | undefined;
      const receipt = await send(
        from,
        {
          address: from.spoke,
          abi: spokeAbi,
          functionName: "open",
          args: [
            {
              inputToken: from.token,
              inputAmount: amount!,
              outputToken: to.token,
              outputAmount: q!.output,
              recipient: recipient!,
              destinationChainId: BigInt(to.id),
              destinationSpoke: to.spoke,
              fillDeadline,
            },
          ],
        },
        (h) => {
          openTx = h;
          submitted(h);
        },
      );
      const [opened] = parseEventLogs({ abi: spokeAbi, eventName: "Opened", logs: receipt.logs });
      if (!opened) throw new Error("The swap was sent but its Opened event wasn't found. Check the transaction.");
      setKnown(null); // the swap spent the allowance; trust the chain again
      onOpened({ orderId: opened.args.orderId, origin: fromKey, confirmedAt: Date.now(), openTx });
      push({ kind: "ok", title: "Deposit locked. Watching for a solver." });
    });

  let step: Step;
  if (!account)
    step = {
      label: "Connect wallet",
      run: async () => {
        openWalletMenu();
      },
    };
  else if (!amount) step = { label: "Enter an amount", disabled: true };
  else if (!recipient) step = { label: "Enter a valid recipient address", disabled: true };
  else if (!bal) step = { label: "Reading your balances…", disabled: true };
  else if (bal.eth === 0n) step = { label: `Get ${from.name} ETH for gas first`, disabled: true };
  else if (bal.token < amount) step = { label: "Get 10,000 test tUSD", run: faucet };
  else if (bal.allowance < amount) step = { label: `Approve ${formatAmount(amount)} tUSD`, run: approve };
  else step = { label: `Swap ${formatAmount(amount)} tUSD to ${to.short}`, run: open };

  return (
    <div className="ticket" id="swap">
      <section aria-labelledby={`${ids.amount}-h`}>
        <div className="leg-head">
          <h2 id={`${ids.amount}-h`}>You send</h2>
          <div className="chain-toggle" role="group" aria-label="Send from">
            {(["base", "unichain"] as const).map((k) => (
              <button key={k} aria-pressed={fromKey === k} onClick={() => setFromKey(k)} disabled={!!busy}>
                <span className={`dot ${k}`} aria-hidden="true" />
                {CHAINS[k].short}
              </button>
            ))}
          </div>
        </div>
        <label className="sr-only" htmlFor={ids.amount}>
          Amount in tUSD
        </label>
        <div className="amount">
          <input
            id={ids.amount}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
            aria-invalid={amountText !== "" && !amount}
            disabled={!!busy}
          />
          <span className="unit">tUSD</span>
        </div>
        <div className="meta">
          <span>on {from.name}</span>
          {bal && (
            <span>
              Balance {formatAmount(bal.token)}{" "}
              {bal.token > 0n && (
                <button className="linklike" onClick={() => setAmountText(formatAmount(bal.token, 6).replace(/,/g, ""))} disabled={!!busy}>
                  Use all
                </button>
              )}
            </span>
          )}
        </div>
      </section>

      <div className="perf">
        <button className="flip" aria-label={`Send from ${to.short} instead`} onClick={() => setFromKey(to.key)} disabled={!!busy}>
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M7 4v14m0 0-4-4m4 4 4-4M17 20V6m0 0-4 4m4-4 4 4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      <section>
        <div className="leg-head">
          <h2>You receive</h2>
          <span className="chain">
            <span className={`dot ${to.key}`} aria-hidden="true" />
            {to.short}
          </span>
        </div>
        <div className="amount">
          <output aria-live="polite">{q ? formatAmount(q.output, 6) : "0"}</output>
          <span className="unit">tUSD</span>
        </div>
        <div className="meta">
          <span>on {to.name}</span>
          {q && (
            <span>
              Solver fee {formatAmount(q.fee, 6)} tUSD ({Number(SOLVER_FEE_BPS) / 100}%)
            </span>
          )}
        </div>

        <div className="details">
          <div className="row">
            <span className="label" id={ids.deadline}>
              Fill deadline
            </span>
            <div className="segmented" role="group" aria-labelledby={ids.deadline}>
              {DEADLINES.map((m) => (
                <button key={m} aria-pressed={minutes === m} onClick={() => setMinutes(m)} disabled={!!busy}>
                  {m} min
                </button>
              ))}
            </div>
          </div>
          <div className="row">
            <label className="check">
              <input type="checkbox" checked={toOther} onChange={(e) => setToOther(e.target.checked)} disabled={!!busy} />
              Send to a different address
            </label>
          </div>
          {toOther && (
            <div>
              <label className="sr-only" htmlFor={ids.recipient}>
                Recipient address on {to.name}
              </label>
              <input
                id={ids.recipient}
                className="field"
                placeholder={`Recipient on ${to.name} (0x…)`}
                value={recipientText}
                onChange={(e) => setRecipientText(e.target.value)}
                aria-invalid={recipientText !== "" && !recipientOk}
                spellCheck={false}
                autoComplete="off"
                disabled={!!busy}
              />
            </div>
          )}
        </div>
      </section>

      <div className="action">
        <button className="btn primary" onClick={step.run} disabled={step.disabled || !!busy} aria-busy={!!busy}>
          {busy ?? step.label}
        </button>
        {account && bal?.eth === 0n && (
          <p className="hint warn">
            You need a little {from.name} ETH to pay for gas.{" "}
            <a href={from.ethFaucet} target="_blank" rel="noreferrer noopener">
              Get some from the Superchain faucet
            </a>
            .
          </p>
        )}
        {account && chainId !== undefined && chainId !== from.id && !busy && (
          <p className="hint">Your wallet will ask to switch to {from.name}.</p>
        )}
        {!account && <p className="hint">Testnet only. tUSD is a test token you can mint for free.</p>}
      </div>
    </div>
  );
}
