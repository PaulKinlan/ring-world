# 2026-12-09 — `sim/ecology` & `sim/fauna` defensive guards, WASM bounds & extreme-`ts0` wrap

**Tool / model:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)

## What changed

1. **`packages/sim/src/ecology/{state,wasm/index}.ts`:**
   - Replaced `pos.ts0 * TILE_BASE_M + pos.s` in `resolveNormS()` with component-wise modulo `tiles = C / TILE_BASE_M` wrapping so extreme finite `pos.ts0` (e.g. `1e307`) stays finite and accurate instead of overflowing to `Infinity` and snapping to `sNorm = 0`.
   - Added nullish `world`/`world.flags`/`world.clock`/`world.view`/`options`/`pos`/`positions`/`batchOut`/`grid`/`params` guards across all public entrypoints (`ecologySimEnabled`, `setEcologySimOptions`, `queueEcologyDelta`, `queueEcologyDamage`, `stepEcologySim`, `getEcologyGrid`, `getEcologyTreeOfLife`, `getLocalEcologySample`, `sampleLocalEcologyAt`, `sampleLocalEcologyBatch`, `getEcologyDriverStatus`, `exportEcologySnapshot`, `importEcologySnapshot`, `markSimEcologyGridDirty`), isolating `ensureGrid()` initialization throws cleanly.
   - Guarded `createBatchSampleSummaryOutput(nQueries, speciesCount)` against `NaN`/`Infinity` (avoiding length-`0` arrays and `RangeError`).
   - Hardened `sampleAndSummarizeBatch*` and `stepDispersalAndMetrics*`: sanitized non-finite `(sNorm, uNorm)` coordinates (preventing WASM `i32.trunc_f32_s` traps and `NaN` output poisoning), fixed negative `startCol` modulo drift in `stepDispersalAndMetricsTs` via `floorMod()`, validated typed-array capacities and int32 `align8` scratch bounds (`MAX_WASM_SCRATCH_BYTES`), and wrapped WASM exports in `try/catch` with exact TS fallback.
2. **`packages/sim/src/fauna/{state,steering,wasm/index}.ts`:**
   - Guarded nullish `world`/`world.flags`/`world.view`/`world.clock`/`ring.light`/`catalog`/`buf`/`herds`/`groundCache`/`originPos` and out-of-range `idx` in `writeNormalizedTileS()`.
   - Replaced `pos.ts0 * TILE_BASE_M + pos.s` in `stepFauna()` lighting sample with component-wise `wrappedAbsSM()`, isolated throwing `lightAtInto()`, `placeFaunaCell()`, and custom `Ground.heightAt()` providers, and switched `ds * ds + du * du` checks in `materializeAndCull()` and `triggerFaunaScatter()` to overflow-safe `Math.hypot(ds, du)`.
   - Fixed out-of-bounds `buf.herdIndex[i] >= MAX_HERDS` WASM linear-memory read on the fast `bufHerdIdx.set()` path in `packages/sim/src/fauna/wasm/index.ts`, verified matching creature/herd TypedArray lengths and finite scalar args before entering WASM, and wrapped `stepFaunaSteering()` in `try/catch` with clean TS fallback.
3. **Regression tests (`packages/sim/src/{ecology/ecology.test.ts,fauna/fauna.test.ts}`):**
   - Added unit and WASM/TS parity regression tests covering nullish entrypoints, extreme `ts0 = 1e307` wrapping, `NaN`/`Infinity` batch coordinates, negative `startCol` parity, throwing `Ground` providers, overflow-safe scatter radii, and out-of-bounds `herdIndex` clamping.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`: PASS.
- `./node_modules/.bin/biome check packages/sim/src/ecology packages/sim/src/fauna`: PASS (`0` issues).
- `./node_modules/.bin/vitest run --root packages/sim --project node src/ecology/ecology.test.ts src/ecology/wasm/wasm.test.ts src/fauna/fauna.test.ts src/fauna/wasm/wasm.test.ts`: **4/4 files, 29/29 tests PASS** (`sim-ecology sliced tick = 13.8 us/tick`, `sim-ecology wasm batch(256q) = 0.0630 ms vs ts 0.1245 ms [1.97x]`, `sim-ecology wasm dispersal(1024 cols) = 0.1210 ms vs ts 0.1743 ms [1.44x]`, `sim-fauna-wasm stepCreatures(192) = 0.0767 ms vs ts 0.1039 ms [1.36x]`, `sim-fauna tick = 0.2134 ms`).
