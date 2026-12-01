# Demo video script (under 3 minutes)

Record at 1440×900 or 1920×1080, light theme. Before recording:

1. `cd bot && npm run solver` in a terminal you will show on screen (it prints each hop live).
2. Open https://imthegoodboy.github.io/snapfill/ with a funded test wallet connected
   (Base Sepolia + Unichain Sepolia ETH; get test tUSD with the button in the ticket).
3. Open https://lasna.reactscan.net in a second tab.

| Time | On screen | Say (roughly) | Judging criterion |
|---|---|---|---|
| 0:00–0:15 | The app's hero | "Cross-chain swaps make solvers wait minutes or hours to get their money back. Snapfill gets them repaid in about a second, using a Reactive Omni contract as the settlement layer." | Usefulness |
| 0:15–0:40 | Scroll to "How settlement works", then the README diagram | "You lock tUSD on Base. Any solver delivers on Unichain. A Reactive contract on Lasna watches both chains; the moment it sees a delivery matching your order, it calls back to Base and releases your deposit to the solver." | Integration |
| 0:40–1:30 | Ticket: 20 tUSD from Base, click Swap. Route map fills in, split times tick. Terminal shows OPENED / FILLED / REACTIVE / SETTLED. | "Deposit locked on Base… the solver delivers on Unichain… the hub on Reactive Lasna sees it and orders repayment… solver repaid on Base. About three seconds from delivery to repayment, measured live." | Execution |
| 1:30–1:55 | Click each "View transaction": Basescan deposit, Uniscan delivery, **Reactscan hub tx**, Basescan repayment | "Four transactions, three networks. Here is the reactive transaction on Reactscan, and here is the callback it caused on Base." | Execution |
| 1:55–2:20 | Flip direction, swap Unichain to Base. Then the board: expand a row to show the trail, point at "Mine", an expired order's "Request refund". | "It works both ways. Every swap is read straight from the contracts, no backend. If no solver shows up, anyone can deliver it themselves, or get a refund after the deadline: the hub decides that too." | Usefulness, Craft |
| 2:20–2:45 | `src/SnapfillHub.sol` `react()`, then `forge test` output (29 passing), then `docs/LATENCY.md` | "The hub is a per-order state machine: it matches events across chains, buffers fills that arrive before their order, ignores duplicates, decides refunds, retries lost callbacks. 29 Foundry tests, plus end-to-end runs against the live testnets." | Integration, Craft |
| 2:45–2:58 | README top | "Snapfill. Repo and live app in the description." | |

Keep it under three minutes: cut the reverse-direction swap first if you run long.
