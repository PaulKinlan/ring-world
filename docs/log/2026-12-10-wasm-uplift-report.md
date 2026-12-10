# 2026-12-10: WAT/WASM 136-Module Audit, Marginal-Kernel Decomposition & WebAssembly Team Report

**Tool / Model:** `[antigravity gemini-4-neon]` (`scale-specs`)
**Branch:** `antigravity/docs-wasm-uplift-report`
**Base (`origin/main`):** `f5c9aec5b`
**Runtime:** Node `v25.3.0`, V8 `14.1.146.11-node.14`, macOS `arm64` (Apple M4 Pro), `wat2wasm` `1.0.42`

## What was done

1. **Audited all 136 checked-in `.wat`/`.wasm` modules on `origin/main@f5c9aec5b`:**
   - Total footprint: `390,261 B` (`381.1 KiB`) raw, `207.5 KiB` individually gzipped, `151.6 KiB` concatenated gzip; `136/136 <= 4,096 B` (`min=230 B`, `p50=3,032 B`, `p90=4,052 B`, `max=4,093 B`).
   - Synchronous compilation of all `136` modules via `new WebAssembly.Module()`: `7.81 ms` total (`0.057 ms/module`).
   - Import classification: `126` zero-import, `2` sibling WASM-to-WASM (`detmath-trig`, `noise-tile`), `8` `worldgen` `env.dsin`/`dcos`/`dexp` imports.
   - SIMD adoption: only `4/136` (`2.9%`) use `v128` (`noise-tile`, `noise-warp`, `atmosphere-hifi/luts-kernel`, `shadows/cascades-kernel`).
   - Memory proliferation: `134/136` modules declare private `WebAssembly.Memory` (`511` initial 64 KiB pages = `31.9 MiB`, `84` unbounded without a `max` cap).
2. **Decomposed all five marginal (`0.64x–1.3x`) kernels live on V8 14.1 and verified three `.wat` optimization prototypes:**
   - **`worldgen/volume` (`ray60`/`rayUnt40`):** Uncovered WASM-vs-WASM fallback illusion (`evalBaseHeightNormalised` -> `terrain/scalar-kernel.wasm`) + `353.6` JS-to-WASM calls/ray + JS `carvePoint` (`46%`). Compiled `volume-ray-march.wasm` (`915 B`, `0.00e+0` parity across 40 rays) -> **`13.09x`** vs true pure TS (`1.45x` vs `evalBaseHeightWasm` wrapper).
   - **`worldgen/fauna` (`placeFaunaCell`):** Same WASM-vs-WASM illusion (`7.31x–9.96x` vs pure TS on base heights), plus `5.71 us` (`26.6%`) JS marshaling in `fillFaunaWasmTriplet`, speculative wasted ocean/water slope triplets (`0.81x` end-to-end vs `scalar-kernel.wasm`), and `35.22 us` (`61%`) unported JS `carvePoint`.
   - **`worldgen/water` (`water-ground-kernel.wasm`):** Confirmed **`15.13x`** standalone on `64×64` grids vs pure TS (`0.509 ms` vs `7.694 ms`); verified live that `flood-kernel.wasm` (`#2335`) & `fine-kernel.wasm` already resolved the earlier Amdahl's Law bottleneck (`buildTree` `2.56x–3.59x`, `buildSubLattice` `30.27x`).
   - **`sim/presence` (`presence-kernel.wasm`):** Confirmed `clusterPresenceBeacons(1024)` (`0.82x`) is `97.5%` JS `Map`/string/sort work with 8–10 `.subarray().set()` marshaling passes. Compiled `f64x2` `v128` SIMD prototype (`presence-simd.wat`, `714 B`, `5.97e-16` max rel err) -> **`4.82 us`** zero-copy (**`1.77x`** vs scalar WASM `8.53 us`, **`6.73x`** vs median TS `32.43 us`).
   - **`sim/fauna` (`fauna-kernel.wasm`):** Interleaved ABBA measured `1.49x` median / `1.23x` quiet-core min (`89.51 us` vs `132.95 us`), split `75.8%` scalar pointer-chasing `f64` boid kernel (`67.88 us`) vs `24.2%` unported JS tail (`21.63 us`, including redundant `floorMod` + `Math.atan2` + gait).
   - **Real live bug found in `packages/worldgen/src/climate/wasm/index.ts:160`:** Fails to prime `dexp(0)` before `new WebAssembly.Instance(mod, { env: { dexp } })`, pinning `env.dexp` permanently to `lazyDexp`'s JS closure (`12.88 ns/call` vs `4.17 ns/call` primed WASM-to-WASM vs `3.15 ns/call` inlined WAT). Priming `dexp(0)` speeds up `climate-kernel.wasm` `marchAndBlurGrid(256×128)` by **`1.33x`** (`0.825 ms -> 0.622 ms`).
3. **Authored publication-grade report:** `docs/perf/2026-12-10-wat-wasm-uplift-and-marginal-kernels.md`.

## Verification

- `node tools/check/src/cli.ts`: verified 17/17 PASS on final docs-only branch (`2` new markdown files, `0` code edits).
- `pnpm check`: run locally on final commit before pushing.
