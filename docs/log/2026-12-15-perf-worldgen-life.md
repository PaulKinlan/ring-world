# 2026-12-15 — `perf(worldgen/life)`: `f64x2` SIMD `pass2-noise-v2` Batch Kernel for `terrainVersion: 2` `placePlants` (`#6666`, `Refs #5376`)

- **Role:** `[antigravity wave41-builder]`
- **Issue / Refs:** Closes `#6666`, Refs `#5376`
- **Branch:** `antigravity/perf-worldgen-life`
- **Design 70 Verdict:** **`WAT_KEEP` (Fixed-Width `f64x2` `v128` SIMD, `0` Relaxed SIMD, `N_amortize = 1`)**

## 1. Root Cause & Design 70 Diagnosis

Bare `/` new-ring rolls default to `terrainVersion: 2` (`#5950`), yet `placePlants` (`packages/worldgen/src/life/placement/place.ts`) and `runPass2BatchWasm` (`packages/worldgen/src/life/placement/wasm/pass2-batch/runtime.ts`) bypassed the 2-wide SIMD `pass2-batch` pipeline whenever `terrainVersion === 2` (`#6277`), falling back to scalar pure-TS `evalBaseHeightV2Normalised` (`5x` per Pass-1 survivor for central-difference slope):

- `SMALL_V2` bench tile (`count=104`, `p1Surv=334`): **`4.39 ms`** (`prev V2`) / **`21.13 ms`** (`pure-ts` in `bench:logic`) vs `256 us` on V1.
- Dense V2 forested tiles (`verdant-arch`, `gudu-lilro`, `SMALL_V2 dense`): **`9.73–15.38 ms` per 256 m tile** (`> 99%` spent in scalar TS `fbm2Unchecked` + `smoothRidged2Unchecked` + `evalGradOctavePair`), while `pass2-prep-prov`, `eval_builder`, `pass2-gully`, and `pass2-filter-emit` are already 100% V1/V2-identical.

We also benchmarked an `i32x4` 4-wide SIMD Pass-1 accept-hash scan inside `placement-pass1.wat` (`3,083 -> 3,280 B`), which regressed Pass 1 (`104 -> 114 us`) because forested species have `pMax` around `0.15–0.50` (`~68%` 4-lane hit rate) plus emulated 32-bit vector `rotl`. Per Design 70, that change was reverted immediately.

## 2. Changes (`packages/worldgen/src/life/**` only, `CORE_TOUCHED=0`)

- **Added `packages/worldgen/src/life/placement/wasm/pass2-batch/pass2-noise-v2.wat` + `.wasm`** (`4,001 B <= 4,096 B`, `0` imports, Fixed-Width `f64x2` SIMD `0xfd 0x00..0xff`, `0` Relaxed SIMD opcodes, bounded `(memory (export "mem") 13 13)`, `0` `memory.grow`):
  - Implements bit-exact (`0-ULP` IEEE-754 f64) Terrain-V2 domain warp (`V2_WARP_STRENGTH = 0.24`), octave 0 & 1 `smoothRidged2` (`SMOOTH_RIDGE_K = 0.14`, exact `k^2 = 0.14 * 0.14`), multifractal octave envelope `evalV2OctaveEnvelope`, pre-fine in-place multi-province terracing hook, and unwarped fine octaves `2..11` sharing the generation-tagged `u16` lazy vertex cache (`o = 7..11`) across `center -> dx -> dy`.
- **Added `packages/worldgen/src/life/placement/wasm/pass2-batch/v2-noise.ts`** (`152` LOC):
  - Mutually exclusive lazy on-demand compilation & instantiation of V1 `pass2-noise-dual` (`13` pages) and V2 `pass2-noise-v2` (`13` pages) plus exact `canUsePass2BatchV2` guard matching `terrain/v2.ts:canWarpDirect` across the padded `u +- 1 m` stencil.
- **Updated `packages/worldgen/src/life/placement/wasm/pass2-batch/{build.ts,bytes.ts,kernel-types.ts,runtime.ts}` & `packages/worldgen/src/life/placement/place.ts`**:
  - Wired V2 tiles into `runPass2BatchWasm` with exact in-place multi-province terrace matching (`terrain/v2.ts:237-244`) and unified idle disposal (`disposePass2BatchWasmInstances()`).
- **Updated `packages/worldgen/src/life/placement/wasm/pass2-batch/wasm.test.ts` & `packages/worldgen/src/life/life.bench.ts`**:
  - Added `0-ULP` bit-exact V2 differential parity across all 5 ring classes, named V2 worlds (`amber-hollow`, `verdant-arch`, `gudu-lilro`), Option B V2 cylinder, wrap seams, terraced tiles, multi-chunk `4,096`-tree cap, lazy V1/V2 isolation, idle dispose/re-instantiation, V2 Rule-9 `measureBudget`, and `placePlants-L2-v2` pure-TS vs WASM in `life.bench.ts`.

## 3. Benchmarks & Design 70 Measurements

### 3.1 Official `bench:logic` (`packages/worldgen/src/life/life.bench.ts`)

| Benchmark | Pure-TS p50 (`IQR`) | WASM p50 (`p95`, `IQR`) | Speedup | Overlap | Verdict |
| --- | ---: | ---: | ---: | :---: | :---: |
| `placePlants-L2-v2` (NEW) | `21.13 ms` (`[20640.3, 21750.2]`) | **`400.88 us`** (`484.39 us`, `[394.4, 407.9]`) | **`52.71x`** (`-98.1%`) | `no` | `WASM_WINS` |
| `placePlants-L2` (V1 control) | `5.71 ms` (`[5653.8, 5748.0]`) | **`256.46 us`** (`405.95 us`, `[250.5, 264.5]`) | **`22.27x`** | `no` | `WASM_WINS` |

### 3.2 12-Round Interleaved `ABBAABBA` V2 Production Comparison (`prev V2` vs `pass2-noise-v2`)

| V2 Tile (`256 m`) | Trees | Pure-TS p50 | Prev V2 p50 (`q1`) | New V2 p50 (`q3`, `p95`) | vs Prev V2 | vs Pure-TS | Paired Wins | IQR Disjoint |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |
| `SMALL_V2 bench` | `104` | `6,659 us` | `4,394.0 us` (`4,109.2`) | **`534.1 us`** (`584.5`, `1,067.2`) | **`8.23x`** | **`12.47x`** | `12/12` | `yes` |
| `amber-hollow V2 (0,0)` | `0` | `3,262 us` | `1,962.7 us` (`1,887.2`) | **`282.5 us`** (`377.3`, `425.9`) | **`6.95x`** | **`11.55x`** | `12/12` | `yes` |
| `gudu-lilro V2 (0,0)` | `23` | `1,752 us` | `1,053.4 us` (`1,035.5`) | **`176.8 us`** (`207.4`, `240.0`) | **`5.96x`** | **`9.91x`** | `12/12` | `yes` |
| `verdant-arch V2 (1,0)` | `603` | `11,571 us` | `9,731.1 us` (`9,429.1`) | **`939.1 us`** (`971.4`, `1,010.8`) | **`10.36x`** | **`12.32x`** | `12/12` | `yes` |
| `verdant-arch V2 (0,0)` | `770` | `13,407 us` | `12,818.8 us` (`12,563.8`) | **`1,133.8 us`** (`1,162.6`, `1,187.9`) | **`11.31x`** | **`11.82x`** | `12/12` | `yes` |
| `gudu-lilro V2 (12,-1)` | `314` | `14,275 us` | `13,820.2 us` (`13,467.9`) | **`1,138.5 us`** (`1,174.2`, `21,837.5`) | **`12.14x`** | **`12.54x`** | `11/12` | `yes` |
| `SMALL_V2 dense (33,0)` | `454` | `16,079 us` | `15,384.3 us` (`14,582.0`) | **`1,324.8 us`** (`1,355.5`, `1,588.0`) | **`11.61x`** | **`12.14x`** | `12/12` | `yes` |

### 3.3 Design 70 Lifecycle & Memory Accounting

- **Raw WASM delta:** `+4,001 B` (`pass2-noise-v2.wasm <= 4,096 B`, `0` imports, `0` Relaxed SIMD opcodes)
- **Cold decode + compile + instantiate:** **`0.026 ms` p50** (`0.362 ms` p95), lazy on V2 rings only -> **`N_amortize = 1`** (`148x` payback on tile 1; `0 ms` on V1 rings)
- **Resident linear memory delta:** **`0` pages** on V1 rings (`pass2-noise-v2` never compiled/instantiated); **`0` net extra batch pages** on V2 rings (`51` pages total with 1,000 ms idle disposal, since V1 `pass2-noise-dual`'s `13` pages are never instantiated on V2, plus V2 avoids instantiating the `9`-page `life-pass2-kernel` fallback)

## 4. Verification

- `node --experimental-strip-types packages/worldgen/src/life/placement/wasm/pass2-batch/build.ts --check`: **PASS (`6/6` binaries `<= 4,096 B` matching `bytes.ts`)**
- `ARCWARD_NODE_ONLY=1 pnpm --filter @arcward/worldgen exec vitest run src/life/placement/ src/wasm-idle.test.ts src/wasm-memory-bounds.test.ts`: **PASS (`10/10` files, `49/49` tests, `0-ULP` V2 parity, Rule-9 V2 dense forest `best 0.908 ms/tile` vs `2 ms` budget)**
- `bench:logic -- --filter packages/worldgen/src/life/life.bench.ts`: **PASS (`1/1` suite, `26` tasks, `11` pairs; `placePlants-L2-v2` `52.71x` `WASM_WINS`)**
- Stage-1 off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`, `0` Chromium): **`pnpm check passed on b1d829a52 in 94 s`** (`24/24` repo checks in `5.5 s`, `17/17` affected tasks: `@arcward/worldgen:test:node` `180 passed | 1 skipped (181)` / `1,016 passed | 1 skipped (1,017)`, `@arcward/sim:test:node` `120 passed | 1 skipped (121)` / `922 passed | 1 skipped (923)`, `@arcward/collector:test:node` `88/88` / `633/633`, `@arcward/web:test:node` `474/474` / `2,895/2,895`, `@arcward/tool-gen-release:test:node` `2/2` / `10/10`, `bundle-budget: passed`).
- Stage-2 full check on merged code commit `4e037c977` (`origin/main@8afc4a025`, `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict`): **`pnpm check passed on 4e037c977 in 36 s`** (`24/24` repo checks in `4.6 s`, `17/17` affected tasks incl. `@arcward/web:test:node` `474/474` / `2,897/2,897`, `bundle-budget: passed`; `@arcward/worldgen:test:browser` **`23/23` files / `34/34` tests in `3.29 s`**, `0` failures, `0` reruns).
