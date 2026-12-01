# Snapfill ⚡ cross-chain swaps whose solvers are repaid within seconds

**[Open the app](https://imthegoodboy.github.io/snapfill/)** · [Latency data](docs/LATENCY.md) · [Demo script](docs/DEMO.md) ·
Reactive Omni Buildathon, track **Every Second Counts** · Base Sepolia ⇄ Unichain Sepolia via Reactive Lasna (Omni)

![Snapfill: the swap ticket and the live route map](docs/img/app-light.png)

A user locks tokens on one chain. Any solver delivers the output on the other chain. The moment that delivery
happens, a **Reactive contract** sees it and releases the user's deposit to the solver, so the solver is repaid
**seconds** later instead of after a batching or verification window measured in minutes or hours.

> Fast repayment is not a nicety for solvers. Every minute their money waits is capital they can't use for the next
> fill. Faster repayment means less capital per unit of volume, so tighter quotes for users and room for smaller
> solvers to compete. Reactive Omni's ~1 s blocks with instant finality are what make a seconds-fast settlement
> layer possible.

---

## How it works

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant SB as SnapfillSpoke<br/>(Base Sepolia)
    participant H as SnapfillHub<br/>(Reactive Lasna)
    participant SU as SnapfillSpoke<br/>(Unichain Sepolia)
    participant S as Solver

    U->>SB: open(order): lock 20 tUSD
    SB-->>H: Opened(orderId, order)  [subscription]
    Note over H: track order: Open
    S->>SU: fill(order): pay 19.98 tUSD to the user
    SU-->>H: Filled(orderId, solver, repayTo)  [subscription]
    Note over H: Open + Filled ⇒ settle
    H->>SB: callback settle(orderId, repayTo)  [via callback proxy]
    SB->>S: release the 20 tUSD deposit
    SB-->>H: Settled(orderId)  [subscription]
    Note over H: Settled (final)
```

| Contract | Chain | Role |
|---|---|---|
| [`SnapfillSpoke`](src/SnapfillSpoke.sol) | Base Sepolia **and** Unichain Sepolia | Escrow for orders that start here (`open`), fill venue for orders that end here (`fill`), callback target for `settle` / `refund`, and an on-chain index of its orders and fills. No owner, no admin. |
| [`SnapfillHub`](src/SnapfillHub.sol) | Reactive Lasna | The settlement layer. Subscribes to every spoke event on both chains and runs one state machine per order. |
| [`TestToken`](src/mocks/TestToken.sol) | both | A 6-decimal test stablecoin (tUSD) with a public faucet. |

Orders work in **both directions** through the same contracts.

### The Reactive contract does the real work

`SnapfillHub.react()` is the only thing that can move escrowed funds: `settle` and `refund` accept calls only from the
Reactive callback proxy, carrying the hub's address. The hub:

- **Correlates events across two chains.** An `Opened` log from Base and a `Filled` log from Unichain are matched by
  `orderId = keccak256(abi.encode(order))`. The id commits to every field (tokens, amounts, recipient, both chains,
  both spokes, deadline, nonce), so a fill can only ever settle the exact order it paid for.
- **Handles events arriving out of order.** A fast solver can fill before the `Opened` log reaches Reactive. The hub
  buffers that fill (`FillPending`) and settles the moment the order shows up.
- **Ignores duplicates and impostors.** Only logs from registered spokes count; `Opened` payloads are re-hashed and
  checked against their id; repeated deliveries never request a second settlement.
- **Decides refunds.** An unfilled order is refunded only after `fillDeadline + refundGrace` on the hub's clock, and never
  if a fill was seen. The grace period covers clock skew and a last-second fill still in flight.
- **Retries.** If a callback is lost, anyone can call `requestResolution(orderId)` on the origin spoke; the hub re-sends
  the settlement (or refund). The spoke is idempotent, so a late duplicate is ignored and nobody is paid twice.
- **Keeps on-chain stats.** `settledCount`, `refundedCount`, `fillsBySolver[solver]`.

```
            Opened                         Filled
   None ───────────▶ Open ────────────────────────────▶ Settling ──Settled──▶ Settled
     │                 │                                    ▲
     │ Filled          │ ResolutionRequested, after          │ Opened
     ▼                 │ deadline + grace, no fill            │
 FillPending ──────────┼─────────────────────────────────────┘
                       ▼
                   Refunding ──Refunded──▶ Refunded
```

---

## The app

**[imthegoodboy.github.io/snapfill](https://imthegoodboy.github.io/snapfill/)**: a static site (React + viem) with no backend.
Every number on it is read from the contracts.

| | |
|---|---|
| ![Order board with the four transactions of a swap](docs/img/board.png) | ![Snapfill on a phone](docs/img/mobile.png) |

- **Swap ticket.** Pick a direction and an amount. The one button walks you through what's needed: get test tUSD,
  approve exactly this amount, swap. Your wallet is switched to the right network automatically (and the network is
  added if it's missing).
- **Route map.** Your swap's four steps on three networks, each stamped with a split time the moment it lands on-chain,
  each linking to its transaction: deposit on the origin chain, delivery on the other chain, the hub's reaction on
  Reactive Lasna, repayment back on the origin chain.
- **Order board.** Every swap on both spokes, newest first, or just yours, with status and how long repayment took.
  Expand a row to see its full transaction trail.
- **Anyone can act on an order.** If no solver is online you can **deliver it yourself** from your balance on the other
  chain and be repaid by the hub; after the deadline you can **request a refund**; if a repayment is slow you can ask the
  hub to **resend it**.
- **Privacy.** No analytics, no cookies, no third-party fonts or scripts. A Content-Security-Policy limits network access
  to five public RPC endpoints. The page stores only the last wallet you used and the swap you're following.

### Engineering notes

| Problem | What Snapfill does |
|---|---|
| Base Sepolia's public RPC serves logs for only **200 blocks** (40 seconds); Unichain's for 1,000. Scanning events for history would need dozens of requests per day of history. | Spokes keep an **on-chain index** (`recentOrders`, `userOrders`, `fillsOf`, `escrowOf`). The whole board is a few view calls. Logs are used only to find a step's transaction hash, in a window computed from the timestamp stored on-chain. |
| Public RPCs are load-balanced: right after a transaction confirms, the next request can hit a node that hasn't seen it (an approval looks missing; a new order reads as an empty record with deadline 0). | Writes retry a simulation that fails with `TransferFailed`; multi-step flows wait until reads reflect the previous transaction; an empty record means "not visible yet", never data. All three were found by the end-to-end runs below. |
| The chains' clocks disagree by about a second (we saw a Lasna block stamped *before* the Base block it reacted to). | Live split times come from one clock (the browser's), with one poller per network so a slow RPC on one chain can't skew another's step. A later step caps an earlier one ("no later than"). History shows block-time differences, marked ≈. |
| The callback proxy keeps ~154k of a callback's 300k gas limit for itself. | Everything a settlement writes lives in one packed storage slot; `settle` uses 71k gas. The tests replay callbacks with only the gas that really reaches the spoke and enforce a 25 % margin. |
| A user's computer clock can be wrong. | Deadlines come from the origin chain's latest block, not `Date.now()`. |
| No Multicall3 on Reactive Lasna. | Reads there are batched at the JSON-RPC level instead. |

---

## Live deployment (testnet)

| | Address | Source |
|---|---|---|
| `SnapfillHub` · Reactive Lasna (5318007) | [`0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748`](https://lasna.reactscan.net/address/0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748) | [Sourcify](https://sourcify.dev/#/lookup/0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748) |
| `SnapfillSpoke` · Base Sepolia (84532) | [`0x42e9C7BcDe869011c486B34Cb4b4072a6DE3ccb2`](https://sepolia.basescan.org/address/0x42e9C7BcDe869011c486B34Cb4b4072a6DE3ccb2) | [Sourcify](https://sourcify.dev/#/lookup/0x42e9C7BcDe869011c486B34Cb4b4072a6DE3ccb2) |
| `SnapfillSpoke` · Unichain Sepolia (1301) | [`0x42e9C7BcDe869011c486B34Cb4b4072a6DE3ccb2`](https://sepolia.uniscan.xyz/address/0x42e9C7BcDe869011c486B34Cb4b4072a6DE3ccb2) | [Sourcify](https://sourcify.dev/#/lookup/0x42e9C7BcDe869011c486B34Cb4b4072a6DE3ccb2) |
| `TestToken` (tUSD) · Base Sepolia | [`0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748`](https://sepolia.basescan.org/address/0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748) | [Sourcify](https://sourcify.dev/#/lookup/0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748) |
| `TestToken` (tUSD) · Unichain Sepolia | [`0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748`](https://sepolia.uniscan.xyz/address/0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748) | [Sourcify](https://sourcify.dev/#/lookup/0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748) |

Spoke and token share an address on both chains because one deployer created them in the same order on each chain.
All addresses and setup transactions are in [`deployments/testnet.json`](deployments/testnet.json). The first version
of the spokes (without the on-chain index) and its 12 swaps are archived in
[`deployments/v1-testnet.json`](deployments/v1-testnet.json) and [`docs/LATENCY-v1.md`](docs/LATENCY-v1.md); the hub
was kept and re-pointed to the new spokes.

### The full loop, on-chain

| # | Route | Amount | ① Opened | ② Filled | ③ Reactive (Lasna) | ④ Settled | Loop |
|---|---|---|---|---|---|---|---|
| 1 | Base→Unichain | 15 → 14.985 tUSD | [0x8bb5a2d9…](https://sepolia.basescan.org/tx/0x8bb5a2d9e82fbd0cc246a8f388f3e25bb154398de8f755023280e0adec5041b0) | [0xf8698144…](https://sepolia.uniscan.xyz/tx/0xf8698144e29022c1e871b64c4f044c883e325f2417e968ce5a43ef3917782341) | [0xe8805e7c…](https://lasna.reactscan.net/tx/0xe8805e7ca9ded843060d61db1e90dbdf900b8f60e32acb013edb9b49fae259d9) | [0x64338dfd…](https://sepolia.basescan.org/tx/0x64338dfd3813263a6857d0b972b40f7d0e630637bc690ac5aab3693f4022d77c) | 3.32 s |
| 2 | Unichain→Base | 15 → 14.985 tUSD | [0xab0699ca…](https://sepolia.uniscan.xyz/tx/0xab0699ca408b0dfe88aa51015194c3501811c5f8723dd821ca826428848b84d5) | [0xb55e3f90…](https://sepolia.basescan.org/tx/0xb55e3f90b3cf54049195af99286decb5ac7801538af4cad30c9704bb3a764096) | [0x13572cb7…](https://lasna.reactscan.net/tx/0x13572cb71c77f15cfbcc9fd96ac5f29f77a801a73e74ec34a821f00933a3d47a) | [0x9907c4b3…](https://sepolia.uniscan.xyz/tx/0x9907c4b3847776e4600d56cd3d3fdb9b5ff1a0025553b29bad7d67e669a50195) | 4.08 s |

① the user locks funds on the origin chain · ② the solver pays the user on the destination chain · ③ the hub's `react()` sees the fill and requests the callback · ④ the callback releases the deposit to the solver.

Every swap the solver bot handled, with all four transactions, is listed in [`docs/LATENCY.md`](docs/LATENCY.md).

## Latency

14 live swaps on the current contracts, measured by the solver bot from **fill confirmed** on the destination chain
to **repayment visible** on the origin chain. One clock, public RPCs polled every 300 ms, so these are upper bounds that
include RPC propagation:

| Route | Orders | Median | p90 | Min | Max | Mean |
|---|---|---|---|---|---|---|
| Base→Unichain | 7 | **2.04 s** | 2.76 s | 0.82 s | 3.32 s | 2.06 s |
| Unichain→Base | 7 | **4.08 s** | 4.87 s | 3.48 s | 5.77 s | 4.24 s |
| **All** | 14 | **3.32 s** | 4.32 s | 0.82 s | 5.77 s | 3.15 s |

Per hop (median):

| Route | Fill → hub reaction seen | Hub reaction → repayment seen |
|---|---|---|
| Base→Unichain | 1.94 s | 0.03 s |
| Unichain→Base | 3.13 s | 0.70 s |

- **Every swap settled; none needed a retry or a refund.**
- **Base → Unichain is faster than Unichain → Base.** The per-hop numbers show why: the extra time is a Base Sepolia log
  reaching the hub, not the callback, which lands within a second of the hub's reaction.
- The first version of the spokes measured the same shape over 12 swaps ([`docs/LATENCY-v1.md`](docs/LATENCY-v1.md)).
- Reproduce: `npm run solver` and `npm run order` in `bot/`, then `npm run report`. Full data: [`docs/LATENCY.md`](docs/LATENCY.md).

---

## Testing

| Layer | What runs | Result |
|---|---|---|
| Contracts | `forge test`: both directions, fill-before-open buffering, duplicates, impostor logs, lost-callback retries, refunds and their grace period, emergency refunds, callback auth, the on-chain index and paging, callback gas within the proxy's real budget, 256-run fuzzing of amounts | 29 passing |
| Web logic | `npm test` in `web/`: amount parsing, quotes, formatting | 7 passing |
| End to end | A headless browser drives the production build against the **live testnets** with an injected EIP-6963 wallet (its key never enters the page): swap Base → Unichain; swap Unichain → Base including approval; "deliver it myself" with no solver online; refund from the route map after deadline + grace; refund from the order board | all pass, no console errors |
| Visual and runtime QA | 5 viewports and both colour schemes: console errors, failed requests, CSP violations, horizontal overflow | clean |
| Continuous integration | GitHub Actions: `forge fmt --check`, build, tests; web tests, build and deploy to GitHub Pages | green |

The browser-based checks live in [`qa/`](qa/) (`e2e.mjs`, `shoot.mjs`) together with the pipeline that produced the demo
video. The end-to-end runs found six real bugs that unit tests could not, all fixed: a double approval caused by a stale balance
read, an approval invisible to the next simulation, an empty escrow from a lagging node offering an instant refund,
split times skewed by one slow RPC, steps appearing out of order, and a header covering the route map after scrolling.

## Run it yourself

Requirements: [Foundry](https://getfoundry.sh), Node.js 22.18+, and a testnet wallet with a little ETH on Base Sepolia
and Unichain Sepolia plus lREACT on Lasna ([get lREACT](https://dev.reactive.network/reactive-mainnet#get-testnet-react):
send Sepolia ETH to the faucet contract, 1 ETH = 100 lREACT).

```bash
git clone --recurse-submodules https://github.com/imthegoodboy/snapfill && cd snapfill
forge test
```

Create `.env` (never commit it):

```bash
PRIVATE_KEY=0x...            # deployer and demo user
SOLVER_PRIVATE_KEY=0x...     # demo solver (the deploy script funds it)
BASE_SEPOLIA_RPC=https://sepolia.base.org
UNICHAIN_SEPOLIA_RPC=https://sepolia.unichain.org
REACTIVE_RPC=https://lasna-rpc.rnk.dev/
```

```bash
bash script/deploy.sh     # deploy, wire the hub to both spokes, fund reactions and callbacks, mint test tokens
bash script/verify.sh     # publish all sources on Sourcify
```

Solver bot and tools (Node runs the TypeScript directly):

```bash
cd bot && npm install
npm run solver                                   # fills orders and prints each hop live
npm run order -- --from unichain --amount 25     # open orders from the command line
npm run report                                   # latency stats + tx table → docs/LATENCY.md
npm run status                                   # balances, escrow, hub stats and reserves
```

Web app:

```bash
cd web && npm install
npm run dev        # http://localhost:5173/snapfill/
npm test && npm run build
```

## Repository layout

```
src/                       contracts: SnapfillHub (reactive), SnapfillSpoke, SnapfillTypes, test token
test/                      Foundry tests; MockSystem stands in for Reactive's system contract
script/                    deploy.sh (three chains), verify.sh (Sourcify)
bot/src/                   solver.ts, order.ts, report.ts, status.ts
web/src/                   the app: components/, hooks/ (wallet, tracker, board), lib/ (chains, abi, tx lookup)
deployments/               live addresses (testnet.json) and the archived v1
docs/                      LATENCY.md (measured), DEMO.md (video script)
```

## Security model

- **Spokes trust only the hub.** `settle` / `refund` require `msg.sender == callback proxy` and the injected first
  argument `== SnapfillHub` (`AbstractCallback.onlyServiceProvider` + `onlyCallbackSender`).
- **The hub trusts only registered spokes.** Logs from any other address or chain are ignored. `Opened` payloads are
  re-hashed and must match their id.
- **Fills are bound to orders.** The destination spoke recomputes the id from the full order and enforces chain, spoke
  and deadline. First fill wins; a second fill reverts.
- **Funds have two exits only:** to the solver's `repayTo` after a matched fill, or back to the user after an expired
  order. Both callbacks are idempotent.
- **Liveness fallback.** If Reactive Network were unavailable for a long time, the user can `emergencyRefund` after
  `fillDeadline + emergencyDelay` (1 day). The trade-off: a solver who filled during such an outage could lose that
  fill. In normal operation the hub settles within seconds.
- **Trust assumption.** Reactive Network is the settlement oracle: Snapfill is as safe as Reactive's event delivery.
  The hub's owner can register or remove spokes but cannot move funds.
- Timers use `block.timestamp`, never block numbers (Base Sepolia produces 200 ms blocks).

## Limitations and next steps

- Fixed-price orders. Next: Dutch-auction pricing so solvers compete on price as well as speed.
- Test stablecoins. The contracts are token-agnostic; real USDC on both chains is a configuration change.
- One solver bot in the demo. Anyone can fill (the app lets any wallet do it); competing solvers are ranked on-chain by
  `fillsBySolver`.
- Mainnet (Base, Unichain, Reactive mainnet) would use the same code with the mainnet callback proxies.

Built with [reactive-lib-omni](https://github.com/Reactive-Network/reactive-lib-omni), Foundry, viem and React.
MIT licensed.
