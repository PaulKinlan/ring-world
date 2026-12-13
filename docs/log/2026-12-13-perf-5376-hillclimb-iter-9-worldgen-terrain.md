# Perf Log — Track B CPU & Fixed-Width v128 SIMD Hill-Climbing Iteration #9 (`Refs #5376`, Design 64 / 70)

- **Date:** 2026-12-13
- **Agent:** `[antigravity gemini-4-hydrogen]`
- **Branch:** `antigravity/perf-5376-hillclimb-iter-9-worldgen-terrain` (cut from `origin/main` `1d98bbc73`)
- **Scope:** Strictly inside `packages/worldgen/src/terrain/**` (`tile.ts`, `tile-base-ts.ts`, `local-noise-ts.ts`, `layers.ts`, `ground.ts`, `raycast.ts`, `wasm.test.ts`, `wasm-scalar.test.ts`, `wasm/{shared.ts,runtime.ts,scalar-runtime.ts,terrain-kernel.wat,scalar-kernel.wat,terrain-kernel.wasm,scalar-kernel.wasm,bytes.ts}`), completely disjoint from `climate/`, `fauna/`, `ecology/`, `features/`, `life/`, `overview/`, `water/`, `packages/core/`, and `tools/check/`.

## 1. Baseline Profiling (`origin/main` `1d98bbc73`)

Profiled `packages/worldgen/src/terrain/` in Node (Vite SSR):
- **`generateTile` (L0 `great`, WASM active):** `fillTileBaseHeightsWasm` accounted for `94.4%` (`429 us` of `454 us`), while `gatherRegion` took `1.75 us`, `carveTileGridWasm` `10.49 us`, and `classifyTileMaterialsWasm` `13.20 us`.
- **`generateTileTs` (L0 fallback, Pure TS):** `14.28–17.64 ms/tile`, dominated by `4,489` redundant uncached `evalBaseHeightNormalisedTs` calls across the `67x67` vertex grid.
- **Unbounded WASM memory guard audit:** Both `terrain-kernel.wat` (`(memory 4)`) and `scalar-kernel.wat` (`(memory 1)`) previously omitted explicit `maxPages` upper bounds. Fixed to `(memory (export "mem") 4 4)` and `(memory (export "mem") 1 1)`.

## 2. Design 64 / 70 Three-Way Gate & Invariants

- **Parity:** `0-ULP Object.is` bit-exact across **Arm 0** (Stage-0 Pure JS/TS fallback), **Arm 1** (`origin/main` Scalar WASM), and **Arm 2** (Fixed-Width `v128` SIMD WASM), verified across all presets (`great`, `orbital`, `small`, `tuned`, `bishop`, `smallWrecked`), LODs (`L0`, `L4`, `L6`, `L12`), seams, rim walls, terraced/wrecked borders, `-0.0`, subnormal coordinates, and isolated no-SIMD `WebAssembly.CompileError` fallback simulations.
- **Residency & Opcode Compliance:** Fixed-Width `v128` SIMD (`0xfd 0x00..0xff`) only (**0 Relaxed SIMD** opcodes), `terrain-kernel.wasm = 4,030 B <= 4,096 B` (`mem 4..4` pages, frozen import `['env.dsin']`), `scalar-kernel.wasm = 3,852 B <= 4,096 B` (`mem 1..1` pages, frozen imports `['env.dsin', 'env.dcos']`).
- **LOC Guardrails:** Every new `.ts` file `<= 600` LOC (`tile-base-ts.ts` = `549`, `wasm/shared.ts` = `207`, `local-noise-ts.ts` = `161`); modified `ground.ts` = `768 <= 797` allowlist cap.

## 3. Hypotheses Evaluated (Kept & Reverted)

### Hypothesis `H1-s0` (**KEPT**): Stage-0 Pure JS/TS Optimization (`tile-base-ts.ts`, `local-noise-ts.ts`, `wasm/shared.ts`, `tile.ts`, `layers.ts`, `ground.ts`, `raycast.ts`)
1. Added separable Pure-TS `fillTileBaseHeightsTs` (`tile-base-ts.ts`) with row-coherent `67x8` gradient cache (`prevFyI`/`prevY1I`), horizontal span skip (`hx0`/`hx1`), fused FBM + RIDGED local octave accumulation, and 9-cell `(ix, iy)` Voronoi province cache.
2. Added fused 12-octave gradient-index cache `evalLocalWeightedTs` (`local-noise-ts.ts`) wired into `evalBaseHeightNormalisedTs` when `|uSafe| < 1e9`.
3. Consolidated duplicate xxHash32, `LOCAL_OCTAVE_NORM`, base64 decode, gradient-table setup, and `validateAndWriteRingTables` helpers into `wasm/shared.ts`; fast-pathed in-bounds `floorMod` in `tile.ts`, `ground.ts`, and `raycast.ts`; deferred wet buffer allocation in `tile.ts` until first wet interior sample.

**Stage-0 `ABBAABBA` vs `origin/main` TS (`bench-stage0.ts`, `0-ULP parity: true`):**
- `tile-l0-pristine` (4 tiles): `63.646 -> 14.898 ms` (**`-76.6%`**, `8/8` wins)
- `tile-l0-wrecked` (4 tiles): `60.912 -> 12.374 ms` (**`-79.7%`**, `8/8` wins)
- `tile-l4-mixed` (4 tiles): `46.793 -> 12.585 ms` (**`-73.1%`**, `8/8` wins)
- `tile-l12-coarse` (8 tiles): `20.486 -> 10.171 ms` (**`-50.4%`**, `8/8` wins)
- `scalar-base-height` (2000 queries): `6.406 -> 3.470 ms` (**`-45.8%`**, `8/8` wins)

### Hypothesis `H2-simd` (**KEPT**): Fixed-Width `v128` SIMD `terrain-kernel.wat` (`4,030 B <= 4,096 B`, `(memory 4 4)`)
- Switched lattice gradient storage to 16-byte interleaved `GXY[256]` (`0..4095`).
- Added `d2Sec >= d2Max` fast path in `$evalProvinceBlend`, `v128.store(i32x4.splat 0)` zeroing, eliminated redundant `$wrapPos` calls (`colXBase` wrapped modulo `px`), unified `$mLp` combine tail, and replaced per-point `$accumLocal` scalar hashing/dots with Fixed-Width `v128` SIMD `$accumOctaves` (`i32x4` 4-corner `hashY`, `i8x16.shuffle`, `64 B/col` `ROW_GRADS[67]` row-coherent cache at `244496..248783`, `f64x2` `d0`/`d1`/`ab` vector inner loop, and `(i32.wrap_i64 (i64.trunc_f64_s ...))` overflow safety for `great`/`orbital` large `x` coordinates).

### Hypothesis `H3-prov-tile-fast` (**REVERTED**): Tile-Level Single-Province Fast Path in `terrain-kernel.wat`
- Tested a tile-level single-province bounding branch around `$combineAt`: compiled to `4,276 B` (`> 4,096 B` cap) AND lost `ABBAABBA` (`2.000 -> 2.013 ms`, `+0.6%`, `0/8` wins) because `$evalProvinceBlend` with `d2Sec >= d2Max` was already minimal while extra branching in `$combineAt` hurt. Reverted cleanly.

### Hypothesis `H4-scalar-simd` (**KEPT** after `H4` vs `H2` vs `H4s` vs `H5` matrix): Fixed-Width `v128` SIMD `scalar-kernel.wat` (`3,852 B <= 4,096 B`, `(memory 1 1)`) + Tight JS Guard
Evaluated 4 `scalar-kernel.wat` designs against `origin/main` Scalar WASM (`3,508 B`) in `ABBAABBA` (`10k` probes across `strided`, `walk-3m`, and `walk-98%hit`):
- `H4s` (pure scalar + `d2Sec >= d2Max` + interleaved `GXY`, no `v128`, `3,621 B`): neutral (`+0.8%` strided, `+0.3%` walk-3m, `+0.5%` walk-98%hit).
- `H2` (`32 B` `i00..i11` cache + `v128` `hashY` + `f64x2` dot/lerp, `3,859 B`): `-19.2%` strided (`8/8`), `-7.9%` walk-3m (`8/8`), `-9.1%` walk-98%hit (`8/8`).
- `H5` (`32 B` cache + `v128` `hashY` on miss + scalar dot/lerp, `3,752 B`): `-15.8%` strided (`7/8`), `-9.3%` walk-3m (`8/8`), `-7.0%` walk-98%hit (`7/8`).
- **`H4` (`80 B` `(gx0, gy0, gx1, gy1)` `v128` cache + `v128` 4-corner `hashY` + `f64x2` dot/lerp + `d2Sec >= d2Max`, `3,852 B`):** **Winner across all 3 probe patterns (`8/8` wins each):** `-19.6%` strided (`1.746 -> 1.403 ms`), `-11.8%` walk-3m (`1.330 -> 1.173 ms`), `-12.3%` walk-98%hit (`1.099 -> 0.964 ms`). Tightened `evalBaseHeightScalarWasm` JS coord/integer checks in `scalar-runtime.ts` to eliminate redundant `Number.isInteger`/`Number.isFinite` calls on wrapped calls.

## 4. Final 3-Way `ABBAABBA` Verification (`Stage-0 TS` vs `Scalar WASM` vs `Fixed-Width v128 SIMD WASM`)

Measured via `bench-3way-full.ts` (`ABBAABBA`, 8 pairs, `minImprovementPct = 2.0`, `requireNonOverlappingIqr = true`, `0-ULP` parity verified across all arms):

| Workload | Arm 0: Stage-0 Pure TS | Arm 1: `origin/main` Scalar WASM | Arm 2: Fixed-Width `v128` SIMD WASM | Arm 2 vs Arm 1 (`ABBAABBA`) | Arm 2 vs Arm 0 (`ABBAABBA`) |
| --- | --- | --- | --- | --- | --- |
| `baseHeights L0 great` (8 tiles) | `16.785 ms` (`[16.718, 17.073]`) | `2.924 ms` (`[2.892, 2.986]`) | `2.104 ms` (`[2.068, 2.169]`) | **KEEP `-28.1%`** (`8/8`, `iqr=true`) | **KEEP `-87.7%`** (`8/8`, `iqr=true`) |
| `baseHeights L0 small-wrecked` (8 tiles) | `16.896 ms` (`[16.861, 16.991]`) | `5.058 ms` (`[5.010, 5.204]`) | `2.107 ms` (`[2.057, 2.125]`) | **KEEP `-58.3%`** (`8/8`, `iqr=true`) | **KEEP `-88.0%`** (`8/8`, `iqr=true`) |
| `baseHeights L4 great` (16 tiles) | `27.550 ms` (`[27.335, 27.616]`) | `4.683 ms` (`[4.654, 4.710]`) | `3.493 ms` (`[3.457, 3.534]`) | **KEEP `-25.4%`** (`8/8`, `iqr=true`) | **KEEP `-87.5%`** (`8/8`, `iqr=true`) |
| `baseHeights L12 great` (64 tiles) | `24.578 ms` (`[24.422, 26.275]`) | `4.469 ms` (`[4.435, 4.497]`) | `1.464 ms` (`[1.416, 1.504]`) | **KEEP `-67.2%`** (`8/8`, `iqr=true`) | **KEEP `-94.3%`** (`8/8`, `iqr=true`) |
| `evalBaseHeight strided raw` (10k) | — | `1.637 ms` (`[1.621, 1.795]`) | `1.402 ms` (`[1.362, 1.431]`) | **KEEP `-14.4%`** (`7/8`, `iqr=true`) | — |
| `evalBaseHeight walk raw` (10k) | — | `1.091 ms` (`[1.068, 1.127]`) | `0.964 ms` (`[0.954, 0.992]`) | **KEEP `-11.7%`** (`8/8`, `iqr=true`) | — |
| `evalBaseHeight strided wrapped` (10k) | — | `1.678 ms` (`[1.653, 1.699]`) | `1.621 ms` (`[1.586, 1.669]`) | `REVERT-NEUTRAL -3.4%` (`6/8`) | — |
| `evalBaseHeight walk wrapped` (10k) | — | `1.166 ms` (`[1.160, 1.174]`) | `1.153 ms` (`[1.142, 1.162]`) | `REVERT-NEUTRAL -1.2%` (`7/8`) | — |
| E2E `generateTile L0 great` (8 tiles) | `26.565 ms` (`[26.511, 26.761]`) | — | `2.690 ms` (`[2.597, 2.780]`) | — | **KEEP `-89.9%`** (`8/8`, `iqr=true`) |
| E2E `generateTile L0 small-wrecked` (8 tiles) | `26.943 ms` (`[26.629, 27.020]`) | — | `2.597 ms` (`[2.567, 2.693]`) | — | **KEEP `-90.4%`** (`8/8`, `iqr=true`) |
| E2E `generateTile L4 great` (8 tiles) | `21.107 ms` (`[20.978, 21.222]`) | — | `2.085 ms` (`[2.047, 2.144]`) | — | **KEEP `-90.1%`** (`8/8`, `iqr=true`) |
| E2E `sweepCapsule` (40 queries `great`) | `117.189 ms` (`[116.738, 117.442]`) | — | `35.692 ms` (`[35.624, 35.895]`) | — | **KEEP `-69.5%`** (`8/8`, `iqr=true`) |

Note: Arm 0 (`26.565 ms / 8 = 3.321 ms/tile`) vs `0.264–0.501 ms/tile` `generateTile` WASM `measureBudget` in `wasm.test.ts`:
- `generateTile L0 (great)`: `TS = 2.712 ms`, `WASM = 0.264 ms` (`10.29x` speedup, budget `4 ms`)
- `generateTile L0 (orbital)`: `TS = 3.292 ms`, `WASM = 0.376 ms` (`8.74x` speedup, budget `4 ms`)
- `generateTile L0 (small)`: `TS = 2.705 ms`, `WASM = 0.278 ms` (`9.72x` speedup, budget `4 ms`)
- `generateTile L0 (tuned)`: `TS = 5.090 ms`, `WASM = 0.501 ms` (`10.17x` speedup, budget `4 ms`)
- `heightAt`: `1.865 us` (budget `5 us`), `sweepCapsule`: `0.169 ms`, `raycastGround`: `0.944 ms`, `modelSitesFor`: `0.0088 ms` (budget `1 ms`)

## 5. Checks Run

- `node --experimental-strip-types packages/worldgen/src/terrain/wasm/build.ts --check` — pass (`terrain-kernel.wasm = 4030 B`, `scalar-kernel.wasm = 3852 B`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/terrain/` — `10/10` files, `52/52` tests pass (includes bounded `maxPages`, `0-ULP` edge cases, and isolated no-SIMD `CompileError` fallback verification).
- `pnpm --filter @arcward/tool-check test:node` — `22/22` files, `174/174` tests pass (includes WASM budget, Relaxed-SIMD ban, dead-code, LOC ratchets, and IP-hygiene guards).
- Pending final verification on clean tree: `TURBO_FORCE=true pnpm check --strict --browser=none` (`ZERO` Chromium).
