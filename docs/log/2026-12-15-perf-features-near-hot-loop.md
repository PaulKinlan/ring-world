# 2026-12-15 — Optimize `featuresNear` warm/cold and `sectorFeatures` hot loops (`#6566`)

- **Issue:** `#6566` (`Refs #5374`, `Refs #5376`, `found,perf,size-M`)
- **PR:** `#6567` (branch `antigravity/perf-features-near-hot-loop`, base `origin/main@a544d1a3d`)
- **Role:** `[antigravity m4-bundle]`

## Summary of changes

All edits stay strictly inside `packages/worldgen/src/features/**` and this log file (`0` new `.wasm` files).

1. **Block-indexed walking cache & exact-query LRU** ([`walk-cache.ts`](../../packages/worldgen/src/features/walk-cache.ts), [`walking.ts`](../../packages/worldgen/src/features/walking.ts)):
   - Replaced the flat per-cell `Map` LRU (which churned `~6,100` `delete`/`set` mutations per call at `r = 8,000 m` once `3,061 > 2,048` and thrashed at `r >= 9.5 km`) with a bounded `16 × 16` (`4,096 m × 4,096 m`) `WalkBlock` cache (`WALK_BLOCK_LIMIT = 128`, `32,768` cells max, oldest-`lastUsed` eviction, zero `Map` mutation on hit).
   - Each block packs its 256-bit populated mask into `Uint32Array(8)` (2 rows per word). `scanWalkBlocksNoWrap` checks partial boundary blocks 16 cells at a time using `needMask & ~haveMask` (with exact IEEE-754 endpoint trimming) and uses `Math.floor(x / 16)` rather than `>> 4` so Great-ring indices `> 2^31` stay exact. Matching entries are emitted immediately per block so queries spanning `> 128` blocks cannot drop evicted blocks.
   - Each block stores only dense non-null features (`entries`) with cached `absS`, lazily sorted by `(score desc, id asc)` so `results.sort(compareFeaturesByScore)` merges pre-sorted runs.
   - Added a 4-entry exact-query LRU (`lookupQueryCache` / `storeQueryCache`) keyed by `(absPos, u, radiusM, C, widthM, halfWidthM, tilesAround0, waterLevelM)`, returning `.slice()` copies so caller mutations cannot corrupt cached arrays.
   - Hoisted `compareFeaturesByScore` and reused module-level `secIScratch` `Set<number>` in `featuresNear`.

2. **WAT probe kernel early-reject & 7-lane output** ([`features-probe-kernel.wat`](../../packages/worldgen/src/features/wasm/features-probe-kernel.wat), [`runtime.ts`](../../packages/worldgen/src/features/wasm/runtime.ts)):
   - Hoisted immutable `$F0` (`0.0`) and `$F1` (`1.0`) globals, removed unused `(local $C f64)`, and tightened `$isBaseWalkable` (`abs(dhds) > 0.88`, `0.7744` exact IEEE-754 `0.88 * 0.88`).
   - Added exact octave-0/2/5 early-reject inside `$evalBaseAt` gated on `(mut f64) $rejectH` (reset to `-inf` immediately after each call) for non-terraced points with `macroH - amp <= $rejectH`. Since each Perlin/ridged octave has `|n| <= 1` and `(0.54^k - 0.54^12) / (1 - 0.54^12) < 0.54^k` (`0.2916 < 0.292`, `0.0459 < 0.046`), and partial sums for `k <= 5` never exceed `lNorm ≈ 2.1726`, returning the conservative upper bound `<= $rejectH` is 0-ULP exact for walkability while skipping `5..11` octaves on `658 / 773` (`85%`) mid-sea candidates on `0x2026_5637n`.
   - For `radiusM === 0` (single-point probe), `snapFindBaseCandidate` caps `$rejectH` at `min(minH, -140.0)` so `OUT_F64[2]` preserves exact center height above `DEEP_SEA_SKIP_M` while still early-rejecting deep abyss, and exits immediately after `k = 0`.
   - When a candidate passes `$isBaseWalkable`, writes `(cs, cu, h, dhds, dhdu, amp, ridgeW)` (sampled from center before the 4 slope neighbors) to `OUT_F64[0..6]`.
   - Added a zero-allocation `lastCtx` + scalar-field fast path (`sf[0], sf[2], sf[11], sf[12], sf[13]`) in `ensureProbeScalars` (clearing `rt.lastCtx = null` before `populateRingTables` to prevent aliasing on failed loads).
   - Binary size (rebuilt via `node packages/worldgen/src/features/wasm/build.ts`): **`4,075 B` -> `4,040 B`** (`-35 B`, limit `4,096 B`, 1 memory page `(1 1)`).
   - **Note on `bisectShoreBase`:** The original line-12 WAT comment referenced `bisectShoreBase`, which did not exist as a function or export in `features-probe-kernel.wat`. The stale comment was updated; `sector.ts` continues using `baseHeightAtAbs` (now benefiting from the `ensureProbeScalars` fast path).

3. **Carve-free WASM reuse in walk probing** ([`walk-probe.ts`](../../packages/worldgen/src/features/walk-probe.ts), [`walking.ts`](../../packages/worldgen/src/features/walking.ts)):
   - Profiling `0x2026_9999n` showed `99.5%` (`2,985 / 3,001`) of cells have no river or lake overlap and only `2.1%` (`63 / 3,001`) have non-zero carve, while `89.5%` sit in province cells with `gullyDir !== 255`.
   - Added conservative `isBoxRiverLakeFree` (checks CSR `bucketStart` and `lakeNear`, returning `false` on fine grids or seam wraps) and `isStencilCarveFree` (checks `isBoxRiverLakeFree` plus `gullyDepth` at `(s, u)` and its 4 `±0.5 m` neighbors).
   - When `isStencilCarveFree` holds, both `probeStandableInSet` (via `radiusM = 0`) and `snapToStandableNearInSet` build `StandableProbe` directly from the 7-lane WASM output instead of repeating 5× `evalBaseHeightNormalised` + `carveInSet` + `sampleProvinceInto`.
   - In `walking.ts`, skips `probeAdjacentWaterInSet` when `probe.pos.h > ctx.waterLevelM + 30` and `isBoxRiverLakeFree` holds over `±28 m` (gullies cannot create water surfaces above `ctx.waterLevelM`).

4. **Sector cache fast path & shared `CarveSet`** ([`sector.ts`](../../packages/worldgen/src/features/sector.ts)):
   - Added a zero-allocation `lastRingCacheCtx` + 16-field scalar snapshot fast path in `getCache` (cleared by `clearSectorFeatureCacheForTest`), avoiding repeated `ringFeatureCacheKey` template string allocations.
   - Added a lazily gathered, module-level `sectorCarveSet` (cleared in `finally`, restricted to `customGen === null && !needsFineLattice(ctx)` and spans `<= 32,768 m`, padded by `256 m`) reused across candidate refinement, peak hill-climb, shore adjacency, waterfalls, and fallback snaps.

5. **Benchmarks & parity tests** ([`features.bench.ts`](../../packages/worldgen/src/features/features.bench.ts), [`walk-probe.test.ts`](../../packages/worldgen/src/features/walk-probe.test.ts), [`wasm.test.ts`](../../packages/worldgen/src/features/wasm.test.ts)):
   - Added `featuresNear(warm-shifted) pure-ts` (16 shifted positions bypassing the 4-entry query LRU to track `WalkBlock` honestly), `featuresNear(cold) r=8000` (unique seed per iteration), and `featuresNear(walk-cold) r=8000` (fresh `ringContext(SMALL_SPEC)`) to `features.bench.ts`.
   - Added 0-ULP `Object.is` tests for `snapFindBaseCandidateWasm` 7-lane output (`h, dhds, dhdu, heightAmplitudeM, ridgeWeight`) and `radiusM = 0` across all 5 ring presets, plus tests for `WalkBlock` exact repeat, caller mutation safety, 10 shifted positions, seam-wrap double pass, `0x2026_9999n` 120-point in-set & full `featuresNear` WASM vs TS parity, `WALK_BLOCK_LIMIT` eviction cap, and `clearSectorFeatureCacheForTest` `lastCtx` invalidation.

## Measurements (Apple Silicon, Node v26.8.2)

### `bench:logic` (`--filter features,life`, `7/7` suites, `95/95` tasks, `0` failures, `parityOk: true`)

Baseline from `origin/main@1e5e91e1e` (`a544d1a3d` only changed `apps/web` audio).

| Benchmark | Base p50 | After p50 | After p95 | Speedup |
| --- | ---: | ---: | ---: | ---: |
| `featuresNear(warm)` (`r=8000`, `0x2026_5637n`) | `501.96 µs` | `0.29 µs` | `0.44 µs` | `1,719×` (`69×` under `20 µs` budget) |
| `featuresNear(warm-shifted)` (`r=8000`, 16 pos, `NEW`) | — | `80.83 µs` | `101.94 µs` | `6.21×` vs `501.96 µs` |
| `featuresNear(walk-cold) r=8000` (fresh ctx, `NEW`) | — | `21.68 ms` | `38.38 ms` | `NEW` (includes `~9 ms` `provinceCarve`) |
| `featuresNear(cold) r=8000` (unique seed, `NEW`) | — | `64.51 ms` | `71.76 ms` | `NEW` |
| `sectorFeatures(new) grid-wasm` | `84.17 µs` | `84.27 µs` | `99.81 µs` | `1.00×` |
| `probeWaterfall(prov)` | `2.33 µs` | `2.42 µs` | `2.94 µs` | `0.97×` |
| `journeys: migrate+herd` | `3.54 ms` | `3.50 ms` | `3.76 ms` | `1.01×` |

### Same-machine Vite SSR apples-to-apples (`origin/main@a544d1a3d` vs `d921fc3d4`)

| Metric | `a544d1a3d` | `d921fc3d4` | Speedup |
| --- | ---: | ---: | ---: |
| `featuresNear` warm exact `r=220` (`0x5637`) | `9.36 µs` | `0.16 µs` | `58.5×` |
| `featuresNear` warm exact `r=1000` (`0x5637`) | `15.98 µs` | `0.13 µs` | `122.9×` |
| `featuresNear` warm exact `r=2000` (`0x5637`) | `29.31 µs` | `0.13 µs` | `225.5×` |
| `featuresNear` warm exact `r=4000` (`0x5637`) | `93.58 µs` | `0.10 µs` | `935.8×` |
| `featuresNear` warm exact `r=8000` (`0x5637`) | `330.89 µs` | `0.13 µs` | `2,545×` |
| `featuresNear` warm shifted `r=220` (`0x5637`, 16 pos) | `6.46 µs` | `1.53 µs` | `4.22×` |
| `featuresNear` warm shifted `r=1000` (`0x5637`, 16 pos) | `15.43 µs` | `2.54 µs` | `6.07×` |
| `featuresNear` warm shifted `r=2000` (`0x5637`, 16 pos) | `30.34 µs` | `2.95 µs` | `10.28×` |
| `featuresNear` warm shifted `r=4000` (`0x5637`, 16 pos) | `88.46 µs` | `10.06 µs` | `8.79×` |
| `featuresNear` warm shifted `r=8000` (`0x5637`, 16 pos) | `331.32 µs` | `41.17 µs` | `8.05×` |
| `featuresNear` warm exact `r=8000` (`0x9999`, `2,928` feats) | `759.84 µs` | `1.13 µs` | `672.4×` |
| `featuresNear` warm shifted `r=8000` (`0x9999`, `2,928` feats) | `799.92 µs` | `284.06 µs` | `2.82×` |
| `featuresNear` carve-warm `r=8000` med/7 (`0x5637`) | `22.54 ms` | `16.88 ms` | `1.34×` |
| `featuresNear` carve-warm `r=8000` med/7 (`0x9999`) | `40.55 ms` | `28.43 ms` | `1.43×` |
| `featuresNear` cold `r=8000` avg/5 (`0x8000..8004`) | `57.79 ms` | `50.88 ms` | `1.14×` |
| `sectorFeatures` cold avg/5 (`0x8100..8104`, `(4,0)`) | `17.14 ms` | `16.56 ms` | `1.04×` |
| `sectorFeatures` warm-water med/5 (`0x8100..8104`) | `0.94 ms` | `0.91 ms` | `1.03×` |
| `migrationJourneys` cold avg/10 (`0x8200..8209`) | `73.75 ms` | `71.26 ms` | `1.03×` |

**SHA-256 bit-exact parity (`a544d1a3d` vs `d921fc3d4`, plus WASM vs pure-TS fallback):**

- `5637_s12.5_r8000`: `356:01a2adc3be136a34` (EXACT)
- `9999_s0_r8000`: `2928:4daac78e25a35171` (EXACT)
- `5637_seam_r2000`: `84:95cdca294ee5d0f6` (EXACT)
- `8000_s12.5_r4000`: `496:ecb95c6f10d6c1e6` (EXACT)
- `sec_8100_4_0`: `21:dcaa0724485ae3fe` (EXACT)
- `mj_8200`: `2:0e2e098076e9c0bc` (EXACT)

**Honest note on cold speedup:** `carve-warm` improved `1.34×` (`0x5637`) and `1.43×` (`0x9999`) rather than the initial `2.5–4×` rough estimate. On `0x5637`, octave-5 early-reject already cuts octaves `5..11` on `85%` of mid-sea candidates, leaving `~77,300` 5-octave probe evaluations (plus `provinceCarve` in truly cold runs). On `0x9999`, JS `evalCarvedInSetAt` and `probeAdjacentWaterInSet` are eliminated on `~98%` of cells, leaving the WASM 12-octave FBM/ridged kernel inside `snapFindBaseCandidate` and `evalVistaEye17`/`evalStencil8`. Pushing cold walk-cells further would require either caching `provinceCarve` across `RingContext`s or changing the quadrant spiral / vista kernel (outside this PR's scope).

## File sizes & caps

- `packages/worldgen/src/features/walking.ts`: `541` LOC (cap `600`)
- `packages/worldgen/src/features/walk-cache.ts`: `522` LOC (cap `600`)
- `packages/worldgen/src/features/walk-probe.ts`: `526` LOC (cap `600`)
- `packages/worldgen/src/features/sector.ts`: `834` LOC (cap `876`)
- `packages/worldgen/src/features/wasm/runtime.ts`: `598` LOC (cap `615`)
- `packages/worldgen/src/features/wasm/features-probe-kernel.wasm`: `4,040 B` (cap `4,096 B`, `-35 B` vs `4,075 B`)

## Verification

- `node packages/worldgen/src/features/wasm/build.ts --check`: passed (`features-grid-kernel.wasm=4087B`, `features-probe-kernel.wasm=4040B`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/features/ src/journeys/ src/wasm-idle.test.ts src/wasm-memory-bounds.test.ts`: `10/10` files, `65/65` tests passed.
- `pnpm --filter @arcward/tool-bench run bench:logic -- --filter features,life`: `7/7` suites, `95/95` tasks passed, `parityOk: true`.
- Full Stage-1 (`--browser=none`) and Stage-2 (`pnpm check --strict`) receipts recorded on PR `#6567`.
