# 2026-12-15 — Audio shared WASM SIMD kernel optimization (`#6637`, `Refs #5376`)

## Scope & selection

Profiled `@arcward/sim` and `@arcward/audio` pure-Node benchmark suites on `origin/main@1559ed2cd` to locate the highest-ROI algorithmic / SIMD optimization inside `packages/audio/**` disjoint from active work:

- `packages/audio`'s two slowest AudioWorklet voices on `origin/main` were **`music`** (`20.62 us` per 128-frame quantum, `2.35x` vs TS; `686.2 us` per 4096f) and **`habitat-acoustics`** (`20.32 us` per 128-frame quantum, `2.72x` vs TS).
- `packages/audio`'s single remaining **`JS_WINS_REVERT`** entry across all 38 voices was **`soundscape/reverb`** (`2.62 us` per 128f, `1.60x` vs TS), which shares `fdn-simd-kernel.wat` with `habitat-acoustics`.
- `music` shares `modal-simd-kernel.wat` with five sibling voices (`chimes`, `stings`, `beacon-chimes`, `builders-gate`, `aurora-choir`), so optimizing both shared WAT kernels plus removing per-sample JS post-loops in `habitat-acoustics/engine.ts` and `music/voice.ts` accelerates **8 voices** in one tight, zero-allocation change.

## Changes

### 1. `packages/audio/src/dsp-wasm/fdn-simd/` + `packages/audio/src/habitat-acoustics/engine.ts`
- **`fdn-simd-kernel.wat`** (`1,688 B -> 1,784 B <= 4,096 B`, `0` imports, `2/2` static pages, Fixed-Width `v128` SIMD only):
  - Replaced per-sample `off + (idx << 2)` and `i << 2` delay-line address arithmetic with direct byte pointers `p0..p3`, wrap bounds `end0..end3`, and a byte-stride loop counter `i4`.
  - Pre-splatted loop-invariant `v128` constants outside the sample loop and inlined `$flush4` (eliminating 256 helper calls per 128-frame quantum).
  - Replaced `f64`-promoted scalar `$exp1`-based `$tanh1` with a pure-`f32` Padé `[7/6]` approximation using two angle-doubling steps for `2.5 < |x| < 9.0` and exact `±1.0` saturation for `|x| >= 9.0` (max error `< 3e-7` over `[-12, 12]`, zero `f64` or `i64` conversions).
  - Added **`FDN_I32_MODE = 2`** (dry + wet summed cylinder tail + soft-knee limiter + mono fold + peak tracking directly inside the WASM loop, mirrored in `runFdnSimdTs`).
- **`habitat-acoustics/engine.ts`**:
  - Switched `processBlock` enclosed-cylinder FDN rendering from `FDN_I32_MODE = 1` + per-sample JS dry/wet mix + `softLimitKnee` + `flushDenormal` loop to `FDN_I32_MODE = 2` with typed-array bulk copy (`outL.set(fdn.outL128)` / `outR.set(fdn.outR128)`).

### 2. `packages/audio/src/dsp-wasm/modal-simd/` + `packages/audio/src/music/`
- **`modal-simd-kernel.wat`** (`2,648 B -> 4,000 B <= 4,096 B`, `0` imports, `1/1` static page, Fixed-Width `v128` SIMD only):
  - Pre-splatted loop-invariant `v128` constants outside `$quadLoop`, hoisted `invAtt4 = 1 / f32x4(att4)` in the general loop, inlined `$hsum4`, and used byte-stride loops.
  - Added a fast steady-state coupled-form `v128` phasor path when a quad has no pending delay, finished attack, and fixed frequency (`swp4 === 1.0`):
    - Precomputes `ds = sin(2*pi*inc)` and `d1m = 2 * sin^2(pi*inc)` once per quad and advances `(s, c)` with 4 `f32x4` FMAs/sample instead of calling `$sin4` every sample.
    - Re-anchors `(s, c)` from bit-exact `ph4` every 16 samples (`0` cumulative phase drift across arbitrary block counts, `< 3.9e-6` max error up to 18 kHz).
    - Computes exact 2nd harmonic via `sin(2*theta) = 2 * s1 * c1` (`allOv2`, used by all 14 `music` voices) with zero extra `$sin4` or phasor state.
    - Uses a rotated overtone phasor `(s2, c2)` for arbitrary `ovR`, re-anchoring immediately after any `ph4` wrap when `ovR` is non-integer (`aurora-choir` `1.5`, `beacon-chimes` `partial2Ratio`), plus a rotated shimmer phasor when `hasShim`, and early-exits when all one-shot lanes retire.
  - Added optional fused 1-pole stereo post-LP (`MODAL_F32_POST_LP_ALPHA`, `MODAL_F32_POST_LP_L`, `MODAL_F32_POST_LP_R` in header slots `28..30`), pure-`f32x4` Padé `[7/6]` `tanh`-knee soft limiter (`MODAL_I32_LIM_MODE = 1` in header slot `31`), and a constant-master-gain `v128` fast path in `$finLoop` (all mirrored in `runModalSimdTs`).
- **`music/voice.ts`** & **`music/wasm/index.ts`**:
  - Enabled `MODAL_I32_LIM_MODE = 1`, `MODAL_F32_KNEE = SOFT_KNEE`, `MODAL_F32_CEIL = PEAK_CEILING`, and passed `lpAlpha` / `scale` / `mono` directly into `modal.renderBlock(chunk)`, replacing the per-sample JS post-LP + `Math.tanh` limiter + mono + denormal loop with `left.set(modal.outL128)` / `right.set(modal.outR128)`.

### 3. Tests
- Extended `packages/audio/src/dsp-wasm/dsp-wasm.test.ts` to verify WASM-vs-TS parity (`<= 2e-5`) across:
  - `modal-simd` steady-state phasors (`ovR = 2.0`, integer `ovR = 3.0` + shimmer + one-shot retirement, non-integer `ovR = 1.5` & `2.756` across `ph4` wraps), fused post-LP, and `tanh`-knee limiter including `|x| > 9` saturation and mono fold.
  - `fdn-simd` `FDN_I32_MODE = 2` (dry + wet summed tail + soft-knee limiter + mono + peak) and high-amplitude `|x| > 2.5` / `|x| > 9` Padé `tanh` saturation.

## Measurements

### Design-70 Binary & Constraint Audit

| Kernel | Before (B) | After (B) | Cap (B) | Imports | Memory Pages (init/max) | Relaxed SIMD | Max WASM-vs-TS Diff |
| --- | ---: | ---: | ---: | ---: | :---: | ---: | ---: |
| `fdn-simd-kernel.wasm` | 1,688 | **1,784** | 4,096 | 0 | 2 / 2 | 0 | `0.000e+0` (`soundscape/reverb`), `<= 1e-6` (`habitat-acoustics`) |
| `modal-simd-kernel.wasm` | 2,648 | **4,000** | 4,096 | 0 | 1 / 1 | 0 | `2.235e-7` (`aurora-choir`), `< 1e-5` (`music` / all 6 modal voices) |

### Pure-Node Audio Benchmarks (`pnpm --filter @arcward/audio bench`, `--project "node (bench)"`, `0` Chromium)

| Voice / Suite | Baseline WASM (`origin/main`) | After WASM (`#6637`) | WASM Speedup | vs Pure TS (After) |
| --- | ---: | ---: | ---: | ---: |
| `habitat-acoustics` (`128f` audit) | `20.32 us` (`2.72x` vs TS) | **`4.25 us`** | **`4.78x` (`-79.1%`)** | **`10.15x`** |
| `habitat-acoustics` (`biome-128`) | `18.13 us` (`2.74x` vs TS) | **`4.45 us`** | **`4.07x` (`-75.5%`)** | **`10.80x`** |
| `music` (`128f` audit) | `20.62 us` (`2.35x` vs TS) | **`5.68 us`** | **`3.63x` (`-72.5%`)** | **`5.55x`** |
| `music` (`core-128`) | `20.59 us` (`1.91x` vs TS) | **`6.34 us`** | **`3.25x` (`-69.2%`)** | **`5.15x`** |
| `music` (`core-4096`) | `686.2 us` (`2.20x` vs TS) | **`207.0 us`** | **`3.31x` (`-69.8%`)** | **`5.76x`** |
| `soundscape/reverb` (`128f` audit) | `2.62 us` (`1.60x`, `JS_WINS_REVERT`) | **`1.87 us`** (`WAT_CONSOLIDATE_SHARED_MODULE`) | **`1.40x` (`-28.6%`)** | **`2.33x`** |
| `soundscape/reverb` (`core-4096`) | `64.6 us` (`1.87x` vs TS) | **`43.7 us`** | **`1.48x` (`-32.4%`)** | **`2.71x`** |
| `chimes` (`128f` audit / `core-4096`) | `4.38 us` / `139.2 us` | **`2.96 us` / `70.4 us`** | **`1.48x` / `1.98x`** | **`11.71x` / `12.72x`** |
| `beacon-chimes` (`128f` audit / `biome-128`) | `8.24 us` / `15.54 us` | **`6.24 us` / `7.02 us`** | **`1.32x` / `2.21x`** | **`6.52x` / `6.62x`** |
| `stings` (`128f` audit / `core-4096`) | `2.72 us` / `88.4 us` | **`2.32 us` / `53.1 us`** | **`1.17x` / `1.66x`** | **`10.82x` / `13.62x`** |
| `builders-gate` (`128f` audit / `biome-128`) | `7.84 us` / `8.96 us` | **`6.81 us` / `8.55 us`** | **`1.15x` / `1.05x`** | **`6.01x` / `5.21x`** |
| `aurora-choir` (`biome-128`) | `8.02 us` | **`5.42 us`** | **`1.48x`** | **`5.79x`** |
| **38-voice total `wasm_sum`** | `264.5 us (9.9% of 1 quantum)` | **`221.6 us (8.3% of 1 quantum)`** | **`-42.9 us (-16.2%)`** | `JS_WINS_REVERT: 1 -> 0` |

## Verification

- `node packages/audio/src/dsp-wasm/fdn-simd/build.ts --check`: passed (`1,784 B`).
- `node packages/audio/src/dsp-wasm/modal-simd/build.ts --check`: passed (`4,000 B`).
- `pnpm --filter @arcward/audio exec vitest run --project node src/dsp-wasm/ src/music/ src/chimes/ src/stings/ src/beacon-chimes/ src/builders-gate/ src/aurora-choir/ src/habitat-acoustics/ src/soundscape/`: `25/25` files, `143/143` tests passed.
- Stage-1 off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): passed on `9f54e34d6` in `44 s` (`24/24` repo checks, `@arcward/audio:test:node` `101/101` / `601/601`, `@arcward/web:test:node` `473/473` / `2,885/2,885`, `bundle-budget` passed, `0` Chromium).
- Stage-2 full browser check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict`): passed uncached on `22294b274` in `42 s` (`24/24` repo checks in `4.7 s`, `7/7` affected tasks incl. `@arcward/audio:test:node` `101/101` / `601/601` and `@arcward/web:test:node` `473/473` / `2,885/2,885`, `bundle-budget: passed`, `@arcward/audio:test:browser` `15/15` files / `35/35` tests in `5.51 s`, `0` reruns).
