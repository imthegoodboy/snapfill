# Snapfill latency

Measured live on Base Sepolia, Unichain Sepolia and Reactive Lasna (Omni) by the solver bot (`bot/src/solver.ts`).

**Reactive loop** = from the solver's fill being confirmed on the destination chain to the solver's repayment (`Settled`) being visible on the origin chain: destination event → Reactive hub → callback on the origin chain.

Times are taken from one clock (the bot), polling public RPCs every 300 ms, so they include RPC propagation and polling delay: they are what a solver actually experiences, an upper bound on the protocol latency. Block timestamps are not used for cross-chain differences because the chains' clocks disagree by about a second.

| Route | Orders | Median | p90 | Min | Max | Mean |
|---|---|---|---|---|---|---|
| Base→Unichain | 6 | **2.17 s** | 2.97 s | 1.24 s | 2.98 s | 2.26 s |
| Unichain→Base | 6 | **3.46 s** | 4.38 s | 3.35 s | 4.62 s | 3.91 s |
| **All** | 12 | **2.98 s** | 4.19 s | 1.24 s | 4.62 s | 3.09 s |

## Per-hop breakdown (median, bot clock)

| Route | Fill → hub reaction seen | Hub reaction → repayment seen |
|---|---|---|
| Unichain→Base | 2.75 s | 1.23 s |

## Every order: the full loop on-chain

| # | Route | Amount | Opened | Filled | Reactive (Lasna) | Settled | Loop |
|---|---|---|---|---|---|---|---|
| 1 | Base→Unichain | 10 → 9.99 tUSD | [0x9b106744…](https://sepolia.basescan.org/tx/0x9b1067448d8cb7cdc9311e1fdc2f37789455d176a427a5be0cb95ad46c108406) | [0x8ab17916…](https://sepolia.uniscan.xyz/tx/0x8ab17916569d0eadc551d5badf6b98e107e9ecd5eb03454fcc2c0050a6f5eb09) | [0xf358c620…](https://lasna.reactscan.net/tx/0xf358c62063285be7c136084c183ec94219d59ab48af90c9daf37b8128019e756) | [0x70fb79fd…](https://sepolia.basescan.org/tx/0x70fb79fd25e58817fdc5f73496cc41d3dcde25cba27b0de7c0928e4e8516ef41) | 1.24 s |
| 2 | Unichain→Base | 25 → 24.975 tUSD | [0x9917a4aa…](https://sepolia.uniscan.xyz/tx/0x9917a4aa04da8bdf49919d5bd8ecdf64a64d0f04ad3dbf5cc61c8702b9ed6e55) | [0x9f17059a…](https://sepolia.basescan.org/tx/0x9f17059a122b7922b6398121b87653bb807a8b902e17736e6c09c6320d77d96a) | [0xfb4398c4…](https://lasna.reactscan.net/tx/0xfb4398c49a8021300f0c9d8a1e3e987f15932e3165eb01ee6cdbe76a372f45ab) | [0xa92cacbc…](https://sepolia.uniscan.xyz/tx/0xa92cacbc2206f58db8b5f8f628622dbcbfd5981c52f4374362431a8292e394d0) | 4.19 s |
| 3 | Base→Unichain | 20 → 19.98 tUSD | [0x2f5c9b8a…](https://sepolia.basescan.org/tx/0x2f5c9b8a4989565099eaff739ed811e057b1ca67154b682f4e8dbf53b4417fab) | [0x8b18f4d3…](https://sepolia.uniscan.xyz/tx/0x8b18f4d333691337c9c9941621f2d8990df68dcee6e71207be2fedf454659eff) | – | [0x3bc7df08…](https://sepolia.basescan.org/tx/0x3bc7df08c156814829112621057816b0e1c565fa56b6fcfdd59a21e83b416dba) | 2.98 s |
| 4 | Base→Unichain | 20 → 19.98 tUSD | [0xadfa8f68…](https://sepolia.basescan.org/tx/0xadfa8f68867539b3772966a81399fdb3a76d74f2fb1ed2500749e1cf659d3904) | [0xc9d60f24…](https://sepolia.uniscan.xyz/tx/0xc9d60f24b41b055ae1d94ad4b1bdc5878b2dde3ac735bbfb92154883e8b4006c) | – | [0x77af3ab5…](https://sepolia.basescan.org/tx/0x77af3ab502627eb0e9a2b4593fd8597ae7a64d17770e9436e67f280dd041769f) | 2.97 s |
| 5 | Base→Unichain | 20 → 19.98 tUSD | [0x9840e8b3…](https://sepolia.basescan.org/tx/0x9840e8b33863da487842a031054754eaef671ebfc361192987b9dd4e5817918e) | [0x56682a63…](https://sepolia.uniscan.xyz/tx/0x56682a6356eba8825474009ac15f000691e538e9fb9e448d0771d1a22fd7b0db) | – | [0xd232e411…](https://sepolia.basescan.org/tx/0xd232e4112aa2b27432207c2c4cb43ed0315a983a2d1d00f2a879704ec66bf3dd) | 2.19 s |
| 6 | Base→Unichain | 20 → 19.98 tUSD | [0xc3a3dd14…](https://sepolia.basescan.org/tx/0xc3a3dd14c8cbf2e0975bb865c15a7a82a92768029c6c562e63526c15f59e3e49) | [0x3160e016…](https://sepolia.uniscan.xyz/tx/0x3160e016841068193745b6915af0a83a787b60be24c785497a5a17ed788952a1) | – | [0xb1f811b1…](https://sepolia.basescan.org/tx/0xb1f811b1b762b723cb5455a06b01de41e1b2096c22aadceddcb733e55eefd8f3) | 2.02 s |
| 7 | Base→Unichain | 20 → 19.98 tUSD | [0x51abc2b0…](https://sepolia.basescan.org/tx/0x51abc2b066b082941f29c3612b49ffd89593f497cebebff342f82f40b0b25321) | [0xb0a5613f…](https://sepolia.uniscan.xyz/tx/0xb0a5613ff3425b6b116caf89c939289588451e65ad19a570e83f06703dae529b) | [0x5a9d65c1…](https://lasna.reactscan.net/tx/0x5a9d65c1c35a94e27b8d01fd066c8528d0b74b04f12abd72615f359f3ed9a2e4) | [0xb72f3607…](https://sepolia.basescan.org/tx/0xb72f3607884132af9cfb7905b8ee6fbf584b42f821ab58060021933e76ac973e) | 2.17 s |
| 8 | Unichain→Base | 20 → 19.98 tUSD | [0x11aae5f0…](https://sepolia.uniscan.xyz/tx/0x11aae5f09dbe9cd3c39250a8676d31479d43c148e17f88cc02329c80cb161a37) | [0xe28b076f…](https://sepolia.basescan.org/tx/0xe28b076f5c04ec4c1a99ec20fa9b99ca3b3d03fd796316097ae898780cbfa343) | [0x69809384…](https://lasna.reactscan.net/tx/0x69809384503f817648c58a98f2ea05d1034d2aacd4b3ca13c9b6a94bbf665152) | [0x94a3f6ab…](https://sepolia.uniscan.xyz/tx/0x94a3f6aba91151eee32f6e660627630877e1e155d4e2d4d7ebd88e0defe90294) | 3.46 s |
| 9 | Unichain→Base | 20 → 19.98 tUSD | [0x8d85edbe…](https://sepolia.uniscan.xyz/tx/0x8d85edbef9b8cf8f8a9e58f1dbea799aa7ca5795d5a322aa3d17a4fa60a18c9e) | [0x8aaae79c…](https://sepolia.basescan.org/tx/0x8aaae79ca4ca2e324e1f3d78a4fcdbb4f86a75232bdf4d5c0b7e2b7fc678ae26) | [0x6c43f799…](https://lasna.reactscan.net/tx/0x6c43f799423213052ab1304346f8af218a932de7025761e2a2a3cb045e328586) | [0x9e4ae4ba…](https://sepolia.uniscan.xyz/tx/0x9e4ae4ba18f8d4a42d15a8534e8b675bc1305fe72de44d6c2975635fc6dbb182) | 4.62 s |
| 10 | Unichain→Base | 20 → 19.98 tUSD | [0x2c0f3ca2…](https://sepolia.uniscan.xyz/tx/0x2c0f3ca2175bf7170d3fb6eeabe5674199d5cc35f5530f7b84f10d14b2d8db05) | [0xc9abbb9f…](https://sepolia.basescan.org/tx/0xc9abbb9f7735ceeef01fea496237883d1d3a00fe40d80c0e52f87c723a3ab3bd) | [0x4a19cba6…](https://lasna.reactscan.net/tx/0x4a19cba6af884afd067ec074541cf7be1dfd8ca5b85e63b7400b6dc367fd0d7d) | [0x14810c39…](https://sepolia.uniscan.xyz/tx/0x14810c393b79609b6cdd601d508e01bea5b1ba158c0a0d3abb22881967dc73f0) | 4.38 s |
| 11 | Unichain→Base | 20 → 19.98 tUSD | [0xa8555eb7…](https://sepolia.uniscan.xyz/tx/0xa8555eb7f8200159445e4f7f0ebc59ea8e7769e5f6649ef1bd073829f736ce9f) | [0xeeca8c63…](https://sepolia.basescan.org/tx/0xeeca8c635f082293b8d136de85c40ac226ca6ab5fd824cc807f1e28af459fcac) | [0xedbd5fa8…](https://lasna.reactscan.net/tx/0xedbd5fa83c3a2acafb59be726c267a9dc831fd35a104e28b763d6db5f0ad83f7) | [0x3b1b7823…](https://sepolia.uniscan.xyz/tx/0x3b1b78238c49f5f86d6d02ca66400fa49e822b54ae8624898852c4b820d4ec7c) | 3.35 s |
| 12 | Unichain→Base | 20 → 19.98 tUSD | [0x074c3cf5…](https://sepolia.uniscan.xyz/tx/0x074c3cf5c529e626841f0fd8c42e9cd9f640ec9a5d60c917f1ec95d15f7acee8) | [0xb575264b…](https://sepolia.basescan.org/tx/0xb575264b998629321e33c89b4dd13d6276c25732c835a2d1a476578e09d20f8c) | – | [0x4a837a11…](https://sepolia.uniscan.xyz/tx/0x4a837a11e1066b801f0e450fd5c41b2f8598329d0169c1db79e77309fefd773c) | 3.46 s |
