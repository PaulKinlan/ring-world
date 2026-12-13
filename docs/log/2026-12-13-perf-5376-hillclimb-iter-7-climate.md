# Perf Auto-Research Hill-Climbing Iteration 7 — `packages/worldgen/src/climate` (Design 64 + Design 70 3-Way Evaluation)

- **Date:** 2026-12-13
- **Tool / Model:** Antigravity (`gemini` subagent — `climate-hillclimb`)
- **Branch:** `antigravity/perf-5376-hillclimb-iter-7-climate` (from `origin/main` `a41505da4`)
- **Tracking issue:** `Refs #5376` (Design 64 CPU & Fixed-Width `v128` SIMD Auto-Research + Design 70 3-Way Evaluation)
- **Disjoint scope owned:** `packages/worldgen/src/climate/**` (excluding `.bench.ts`) + `docs/log/2026-12-13-perf-5376-hillclimb-iter-7-climate.md`

---

## 1. Goal & Baseline Audit

`packages/worldgen/src/climate/**` builds the per-ring coarse height + cyclic moisture + blurred rainfall grid (`ringClimate`, up to `1024 × 25` cells) and evaluates per-point climate (`climateInto`) tens to hundreds of thousands of times per ring across terrain, water, biome, and overview generation.

Baseline audit of `origin/main` (`a41505da4`) against Design 64 + Design 70 guardrails:

| Dimension | Baseline (`origin/main`) | After Iteration 7 (`H5-final`) | Delta |
| --- | --- | --- | --- |
| Compiled `.wasm` size | `3,980 B` (`<= 4,096 B`) | `4,092 B` (`<= 4,096 B`) | `+112 B` (sync-compile safe) |
| External WASM imports | `1` (`env.dexp`) | **`0`** (inlined `0-ULP` fdlibm `dexp`) | **`-1` (clears import violation)** |
| Linear memory pages | `9` unbounded (`576 KiB/thread`) | **`4 / 4` bounded (`256 KiB/thread`)** | **`-55.6%` RAM** |
| Resident RAM — Desktop (`6` threads) | `3.38 MiB` | **`1.50 MiB`** | **`-1.88 MiB`** |
| Resident RAM — Mobile (`3` threads) | `1.69 MiB` | **`0.75 MiB`** | **`-0.94 MiB`** |
| Base64 decode path | Eager `atob` loop | Lazy `atob`-free (`Uint8Array.fromBase64` + LUT) | **`10.4×` faster decode** |
| Cold WASM lifecycle (fresh V8 isolate) | `307.8 µs` (`124.4 + 133.8 + 49.6 µs`) | **`206.0 µs`** (`12.0 + 151.0 + 43.1 µs`) | **`-33.1%` cold startup** |
| SIMD instruction set | Scalar only (`0` SIMD ops) | **Fixed-Width `v128` SIMD (`17` ops; `0` Relaxed SIMD)** | IEEE-754 portable |
| Determinism parity | Baseline reference | **`0-ULP Object.is` PASS** (5 presets + 5 custom + 26 generators + `golden/1-dev/climate.json`) | Bit-exact |

---

## 2. Experimental Methodology

- **Paired interleaving:** True in-process `ABBAABBA` × `2` cycles (`8` matched pairs per metric) using `buildInterleavedSchedule('ABBAABBA', 2)` and `evaluateHillClimbGate` (`minImprovementPct = 2.0`, `requireNonOverlappingIqr = true`) from `tools/bench/src/auto-research/hillclimb.ts`.
- **Parity gate:** Strict `Object.is` (`0-ULP`, distinguishing `-0`/`+0`/`NaN`) across `heightM`, `rain`, `seaLevelTempC`, `windSign`, and `135` `climateInto` coordinates (including exact rim boundaries `u = ±1`, seam wraps `s < 0` / `s >= 1`, signed zero `-0`, and explicit vs. omitted `groundM`) across all 5 ring presets (`bishop`, `great`, `orbital`, `small`, `tuned`) in both WASM and pure-TS modes plus 5 custom/non-default generators (`mangrove-deltas-v1`, `desert-dunes-v1`, `glacial-icecap-v1`, `bioluminescent-fjords-v1`, `oneill-banded-v1`).
- **Fresh-process cold timing:** Cold decode, `WebAssembly.Module` compilation, and `WebAssembly.Instance` instantiation measured as the median of 7 freshly spawned Node.js (`v26.8.2`) processes to prevent V8 in-isolate Wasm module cache hits.
- **Cold JS ESM parse:** Measured via `new vm.SourceTextModule(...)` across 20 runs on Vite-transpiled ESM output.

---

## 3. Hypothesis Ledger (Design 64)

| ID | Stage | Hypothesis | Key Measured Delta (`ABBAABBA`, 8 pairs) | Parity | Verdict |
| --- | --- | --- | --- | --- | --- |
| `H0-calib` | Calibration | Untouched A vs. A control run across all 12 metrics | All 12 within `±1.7%`; `0/12` false keeps; `iqrSep=false` on all 12 | `0-ULP` PASS | **Calibrated** |
| `H1-algo-ts-first` | Stage 0 (`ALGO_TS_FIRST`) | New pure-TS `ts-fast.ts`: hoist `evalBuilderRowTerms` + `evalRimScale` per row, octave-outer separable column hash/quintic weights, `(hx0, hx1)` cell dedup, row-major outward across-march, fused bilinear + 2-octave `fbm2` in `sampleClimateTsFast`, fast `climates.get(ctx)` + `sampleClimateWasmTrusted` wrapper | `grid-great-ts` `-89.47%` (`12.63 -> 1.33 ms`, `8/8`); `grid-small-ts` `-90.25%`; `grid-bishop-ts` `-85.67%`; `sample50k-noG-ts` `-64.46%` (`24.71 -> 8.78 ms`, `8/8`); `sample50k-noG-wasm` `-26.16%` (`6.46 -> 4.77 ms`, `8/8`) | `0-ULP` PASS | **KEEP** |
| `H2-scalar-0imp-4pg` | Stage 2 (Scalar WASM + Residency) | Inline exact fdlibm `dexp` (`0` imports, dropping `env.dexp`), alias `BUF_SUM` over `MEM_HEIGHT+MEM_RAIN`, replace `102.4 KiB` `MEM_TMP` with two `4 KiB` ping-pong row buffers (`blurRowsInPlace`), row-major outward march, shrink memory `9/unb -> 4/4` bounded pages, lazy `atob`-free base64 decode (`3,850 B`) | `grid-great-wasm` `-8.74%` (`1.061 -> 0.968 ms`, `8/8`); `grid-small-wasm` `-19.79%`; `grid-bishop-wasm` `-30.52%`; `sample50k-noG-wasm` `-27.47%` (`5.193 -> 3.766 ms`, `8/8`); RAM `-55.6%` | `0-ULP` PASS | **KEEP** (stepping stone) |
| `H3-v128-simd` | Stage 2 (Full `v128` SIMD) | Fixed-Width `v128` SIMD (`i32x4` 4-corner xxHash32 + `v128.load64_splat`/`v128.load64_lane` + `f64x2` dot/lerp) in both `fillHeightGrid` (with `(y0, y1)` `ROW_GOFF` cache) and single-point `evalClimateSample` (`4,092 B`) | `grid-great-wasm` jumped to `-33.46%` (`1.063 -> 0.707 ms`, `fillHeightGrid` halved `0.557 -> 0.286 ms`), **but** `sample50k-noG-wasm` regressed vs. `H2` (`3.766 -> 4.109 ms`) due to ARM64 GPR↔NEON lane-transfer overhead on single-point calls, and dropping the `k=±1` fast branch in `$dexp` slowed `marchAndBlurGrid` (`0.376 -> 0.476 ms`) | `0-ULP` PASS | **PARTIAL REVERT -> `H3b`** |
| `H4-v128-dexp-x2` | Stage 2 (`f64x2` Batched `dexp`) | Empirical `dexp` bucket profile showed `70.9%–83.4%` of orographic calls have `k=0` and `16.6%–29.1%` have `k=-1`; test 2-wide `f64x2` batched `dexp` queues inside `marchRowAt`/`marchAcrossOutward` | Compiled binary size **`4,889 B`** (`+793 B` over `4,096 B` synchronous cap) | N/A (guardrail) | **REVERT-GUARDRAIL** |
| `H3b-hybrid-v128-scalar` | Stage 2/3 (Hybrid `v128` + Scalar) | Keep Fixed-Width `v128` SIMD (`i32x4` + `f64x2`) in `fillHeightGrid` (`0.245 ms`), restore pure scalar `$gradOctave` in single-point `evalClimateSample` (`44.1 ns` kernel), and restore `k=±1` fast branch in inlined `$dexp` (`marchAndBlurGrid` `0.379 ms`; **`4,092 B <= 4,096 B`**) | `grid-great-wasm` `-42.25%` (`1.045 -> 0.603 ms`, `8/8`); `grid-small-wasm` `-32.92%`; `grid-bishop-wasm` `-29.90%`; `sample50k-noG-wasm` `-23.13%` (`5.079 -> 3.904 ms`, `8/8`) | `0-ULP` PASS | **KEEP** |
| `H5-final` | Stage 0 + Wrapper Polish | Add row-coherent `(y0, y1)` `Uint8Array` gradient-index cache + hoisted `oct === 0` loop + native `Math.min`/`Math.max` inlined `clamp`/`smoothstep` in `ts-fast.ts`; deduplicate validation in `climateInto` (`climate.ts` `595` lines `< 600`) | `grid-great-ts` **`-88.92%`** (`11.61 -> 1.29 ms`, `8/8`); `sample50k-noG-ts` **`-72.69%`** (`21.25 -> 5.80 ms`, `8/8`); `grid-great-wasm` **`-41.32%`** (`1.049 -> 0.616 ms`, `8/8`); `sample50k-noG-wasm` **`-26.35%`** (`5.200 -> 3.830 ms`, `8/8`) | `0-ULP` PASS | **KEEP (FINAL)** |

---

## 4. Final 3-Way Comparison Table (`H5-final` vs. `origin/main`)

### 4.1 Paired `ABBAABBA` (`8` pairs) vs. `origin/main` Baseline

| Metric | Baseline (`origin/main`) Median `[Q1, Q3]` | Candidate (`H5-final`) Median `[Q1, Q3]` | Delta | Paired Wins | IQR Non-Overlapping | Gate Status |
| --- | --- | --- | --- | --- | --- | --- |
| `grid-great-ts` (`1024×25`, Pure TS) | `11.609 ms` `[11.051, 12.773]` | **`1.287 ms`** `[1.238, 1.724]` | **`-88.92%` (`9.02×`)** | `8/8` | `true` | **`keep`** |
| `grid-small-ts` (`788×25`, Pure TS) | `8.490 ms` `[8.375, 8.923]` | **`0.973 ms`** `[0.963, 1.011]` | **`-88.54%` (`8.73×`)** | `8/8` | `true` | **`keep`** |
| `grid-bishop-ts` (`256×25`, Pure TS) | `2.846 ms` `[2.841, 2.853]` | **`0.419 ms`** `[0.414, 0.421]` | **`-85.26%` (`6.79×`)** | `8/8` | `true` | **`keep`** |
| `grid-great-wasm` (`1024×25`, WASM) | `1.049 ms` `[1.046, 1.055]` | **`0.616 ms`** `[0.613, 0.623]` | **`-41.32%` (`1.70×`)** | `8/8` | `true` | **`keep`** |
| `grid-small-wasm` (`788×25`, WASM) | `0.813 ms` `[0.810, 0.821]` | **`0.541 ms`** `[0.538, 0.548]` | **`-33.45%` (`1.50×`)** | `8/8` | `true` | **`keep`** |
| `grid-bishop-wasm` (`256×25`, WASM) | `0.344 ms` `[0.342, 0.346]` | **`0.238 ms`** `[0.237, 0.247]` | **`-30.64%` (`1.45×`)** | `8/8` | `true` | **`keep`** |
| `grid-mangrove-custom` (`customGen`) | `27.561 ms` `[27.333, 28.144]` | `27.016 ms` `[26.830, 27.433]` | `-1.98%` | `7/8` | `false` | `neutral` (>96% in `mangrove-deltas.ts`) |
| `grid-oneill-optb` (`customGen`) | `11.130 ms` `[11.109, 11.209]` | `11.022 ms` `[10.892, 11.127]` | `-0.97%` | `6/8` | `false` | `neutral` (>90% in `oneill-banded.ts`) |
| `sample50k-noG-ts` (`climateInto ×50k`) | `21.248 ms` `[21.136, 21.532]` (`425.0 ns/op`) | **`5.804 ms`** `[5.647, 5.815]` (**`116.1 ns/op`**) | **`-72.69%` (`3.66×`)** | `8/8` | `true` | **`keep`** |
| `sample50k-withG-ts` (`climateInto ×50k`) | `19.413 ms` `[19.296, 19.648]` (`388.3 ns/op`) | **`5.618 ms`** `[5.604, 5.652]` (**`112.4 ns/op`**) | **`-71.06%` (`3.46×`)** | `8/8` | `true` | **`keep`** |
| `sample50k-noG-wasm` (`climateInto ×50k`) | `5.200 ms` `[5.147, 6.392]` (`104.0 ns/op`) | **`3.830 ms`** `[3.815, 3.872]` (**`76.6 ns/op`**) | **`-26.35%` (`1.36×`)** | `7/8` | `true` | **`keep`** |
| `sample50k-withG-wasm` (`climateInto ×50k`) | `5.109 ms` `[5.101, 5.113]` (`102.2 ns/op`) | **`3.886 ms`** `[3.883, 3.888]` (**`77.7 ns/op`**) | **`-23.93%` (`1.31×`)** | `8/8` | `true` | **`keep`** |

### 4.2 Design 70 Stage-2/3 Head-to-Head Gate (`H5` Fixed-Width `v128` WASM vs. `H5` Stage-0 Pure TS, 20 Warmups, `ABBAABBA × 2`)

| Operation | `H5` Stage-0 Pure TS | `H5` Fixed-Width `v128` WASM | Speedup vs. Stage-0 TS | Speedup vs. `origin/main` TS | Paired Wins / IQR |
| --- | --- | --- | --- | --- | --- |
| `ringClimate(great 1024×25)` | `1.760 ms` `[1.732, 1.840]` | **`0.784 ms`** `[0.757, 0.853]` | **`2.24×` (`-55.46%`)** | **`18.85×`** (ABBA) | `8/8`, `iqrSep=true` |
| `ringClimate(small 788×25)` | `1.021 ms` `[1.000, 1.079]` | **`0.592 ms`** `[0.576, 0.677]` | **`1.73×` (`-42.05%`)** | **`15.69×`** (ABBA) | `8/8`, `iqrSep=true` |
| `ringClimate(bishop 256×25)` | `0.338 ms` `[0.336, 0.339]` | **`0.201 ms`** `[0.198, 0.205]` | **`1.68×` (`-40.56%`)** | **`11.96×`** (ABBA) | `8/8`, `iqrSep=true` |
| `marchAndBlur(1024×25)` (`tryMarchAndBlurClimateWasm`) | `1.097 ms` `[1.069, 1.843]` | **`0.655 ms`** `[0.586, 0.673]` | **`1.68×` (`-40.29%`)** | — | `8/8`, `iqrSep=true` |
| `climateInto ×50k` (`noG`) | `5.680 ms` (`113.6 ns/op`) | **`3.830 ms`** (`76.6 ns/op`) | **`1.48×` (`-32.56%`)** | **`5.55×`** (ABBA) | `8/8`, `iqrSep=true` |
| `climateInto ×50k` (`withG`) | `5.563 ms` (`111.3 ns/op`) | **`3.753 ms`** (`75.1 ns/op`) | **`1.48×` (`-32.54%`)** | **`5.00×`** (ABBA) | `8/8`, `iqrSep=true` |

Standalone warmed WASM kernel breakdown (`1024 × 25` Great Ring):
- `fillHeightGrid` (Fixed-Width `v128` SIMD): **`0.245 ms`** (down from `0.557 ms` scalar, **`2.27×`** faster)
- `marchAndBlurGrid` (inlined `0-ULP` `dexp` + row-major outward march + ping-pong in-place blur): **`0.379 ms`** (down from `0.646 ms`, **`1.70×`** faster)
- `evalClimateSample` (`×50k` direct WASM): **`2.204 ms`** (**`44.1 ns/sample`** kernel; `76.6 ns/sample` end-to-end through `climateInto`)

---

## 5. Design 70 Full-Lifecycle, Cold Parse & Verdict

- **Cold WASM lifecycle (median of 7 fresh Node.js processes — zero V8 module cache reuse):**
  - Decode (`Uint8Array.fromBase64` vs. legacy `atob`): `124.4 µs -> 12.0 µs` (**`10.4×`** faster)
  - `WebAssembly.Module` compile: `133.8 µs -> 151.0 µs`
  - `WebAssembly.Instance` instantiate: `49.6 µs -> 43.1 µs`
  - **Total cold WASM startup:** `307.8 µs -> 206.0 µs` (**`0.206 ms`**, **`-33.1%`**)
- **Cold JS ESM parse (`vm.SourceTextModule`, median of 20 runs):**
  - `src/climate/climate.ts` (`18.4 KiB` JS): `100.8 µs`
  - `src/climate/ts-fast.ts` (`15.2 KiB` JS): `108.8 µs`
  - `src/climate/wasm/index.ts` (`11.1 KiB` JS): `72.1 µs`
  - `src/climate/wasm/bytes.ts` (`5.7 KiB` JS): `18.4 µs`
- **Amortization (`N_amortize` against ALREADY-9×-optimized Stage-0 `H5` Pure TS):**
  - `ringClimate(great)`: saves `0.976 ms/ring` -> **`N_amortize = 0.21` ring builds** (amortizes **4.7× over on the very first build**).
  - `climateInto`: saves `37.0 ns/sample` -> **`N_amortize = 5,571` samples** (a single ring's overview/terrain/water worldgen invokes `climateInto` 100k–500k+ times, saving `3.7–18.5 ms` per ring).
- **Fixed-Width `v128` SIMD Opcode Audit (`0` Relaxed SIMD opcodes):**
  - 17 standard IEEE-754 opcodes used: `f64x2.add`, `f64x2.extract_lane`, `f64x2.mul`, `f64x2.replace_lane`, `f64x2.splat`, `f64x2.sub`, `i32x4.add`, `i32x4.mul`, `i32x4.replace_lane`, `i32x4.shl`, `i32x4.shr_u`, `i32x4.splat`, `v128.load64_lane`, `v128.load64_splat`, `v128.or`, `v128.store`, `v128.xor`.
- **Design 70 Final Verdict: `WASM_SIMD` (`KEEP` — upgraded)**
  - Stage 0 (`ALGO_TS_FIRST`) delivers `8.7×–9.0×` faster pure-TS grid builds and `3.5×–3.7×` faster pure-TS sampling for `workerd` / CSP-restricted runtimes.
  - Even against that optimized pure-TS baseline, the Fixed-Width `v128` zero-import bounded-4pg kernel achieves `2.24×` on Great Ring grid builds (`18.85×` vs. `origin/main` TS), `1.48×` on single-point `climateInto` (`5.55×` vs. `origin/main` TS), cuts resident WASM RAM by `-55.6%` (`3.38 -> 1.50 MiB` desktop / `1.69 -> 0.75 MiB` mobile), removes the last `env.dexp` external import, cuts cold startup `-33.1%`, and maintains strict `0-ULP Object.is` parity.
  - **Future follow-up opportunity (outside current disjoint scope):** Adding a batched `climateBatchInto` API for chunk/overview samplers (`>= 64` points per call) would amortize the `~32 ns` JS↔WASM boundary overhead and let `v128` SIMD accelerate province noise across 2–4 samples at once.

---

## 6. Files Changed & Verification

- **Changed files (strictly within `packages/worldgen/src/climate/**` + log):**
  - `packages/worldgen/src/climate/ts-fast.ts` (new Stage-0 `ALGO_TS_FIRST` pure-TS hot paths)
  - `packages/worldgen/src/climate/climate.ts` (wired Stage-0 helpers, `tryMarchAndBlurClimateWasm`, compact `climateInto` at `595` lines `< 600`)
  - `packages/worldgen/src/climate/wasm/climate-kernel.wat` (Fixed-Width `v128` SIMD `fillHeightGrid`, inlined `0-ULP` `dexp`, `0` imports, `4/4` bounded pages, in-place blur, scalar single-point `evalClimateSample`)
  - `packages/worldgen/src/climate/wasm/climate-kernel.wasm` (`4,092 B`) & `packages/worldgen/src/climate/wasm/bytes.ts` (regenerated via `build.ts`)
  - `packages/worldgen/src/climate/wasm/index.ts` (`atob`-free lazy decode, zero-import instantiation, 4-page offsets, `tryMarchAndBlurClimateWasm`, `sampleClimateWasmTrusted`)
  - `packages/worldgen/src/climate/wasm/wasm.test.ts` (asserts `0` imports, bounded `4/4` pages via `mem.grow(1)` throw, `0-ULP Object.is` parity including `-0`, custom generator & aliasing checks)
  - `docs/log/2026-12-13-perf-5376-hillclimb-iter-7-climate.md` (this log)
- **Checks verified:**
  - `node packages/worldgen/src/climate/wasm/build.ts --check` — PASS (`4,092 B <= 4,096 B`)
  - `pnpm exec biome check packages/worldgen/src/climate/` — PASS (`0` errors, `0` warnings)
  - `pnpm --filter @arcward/worldgen exec vitest run --project node src/climate/` — PASS (`4/4` files, `24/24` tests including `golden.test.ts` and all 26+ built-in generators in `profiles.test.ts`)
  - `TURBO_FORCE=true pnpm check --strict --browser=none` — verified before opening Draft PR (see PR body)
