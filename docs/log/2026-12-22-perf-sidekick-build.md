# Sidekick build benchmark (#7204)

Fleet implementer. Added an opt-in browser benchmark in `apps/web/src/sidekick/build-perf/`.
No boot import, network model call, player edits or change to the budgets.

## Run and read

From the repo root run `node apps/web/src/sidekick/build-perf/run.mjs`. This builds the
benchmark and module worker in a temporary directory and runs the paired windows in Chromium
with both flags. It exits nonzero on a budget miss and cleans up the server, browser and build.

For measurements with game telemetry, open the Vite game at `/?flags=sidekick,sidekick-build`,
wait for first frame, keep the page visible and run in DevTools (use the standalone command
if the dev server cannot serve the linked QuickJS Wasm asset, #7506):

```js
await (await import('/src/sidekick/build-perf/index.ts')).runBuildBench()
```

The result is in ms. A failed budget throws with the numbers. With game telemetry enabled,
look in the Perf dashboard histograms for `sidekick.build.bench.{tick,validation,idle,stream,sandbox,cold,run,total}_ms`.
The benchmark feeds individual samples to `obs` before checking budgets, not precomputed
percentiles. No synthetic data uploaded to production from the isolated run below.

## Measurements

Playwright Chromium 159.0.8154.6, headless Linux shared VM, 640×360, isolated page on
localhost (COOP same-origin, COEP require-corp). Built `index.ts` as the Vite 8 production
entry with `root: 'apps/web'`, `configFile: false`, `preserveEntrySignatures: 'strict'`,
assets under `/assets/` and invoked `runBuildBench()` with both flags. Results on 3cb7ce28e.
The standalone runner supplies its separately built layout worker via the sandbox's
`createWorker` option. The game dev page uses the sandbox's own factory; the benchmark does
not register a new production game worker.

| Work | ms | Result |
| --- | ---: | --- |
| 512-part host blueprint validation | 0.405 | <2 |
| Placement tick p95 / max | 0.360 / 0.395 | **Fails** 0.2; #7499 |
| Idle / NDJSON stream / sandbox animation-frame interval p95 | 16.67 / 16.67 / 16.67 | Both deltas 0.00, limit +1 |
| First fresh worker round trip / p95 | 35.100 / 39.325 | includes boot, Wasm, script and validation |
| First adapter cold start / p95 | 0.025 / 0.035 | worker-reported `coldStartMs` |
| QuickJS evaluation p95 | 14.655 | worker-reported `runMs` |

One warmup, then 64 `stepWorld` ticks, eight `placeWorldBuildingPart` calls per tick on
flat ground, checking 512 live walls (8×8×8). This isolates the actual placement and
instance-buffer work, not drone travel, site preflight or the private queue (#7459).
An earlier isolated run also missed the tick budget (p95 0.700, max 2.530). No optimisation
in this task. The strict limits are in the explicit benchmark; the four Node tests check
flag gating, completion, percentiles and budget boundaries with deterministic inputs.

Measured main-thread frame intervals, not GPU timings. Compared idle to replaying 64 hosted-format
NDJSON chunks, one per frame through the stream parser, validator and mounted job card with
local acknowledgements, and separately to repeated fresh 512-part QuickJS workers for at least
65 frames. Network and inference are excluded. The adapter is created before Wasm loads, so
use the round trip rather than `coldStartMs` alone for latency experienced by the caller.

Also opened the [flagged preview](https://08373154-arcward.kinlan-test.workers.dev/?flags=sidekick,sidekick-build).
SwiftShader lost the device on boot (#7500); injecting the separately built bench via
Playwright routes reached the stream but failed to load the layout worker. No valid live
renderer numbers from that run. Full game measurements on a working adapter remain outstanding.
