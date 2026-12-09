# 2026-12-09 — Fix #1779: `sim/presence` typed-array bounds, `viewerSNorm`/count overflow & `demo-feed` guards

- **Agent:** Antigravity (Gemini 4 Neon), swarm worker `bank-lip`
- **Issue:** #1779
- **Branch:** `antigravity/fix-1779-sim-presence-guards`

## What changed

1. **`packages/sim/src/presence/cluster.ts`**
   - Guarded `batchAngularOffsetsAndChords()` on `Number.isSafeInteger(n) && n > 0` and `n <= {sNorms, uNorms, outPhiRad, outChordM}.length` (preventing `NaN`/non-integer/OOB `n` from crashing `WebAssembly.Memory.grow`).
   - Added `computeViewerSNorm()` wrapping `viewerPos.ts0` and `viewerPos.s / TILE_BASE_M` via `floorMod(..., tiles)` before summation so extreme `viewerPos.ts0` (`1e308`) never overflows `viewerSNorm` to `NaN`.
   - Capped per-heartbeat `count` and summed counts at `Number.MAX_SAFE_INTEGER` so `compareCombinedIdx` never evaluates `Infinity - Infinity = NaN` in `selectTopKCombined`.
   - Guarded non-finite `deltaPosS()` on `exactPos` in both the WASM pre-pass and TS clustering paths.
2. **`packages/sim/src/presence/demo-feed.ts`**
   - Guarded `typeof spec.seed === 'bigint'` and finite positive `circumferenceM`/`widthM` in `buildDemoHeartbeats()` so partial/degenerate ring specs never throw `TypeError`.
   - Snapshotted `listeners` and broke out of `notify()` on `disposed` so a listener calling `feed.dispose()` prevents subsequent listeners from firing.
   - Validated `hb` object, non-whitespace `sector`, and finite `exactPos` (`isFinitePos`) in `publishHeartbeat()`.
3. **`packages/sim/src/presence/presence.test.ts`**
   - Added regression tests covering all paths (`#1779`).

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `@arcward/sim` `tsc --noEmit` & `biome check .` (`187` files, `0` issues): PASS.
- `@arcward/sim` Node `src/presence/presence.test.ts`: **1/1 file, 7/7 tests PASS** (`clusterPresenceBeacons(256) = 0.0113 ms/call` vs `0.050 ms` budget).
