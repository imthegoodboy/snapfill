# Snapfill ⚡ cross-chain swaps whose solvers get paid back in about a second

**Reactive Omni Buildathon · Track: _Every Second Counts_ · Base Sepolia ⇄ Unichain Sepolia via Reactive Lasna (Omni)**

A user locks tokens on one chain. Any solver delivers the output on the other chain. The moment that delivery
happens, a **Reactive contract** sees it and releases the user's escrow to the solver, so the solver is repaid
**about a second later** instead of after a batching or verification window measured in minutes or hours.

> Fast repayment is not a nicety for solvers. Every minute their money sits waiting is capital they cannot use for
> the next fill. Faster repayment means less capital per unit of volume, so tighter quotes for users and room for
> smaller solvers to compete. Reactive Omni's ~1 s blocks with instant finality are what make a one-second
> settlement layer possible.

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

    U->>SB: open(order) — lock 20 tUSD
    SB-->>H: Opened(orderId, order)  [subscription]
    Note over H: track order: Open
    S->>SU: fill(order) — pay 19.98 tUSD to the user
    SU-->>H: Filled(orderId, solver, repayTo)  [subscription]
    Note over H: Open + Filled ⇒ settle
    H->>SB: callback settle(orderId, repayTo)  [via callback proxy]
    SB->>S: release 20 tUSD escrow
    SB-->>H: Settled(orderId)  [subscription]
    Note over H: Settled (final)
```

| Contract | Chain | Role |
|---|---|---|
| [`SnapfillSpoke`](src/SnapfillSpoke.sol) | Base Sepolia **and** Unichain Sepolia | Escrow for orders that start here (`open`), fill venue for orders that end here (`fill`), and the callback target for `settle` / `refund`. No owner, no admin. |
| [`SnapfillHub`](src/SnapfillHub.sol) | Reactive Lasna | The settlement layer. Subscribes to every spoke event on both chains and runs one state machine per order. |
| [`TestToken`](src/mocks/TestToken.sol) | both | A 6-decimal test stablecoin with a public faucet. |

Orders work in **both directions** (Base → Unichain and Unichain → Base) through the same contracts.

### The Reactive contract does the real work

`SnapfillHub.react()` is the only thing that can move escrowed funds (`settle` and `refund` accept calls only from
the Reactive callback proxy, carrying the hub's address). It:

- **Correlates events across two chains.** An `Opened` log from Base and a `Filled` log from Unichain are matched by
  `orderId = keccak256(abi.encode(order))`. Because the id commits to every field (tokens, amounts, recipient, both
  chains, both spokes, deadline, nonce), a fill can only ever settle the exact order it paid for.
- **Handles events arriving out of order.** A fast solver can fill before the `Opened` log reaches Reactive. The hub
  buffers that fill (`FillPending`) and settles the moment the order shows up.
- **Ignores duplicates and impostors.** Only logs from registered spokes count; `Opened` logs are re-hashed and
  checked against their id; repeated deliveries never request a second settlement.
- **Decides refunds.** An unfilled order can be refunded only after `fillDeadline + refundGrace` (hub clock), and never
  if a fill was seen. The grace period covers clock skew and a last-second fill that is still travelling.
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

## Live deployment (testnet)

| | Address |
|---|---|
| `SnapfillHub` · Reactive Lasna (5318007) | [`0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748`](https://lasna.reactscan.net/address/0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748) |
| `SnapfillSpoke` · Base Sepolia (84532) | [`0x74633A71e6DCA4dFcF710233C83a3Dd9f7bcF0f1`](https://sepolia.basescan.org/address/0x74633A71e6DCA4dFcF710233C83a3Dd9f7bcF0f1) |
| `SnapfillSpoke` · Unichain Sepolia (1301) | [`0x74633A71e6DCA4dFcF710233C83a3Dd9f7bcF0f1`](https://sepolia.uniscan.xyz/address/0x74633A71e6DCA4dFcF710233C83a3Dd9f7bcF0f1) |
| `TestToken` (tUSD) · Base Sepolia | [`0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748`](https://sepolia.basescan.org/address/0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748) |
| `TestToken` (tUSD) · Unichain Sepolia | [`0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748`](https://sepolia.uniscan.xyz/address/0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748) |

The spoke and the token have the same address on both chains because one deployer created them in the same order on
each chain. All addresses and setup transactions are in [`deployments/testnet.json`](deployments/testnet.json).

### The full loop, on-chain

| # | Route | Amount | ① Opened | ② Filled | ③ Reactive (Lasna) | ④ Settled | Loop |
|---|---|---|---|---|---|---|---|
| 1 | Base→Unichain | 10 → 9.99 tUSD | [0x9b106744…](https://sepolia.basescan.org/tx/0x9b1067448d8cb7cdc9311e1fdc2f37789455d176a427a5be0cb95ad46c108406) | [0x8ab17916…](https://sepolia.uniscan.xyz/tx/0x8ab17916569d0eadc551d5badf6b98e107e9ecd5eb03454fcc2c0050a6f5eb09) | [0xf358c620…](https://lasna.reactscan.net/tx/0xf358c62063285be7c136084c183ec94219d59ab48af90c9daf37b8128019e756) | [0x70fb79fd…](https://sepolia.basescan.org/tx/0x70fb79fd25e58817fdc5f73496cc41d3dcde25cba27b0de7c0928e4e8516ef41) | 1.24 s |
| 2 | Unichain→Base | 25 → 24.975 tUSD | [0x9917a4aa…](https://sepolia.uniscan.xyz/tx/0x9917a4aa04da8bdf49919d5bd8ecdf64a64d0f04ad3dbf5cc61c8702b9ed6e55) | [0x9f17059a…](https://sepolia.basescan.org/tx/0x9f17059a122b7922b6398121b87653bb807a8b902e17736e6c09c6320d77d96a) | [0xfb4398c4…](https://lasna.reactscan.net/tx/0xfb4398c49a8021300f0c9d8a1e3e987f15932e3165eb01ee6cdbe76a372f45ab) | [0xa92cacbc…](https://sepolia.uniscan.xyz/tx/0xa92cacbc2206f58db8b5f8f628622dbcbfd5981c52f4374362431a8292e394d0) | 4.19 s |

① user locks funds on the origin chain · ② solver pays the user on the destination chain · ③ the hub's `react()` sees the fill and requests the callback · ④ the callback releases the escrow to the solver.

Every order the solver bot handled, with all four transactions, is listed in [`docs/LATENCY.md`](docs/LATENCY.md).

## Latency

Twelve live swaps, six in each direction, measured by the solver bot from **fill confirmed** on the destination chain
to **repayment visible** on the origin chain (one clock, public RPCs polled every 300 ms, so these are upper bounds
that include RPC propagation):

| Route | Orders | Median | p90 | Min | Max | Mean |
|---|---|---|---|---|---|---|
| Base→Unichain | 6 | **2.17 s** | 2.97 s | 1.24 s | 2.98 s | 2.26 s |
| Unichain→Base | 6 | **3.46 s** | 4.38 s | 3.35 s | 4.62 s | 3.91 s |
| **All** | 12 | **2.98 s** | 4.19 s | 1.24 s | 4.62 s | 3.09 s |

Observations:

- **Every swap settled, none needed a retry or a refund.** Median **≈3 s** from fill to repayment, fastest **1.24 s**.
- **Base → Unichain is faster** (median 2.2 s) than **Unichain → Base** (median 3.5 s). The per-hop numbers show
  why: most of the difference is the time for a Base Sepolia log to reach the hub, not the callback.
- **Block timestamps are not comparable across chains.** Lasna, Base and Unichain clocks disagree by about a second
  (we saw a Lasna block stamped *before* the Base block it reacted to), so cross-chain latency is measured on a single
  clock instead. Base Sepolia exposes millisecond `timestampMs`, which the bot records as well.
- Reproduce with `npm run solver` + `npm run order`, then `npm run report`. Full data: [`docs/LATENCY.md`](docs/LATENCY.md).

---

## Run it yourself

Requirements: [Foundry](https://getfoundry.sh), Node.js 22.18+ (runs the TypeScript bot directly), and a testnet
wallet with a little ETH on Base Sepolia and Unichain Sepolia plus lREACT on Lasna
([get lREACT](https://dev.reactive.network/reactive-mainnet#get-testnet-react): send Sepolia ETH to the faucet
contract, 1 ETH = 100 lREACT).

```bash
git clone --recurse-submodules <this repo> && cd <repo>
forge test                      # 23 tests: both directions, out-of-order events, retries, refunds, auth, fuzzing
```

Create `.env` (never commit it):

```bash
PRIVATE_KEY=0x...            # deployer and demo user
SOLVER_PRIVATE_KEY=0x...     # demo solver (the deploy script funds it)
BASE_SEPOLIA_RPC=https://sepolia.base.org
UNICHAIN_SEPOLIA_RPC=https://sepolia.unichain.org
REACTIVE_RPC=https://lasna-rpc.rnk.dev/
```

Deploy everything, wire the hub to both spokes, fund reactions and callbacks, and mint test tokens:

```bash
bash script/deploy.sh          # re-runnable; progress is kept in deployments/testnet.env
```

Then, in two terminals:

```bash
cd bot && npm install
npm run solver                                   # terminal 1: fills orders and prints each hop live
npm run order                                    # terminal 2: 10 tUSD Base → Unichain
npm run order -- --from unichain --amount 25     #             25 tUSD Unichain → Base
npm run report                                   # latency stats + tx table → docs/LATENCY.md
npm run status                                   # balances, escrow, hub stats and reserves
```

## Repository layout

```
src/
  SnapfillHub.sol          reactive contract (Lasna): subscriptions, per-order state machine, callbacks
  SnapfillSpoke.sol        escrow + fill venue + callback target (Base Sepolia, Unichain Sepolia)
  SnapfillTypes.sol        Order struct and its id
  interfaces/ISnapfillSpoke.sol
  libraries/SafeTransferLib.sol
  mocks/TestToken.sol
test/
  Snapfill.t.sol           end-to-end loop on one EVM; callbacks replayed exactly as Reactive delivers them
  mocks/MockSystem.sol     stand-in for the Reactive system contract
script/deploy.sh           three-chain deployment, wiring and funding
bot/src/
  solver.ts                solver + live latency tracker
  order.ts                 opens orders as the demo user
  report.ts                writes docs/LATENCY.md
  status.ts                balances and hub health
deployments/testnet.json   live addresses
docs/LATENCY.md            measured results with every transaction
```

## Security model

- **Spokes trust only the hub.** `settle` / `refund` require `msg.sender == callback proxy` and the injected first
  argument `== SnapfillHub` (`AbstractCallback.onlyServiceProvider` + `onlyCallbackSender`).
- **The hub trusts only registered spokes.** Logs from any other address or chain are ignored. Opened payloads are
  re-hashed and must match their id.
- **Fills are bound to orders.** The destination spoke recomputes the id from the full order and enforces chain, spoke
  and deadline. First fill wins; a second fill reverts.
- **Funds have two exits only:** to the solver's `repayTo` after a matched fill, or back to the user after an expired
  order. Both callbacks are idempotent.
- **Liveness fallback.** If Reactive Network were unavailable for a long time, the user can `emergencyRefund` after
  `fillDeadline + emergencyDelay` (1 day). This is the one trade-off: a solver who filled during such an outage could
  lose that fill. In normal operation the hub settles within seconds.
- **Trust assumption.** Reactive Network is the settlement oracle: Snapfill is as safe as Reactive's event delivery.
  The hub's owner can register or remove spokes but cannot move funds.
- Timers use `block.timestamp`, never block numbers (Base Sepolia produces 200 ms blocks).

## Limitations and next steps

- Fixed-price orders. Next: Dutch-auction pricing so solvers compete on price as well as speed.
- Test stablecoins. The contracts are token-agnostic; real USDC on both chains is a configuration change.
- One solver in the demo. Any address can fill; competing solvers are naturally ranked by `fillsBySolver`.
- Mainnet (Base, Unichain, Reactive mainnet) would use the same code with the mainnet callback proxies.

Built with [reactive-lib-omni](https://github.com/Reactive-Network/reactive-lib-omni), Foundry and viem.
