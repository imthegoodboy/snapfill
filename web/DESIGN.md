# Snapfill web: design notes

## Brief

- **Subject:** a cross-chain swap between Base Sepolia and Unichain Sepolia whose settlement is done by a Reactive
  contract within seconds.
- **Audience:** people moving test stablecoins between the two chains, solvers, and hackathon judges checking that
  every step really happens on-chain.
- **Primary job:** start a swap and watch its four on-chain steps land, timed.
  **Secondary:** read every swap straight from the contracts; act on any order (fill it as a solver, refund it,
  retry its settlement).

## Concept: a transit line with a stopwatch

A swap is a short journey with four stations on three networks: deposit on the origin chain, delivery on the other
chain, the Reactive hub, repayment back on the origin chain. The page borrows the visual language of transit maps
(thick line, station dots in the operator's colour, signage type) and of race timing (split times in tall, condensed
numerals). The chains' own brand colours are the route colours, so colour always tells you *where* something happens:
Base blue `#0052FF`, Unichain pink `#F50DB4`, Reactive in ink.

The one memorable element is the **route map with split times** beside the swap ticket. Everything else (header,
board, explanations) stays quiet: plain type, rules, no decoration.

## Tokens

| Token | Light | Dark | Use |
|---|---|---|---|
| ground | `#ECEEF3` | `#0A0F24` | page |
| paper | `#FFFFFF` | `#121937` | the ticket and the board |
| ink | `#0C1230` | `#E8EBF5` | text, Reactive station |
| ink-2 | `#545B78` | `#9AA3C2` | secondary text |
| rule | `#D4D8E2` | `#263056` | lines, borders |
| base | `#0052FF` | `#3D7BFF` | Base Sepolia |
| uni | `#F50DB4` | `#FF4FCB` | Unichain Sepolia |
| done | `#0A8754` | `#2BC48A` | completed steps |
| late | `#A64B00` | `#F0A35E` | expired, refunds |

Type: **Overpass** (highway-signage grotesque) for everything, weights 400/600/800; **Big Shoulders Display** only for
split times and the stopwatch, tabular figures. Both self-hosted (no request to Google). Scale 1.25: 13 / 16 / 20 /
25 / 31 / 39 / 49 / 61 px. Body 16/1.55. Left-aligned throughout.

Radii by role: ticket 16, inputs and buttons 10, chain pills fully round. No drop shadows except the ticket's single
lift. No gradients.

## Layout

```
desktop
┌ Snapfill ───────────────────────────── Swap  Orders  How it works   [Connect wallet] ┐
│ Move tUSD between Base and Unichain in seconds.                                     │
│ (one-line explanation)                                                              │
│ ┌── ticket ─────────────────┐        route map                                      │
│ │ You send      [Base ▾]    │        ● Deposit locked on Base          0.00 s         │
│ │ 20                        │        ┃                                                │
│ ├╌╌╌╌╌╌╌╌ perforation ╌╌╌╌╌╌┤        ● Delivered on Unichain           +1.31 s        │
│ │ You receive   Unichain    │        ┃                                                │
│ │ 19.98                     │        ● Reactive hub saw it             +3.90 s        │
│ │ deadline · recipient      │        ┃                                                │
│ │ [ Swap 20 tUSD to Unichain ]       ● Solver repaid on Base           +4.60 s        │
│ └───────────────────────────┘                                                       │
│ Every swap, read from the contracts       (stats in one quiet line)                 │
│ table: route · amount · status · repaid after · actions                             │
│ How settlement works · contracts (verified)                                         │
└─────────────────────────────────────────────────────────────────────────────────────┘
mobile: ticket, then route map, then board as stacked rows.
```

## Review against generic defaults (what changed and why)

- First idea was a dark page with one neon accent and a giant "1.2 s" hero number. That is the default crypto
  landing page; replaced with a light, cool ground and a live, interactive hero (the ticket and its route map), so the
  number only appears when it is real, for your swap.
- Considered splitting the work into a grid of identical rounded cards. Replaced with one framed object (the ticket,
  with a perforation between what you send and what you receive) and unframed content on the ground.
- Monospace for hashes is a habit; hashes are shortened and set in Overpass with tabular figures instead.
- No all-caps eyebrows, no middle-dot meta strings, no arrows appended to buttons. Numbered markers appear only on the
  route map, because those steps really are a sequence.

## Engineering notes

- **No backend.** Every number comes from the contracts: spokes keep an on-chain index (`recentOrders`,
  `userOrders`, `fillsOf`, `escrowOf`), the hub exposes `orders`, `settledCount`, `refundGrace`.
- **RPC limits.** Base's public RPC serves logs for 200 blocks at most, Unichain's for 1,000. Logs are only used to
  find a step's transaction hash, in a narrow window computed from the timestamp stored on-chain.
- **Multicall3** exists on Base and Unichain Sepolia (reads are batched) but not on Lasna (JSON-RPC batching instead).
- **Failover.** Each L2 reads through a primary and a backup public RPC.
- **Clocks.** Chains disagree by about a second, so live split times come from one clock (the browser's); the board
  shows block-time differences, marked as approximate.
- **Writes** are simulated first so reverts show the contract's reason before the wallet opens. Allowances are exact,
  never unlimited.
- **Privacy.** No analytics, no third-party fonts or scripts; a Content-Security-Policy limits network access to the
  listed RPCs. The only thing stored locally is the last wallet used and your active swap id.
