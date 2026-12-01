# QA and demo video

Everything here runs a real Chromium (Edge by default, or set `BROWSER=/path/to/chrome`) against the **live
testnets**. A test wallet is injected through EIP-6963; its key is read from the repo's `.env` by Node and never enters
the page.

```bash
npm install
npm run shoot -- https://imthegoodboy.github.io/snapfill/ shots    # 5 viewports/themes: console errors, failed or
                                                                    # 4xx requests, CSP violations, horizontal overflow
node e2e.mjs swap base     <url> out      # connect, (approve,) swap, watch all four steps, check the board's tx trail
node e2e.mjs swap unichain <url> out
node e2e.mjs selffill base <url> out      # needs the solver stopped: "Deliver it myself", approve then deliver
node e2e.mjs refund base   <url> out      # needs the solver stopped: 2-minute deadline, then "Request refund"
node e2e.mjs boardrefund base <url> out   # refund an expired order from the order board
```

`video/` produces the demo video: `tts.py` voices `narration.json` with edge-tts, `record.mjs` drives the live site
through a real swap (solver bot running) and records frames, `assemble.py` cuts them with ffmpeg into a 1080p video with
crossfades and the narration placed scene by scene.
