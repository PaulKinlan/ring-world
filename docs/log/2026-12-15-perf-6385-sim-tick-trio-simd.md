# Log: perf(sim) hill-climb 60 Hz stepWorld trio (atlas, thermals, fauna) (#6385)

- **Branch:** `antigravity/perf-6385-sim-tick-trio-simd` (branched from `874ffe392`, merged `origin/main@7d27354b0`)
- **Issue:** `#6385` (Refs `#5376`)
- **PR:** `#6390` (`Closes #6385`)
- **Role:** `[antigravity m4-bundle]`

## What changed

1. **`atlas` (`packages/sim/src/atlas/{state.ts,window-cache.ts,wasm/atlas-kernel.wat,wasm/runtime.ts,wasm/bytes.ts,wasm/atlas-kernel.wasm}`):**
   - Cached `ringKey` across unchanged `(ring, seed, gen, circumferenceM, widthM, ringClass, name)` ticks in `activeAtlas`, eliminating per-tick `JSON.stringify`/`fingerprint64` key derivation (~`21.7 us/tick`).
   - Replaced per-tick `sectorOffsetAt` object allocation while standing with inline `(i, j)` bounds math using cached `rt.sectorSize`, `rt.alongCount`, `rt.maxAbsJ`.
   - Added an `860 m` sliding-window feature cache (`window-cache.ts`: `ATLAS_WINDOW_QUERY_RADIUS_M = 860`, `348 m` refresh hysteresis) for `WORLDGEN_SOURCE` (`rt.source === null`), precomputing `featureRefFor` once per refresh, avoiding per-cell buffer rebuilds when all window features satisfy `sizeM <= 512` and `count <= 512`, and keeping `rt.source !== null` test fakes on exact `512 m` cell queries.
   - Added a reusable `scanOut` result struct on `AtlasRuntime` and stationary empty-scan skip (`lastScanVer`/`lastScanHits === 0` at identical position).
   - Vectorized `scan_arrivals` in `atlas-kernel.wat` with `f64x2` `v128` SIMD 2-wide culling (`sizeM`, vertical band, `|du|`) plus odd scalar tail, and fast-pathed `$delta_pos_s` to bypass Veltkamp `$fmod_pos` when `|arg| < modulus` (`2,178 B <= 4,096 B`, 0-ULP parity preserved).
2. **`thermals` (`packages/sim/src/thermals/{feature-cache.ts,field.ts,terminator.ts,state.ts,system.ts}`):**
   - Widened sliding-window cache (`THERMAL_FEATURE_WINDOW_RADIUS_M = 1024` in `feature-cache.ts`, `THERMAL_FEATURE_SUBQUERY_RADIUS_M = 640`, `THERMAL_CACHE_REFRESH_DIST_M = 250` in `system.ts`), halving `maybeRefreshColumns` frequency on cell-boundary crossings while preserving `390 > 360 m` spire support parity.
   - Cached deterministic `defaultGround` elevation per `(ground, ts0, s, u)` on `ThermalRuntime` (`customGround === null`) and avoided calling `activeWater` when the glider is inactive.
   - Extracted terminator thermal evaluation and per-spec invariant caching (`syncSpecFieldCache`, `evaluateTerminatorThermalCore`) into `thermals/terminator.ts` so `evaluateThermalField` shares precomputed `rho`/`topM`/`gravG`/`omega`/`duskS`/`periodS` cleanly without duplicate recomputation; fast-pathed `writeWrappedPos` when coordinates are already normalized.
3. **`fauna` (`packages/sim/src/fauna/{wasm-residency.ts,local-window.ts,materialize.ts,herd-wasm/runtime.ts,herd-wasm/eco-cache.ts,wasm/index.ts,wasm/layout.ts,steering.ts,state.ts}`):**
   - Extended `FaunaWasmResidency` with opt-in `deferFlush` (`true` inside `stepFauna`) so steady ticks keep both `creatures` (`10` typed arrays) and `herds` (`6` typed arrays + direct resident herd anchor views into `fauna-wasm`) in WASM linear memory without per-tick TypedArray `.set()` copy-outs, flushing automatically on snapshots/calls/reloads/TS fallbacks/eviction.
   - Added an exact boundary-margin guard (`FaunaMaterializeGuard`) updated inside `materializeAndCullWindow` to skip redundant O(creatures + herds) JS scans when player displacement plus `maxEntitySpeedMps * dtS` remains strictly inside the minimum spawn/despawn boundary margin (`0-ULP` parity preserved across `WASM` and `TS`).
   - Added optional reusable `out` target to `selectCenterCellWithHysteresis`, cached unchanged `ecology` per-cell biomass totals (`ecoCellTotalBio`/`damageQ16`) per `(ecology, stepIndex)` and species-table sync in `herd-wasm/eco-cache.ts`, extracted `fauna/wasm/layout.ts` input helpers, and added a zero-motion `playerSpeed = 0` fast-path in `stepFauna`.

## Measurements

### WASM binaries (`--check` verified, strictly `<= 4,096 B`)

- `packages/sim/src/atlas/wasm/atlas-kernel.wasm`: `2,178 B` (was `1,750 B`)
- `packages/sim/src/thermals/wasm/thermals-kernel.wasm`: `2,554 B` (unchanged)
- `packages/sim/src/fauna/wasm/fauna-kernel.wasm`: `4,073 B` (unchanged)
- `packages/sim/src/fauna/herd-wasm/herd-kernel.wasm`: `4,074 B` (unchanged)

### `packages/sim/src/sim-tick.bench.ts` (`pnpm --filter @arcward/sim exec vitest bench --run --project "node (bench)"`)

Baseline (`origin/main@874ffe392`) vs post-final-edit on `presets.great` (`27` auto-discovered systems, `2,000 us` budget):

| Scenario | Metric | Baseline TS | Baseline WASM | After TS | After WASM | WASM Speedup vs Baseline |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `stationary` | Total `p50` (`us/tick`) | `226.79` | `160.08` | `192.31` | **`104.38`** | **`1.53x`** (`-34.8%`) |
| `stationary` | `fauna / atlas / thermals` (WASM) | — | `48.75 / 31.78 / 18.27` (`98.80`) | — | **`39.96 / 4.37 / 11.66`** (**`55.99`**) | **`1.76x`** trio (`-43.3%`) |
| `cruise-60mps` | Total `p50` (`us/tick`) | `195.56` | `112.04` | `159.75` | **`81.98`** | **`1.37x`** (`-26.8%`) |
| `cruise-60mps` | `fauna / atlas / thermals` (WASM) | — | `40.59 / 25.10 / 12.50` (`78.19`) | — | **`42.46 / 2.18 / 9.78`** (**`54.42`**) | **`1.44x`** trio (`-30.4%`) |
| `fast-flight-150mps` | Total `p50` (`us/tick`) | `163.65` | `112.87` | `133.71` | **`81.40`** | **`1.39x`** (`-27.9%`) |
| `fast-flight-150mps` | `fauna / atlas / thermals` (WASM) | — | `47.70 / 28.10 / 12.71` (`88.51`) | — | **`44.18 / 7.16 / 7.71`** (**`59.05`**) | **`1.50x`** trio (`-33.3%`) |
| `cell-boundary-crossing` | Total `p50` (`us/tick`) | `266.81` | `163.50` | `218.15` | **`125.35`** | **`1.30x`** (`-23.3%`) |
| `cell-boundary-crossing` | `fauna / atlas / thermals` (WASM) | — | `71.73 / 42.67 / 60.34` (`174.74`) | — | **`81.62 / 21.83 / 60.46`** (**`163.91`**) | **`1.07x`** trio (`-6.2%`) |

### `packages/sim` Node unit + micro-bench verification (post-final-edit)

- `pnpm --filter @arcward/sim typecheck`: passed (`0` errors)
- `pnpm exec biome check packages/sim/src/atlas packages/sim/src/thermals packages/sim/src/fauna`: `57` files, `0` errors
- `pnpm --filter @arcward/sim test:node`: `120` passed, `1` skipped (`121` files); `920` passed, `1` skipped (`921` tests)
- `src/movement-and-world.bench.ts`: `atlas/scan-512` `ts 6.70 us` vs `wasm 1.18 us` (`5.66x`, cold `0.040 ms`)
