# DoraHacks submission: Snapfill

Copy the fields below into the Reactive Omni Buildathon submission form.

## Name

Snapfill

## One-liner

Cross-chain swaps between Base and Unichain whose solvers are repaid within seconds, because a Reactive Omni contract
is the settlement layer.

## Track

Every Second Counts (Base Sepolia + Unichain Sepolia, Reactive Lasna)

## Links

- Repository: https://github.com/imthegoodboy/snapfill
- Live app: https://imthegoodboy.github.io/snapfill/
- Demo video: _add the link after uploading (script in docs/DEMO.md)_
- Measured latency with every transaction: https://github.com/imthegoodboy/snapfill/blob/main/docs/LATENCY.md

## Description

In intent-based cross-chain swaps, a solver pays the user on the destination chain first and is repaid from the user's
deposit on the origin chain later, often after a batching or verification window measured in minutes or hours. That
wait is capital the solver can't use for the next fill, and users pay for it in wider quotes.

Snapfill makes the repayment take seconds. A user locks tUSD in a `SnapfillSpoke` on Base Sepolia (or Unichain
Sepolia). Any solver delivers the output to the user on the other chain. `SnapfillHub`, a reactive contract on
Reactive Lasna, subscribes to both spokes; the moment it sees a delivery that matches an open order, it calls back to
the origin chain and the spoke releases the deposit to the solver. Across 14 live swaps on the current contracts the
solver was repaid a median of 3.3 s after delivering (2.0 s for Base → Unichain), measured end to end on one clock.

The reactive contract does the real work: it is the only thing that can release escrow, and it runs a state machine
per order that matches events across two chains by an id committing to every order field, buffers fills that reach it
before their order, ignores duplicates and logs from unknown contracts, decides refunds after the deadline plus a grace
period (never if a fill was seen), and re-sends lost callbacks on request.

The web app reads everything from the contracts (no backend): swap in either direction, watch the four steps land with
split times and transaction links, browse every order, deliver an order yourself if no solver is online, request a
refund, or ask the hub to resend a repayment. Tested with 29 Foundry tests and end-to-end browser runs against the live
testnets covering both directions, self-delivery, and both refund paths.

## Deployed contracts (all verified on Sourcify)

| Contract | Network | Address |
|---|---|---|
| SnapfillHub (reactive contract) | Reactive Lasna (5318007) | `0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748` |
| SnapfillSpoke | Base Sepolia (84532) | `0x42e9C7BcDe869011c486B34Cb4b4072a6DE3ccb2` |
| SnapfillSpoke | Unichain Sepolia (1301) | `0x42e9C7BcDe869011c486B34Cb4b4072a6DE3ccb2` |
| TestToken (tUSD) | Base Sepolia | `0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748` |
| TestToken (tUSD) | Unichain Sepolia | `0x67Ee9D6E16166580C37BD8C2F2A0d06B9C3a8748` |

## Transaction hashes: the full loop, origin event to callback

**Base → Unichain** (solver repaid 3.3 s after delivering)

1. Deposit locked, `Opened` on Base Sepolia:
   [0x8bb5a2d9e82fbd0cc246a8f388f3e25bb154398de8f755023280e0adec5041b0](https://sepolia.basescan.org/tx/0x8bb5a2d9e82fbd0cc246a8f388f3e25bb154398de8f755023280e0adec5041b0)
2. Solver delivers, `Filled` on Unichain Sepolia (the origin event of the settlement):
   [0xf8698144e29022c1e871b64c4f044c883e325f2417e968ce5a43ef3917782341](https://sepolia.uniscan.xyz/tx/0xf8698144e29022c1e871b64c4f044c883e325f2417e968ce5a43ef3917782341)
3. Reactive transaction on Lasna, the hub requests the callback:
   [0xe8805e7ca9ded843060d61db1e90dbdf900b8f60e32acb013edb9b49fae259d9](https://lasna.reactscan.net/tx/0xe8805e7ca9ded843060d61db1e90dbdf900b8f60e32acb013edb9b49fae259d9)
4. Callback on Base Sepolia, `settle` releases the deposit to the solver:
   [0x64338dfd3813263a6857d0b972b40f7d0e630637bc690ac5aab3693f4022d77c](https://sepolia.basescan.org/tx/0x64338dfd3813263a6857d0b972b40f7d0e630637bc690ac5aab3693f4022d77c)

**Unichain → Base** (solver repaid 4.1 s after delivering)

1. Deposit locked on Unichain Sepolia:
   [0xab0699ca408b0dfe88aa51015194c3501811c5f8723dd821ca826428848b84d5](https://sepolia.uniscan.xyz/tx/0xab0699ca408b0dfe88aa51015194c3501811c5f8723dd821ca826428848b84d5)
2. Solver delivers on Base Sepolia:
   [0xb55e3f90b3cf54049195af99286decb5ac7801538af4cad30c9704bb3a764096](https://sepolia.basescan.org/tx/0xb55e3f90b3cf54049195af99286decb5ac7801538af4cad30c9704bb3a764096)
3. Reactive transaction on Lasna:
   [0x13572cb71c77f15cfbcc9fd96ac5f29f77a801a73e74ec34a821f00933a3d47a](https://lasna.reactscan.net/tx/0x13572cb71c77f15cfbcc9fd96ac5f29f77a801a73e74ec34a821f00933a3d47a)
4. Callback on Unichain Sepolia releases the deposit:
   [0x9907c4b3847776e4600d56cd3d3fdb9b5ff1a0025553b29bad7d67e669a50195](https://sepolia.uniscan.xyz/tx/0x9907c4b3847776e4600d56cd3d3fdb9b5ff1a0025553b29bad7d67e669a50195)

**Refund of an unfilled order** (deadline passed, no solver)

1. Deposit locked on Base Sepolia:
   [0xcc2fe9a12f91aec56fd97c63abc0aae68a52f05f09364ec2a34a165a93a2e98b](https://sepolia.basescan.org/tx/0xcc2fe9a12f91aec56fd97c63abc0aae68a52f05f09364ec2a34a165a93a2e98b)
2. Refund requested after deadline + grace, `ResolutionRequested` on Base Sepolia:
   [0x37e8c8420358abfc71cb654174ef501a9875c9058aaae125a503571dc56ffd51](https://sepolia.basescan.org/tx/0x37e8c8420358abfc71cb654174ef501a9875c9058aaae125a503571dc56ffd51)
3. Reactive transaction on Lasna, the hub checks the deadline and that no fill was seen, then requests the refund:
   [0x9ec6e5c3283084c83ef465c7ae1f0c84696b78a8eb957cca3f00cfe7a0531be7](https://lasna.reactscan.net/tx/0x9ec6e5c3283084c83ef465c7ae1f0c84696b78a8eb957cca3f00cfe7a0531be7)
4. Callback on Base Sepolia returns the deposit:
   [0xee8b7fc88eb0f6063c9423bc816d2662990cc86fe0e0b128e94ab0273e9bf740](https://sepolia.basescan.org/tx/0xee8b7fc88eb0f6063c9423bc816d2662990cc86fe0e0b128e94ab0273e9bf740)

Every other swap's transactions are in docs/LATENCY.md.

## Built with

Solidity 0.8.29, reactive-lib-omni, Foundry; TypeScript, viem, React, Vite; GitHub Actions and Pages.
