# 2026-12-09 — Phase 2 Apple Metal 3 Optimization: `TerminatorWeatherPass` (`Refs #736, #2280`)

**Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`@render-trees`)
**Branch:** `antigravity/perf-736-render-weather-terminator-phase2-metal3`

## Scope (`owns`)

- `packages/render/src/weather-terminator/weather-terminator.wgsl`
- `packages/render/src/weather-terminator/pass.ts`
- `packages/render/src/weather-terminator/pass.test.ts`
- `docs/log/2026-12-09-perf-736-render-weather-terminator-phase2-metal3.md`

## What Was Done & Ablation Evidence (Real Apple Metal 3)

1. **Accepted — Pipeline specialization overrides, SIMD noise, early gates (`f32`):**
   - Added `override TW_HAS_MIST: bool = true;`, `override TW_HAS_DEW: bool = true;`, and `override TW_HAS_DUSK_WISP: bool = true;` in `weather-terminator.wgsl`, nested cleanly around the mist, dusk-wisp streak, and dew-glint blocks so Metal 3 strips unused registers and improves fragment occupancy when dew (`dusk`), mist (`dew-only`), or dusk streaks (`dawn` / `dusk-calm`) are inactive.
   - Vectorized `twValueNoise2(p, salt)` across 4 corners using `vec4<u32>` SIMD hashing (`twHashFinal` arithmetic preserved identically).
   - Added early exits before `textureDimensions`/`textureLoad`/`unprojectReversedZ` when `TW_HAS_MIST == false && TW_HAS_DEW == false` or `mistScale <= 1e-5` without active dew, plus `(!TW_HAS_MIST && relLenSq >= 12100.0)` before `inverseSqrt` when only dew (`< 110 m`) is active.
   - Upgraded `pass.ts` with a pre-allocated 8-slot non-blocking `createRenderPipelineAsync` cache (`#specPipes`, `#specPending`, `DEFAULT_SPEC_KEY = 7`), eager slot `7` `init()`, async warm with slot `7` fallback (`0` frame drops, `0` steady-state `encode()` heap allocations, `#initToken` cancellation on `destroy()`), and expanded CPU fast-path skipping (`!hasMist && !hasDew`, including gust-only or zero `artDials.hazeScale` frames).
2. **Rejected via Metal 3 X-ray + Paired ABBA (`0` kept):**
   - **Conditional `shader-f16` (`v4_f16`):** regressed `+2.79%` (`1440p_dawn_ground`) and `+12.96%` (`1080p_dawn_ground`) due to `f16<->f32` conversion overhead and introduced `1,763..3,849` `gt1Lsb` `rgba16float` diffs (`maxAbs = 0.000488`).
   - **`#5060` `VERTEX | FRAGMENT` `depthTex` fence (`v5_vf_fence`):** behind a heavy upstream depth producer (`ablate-tw-r2.mjs`), `FRAGMENT`-only overlapped cleanly at **`0.6774 ms` e2e** while adding a VS fence regressed end-to-end time **`+48.4%` (`1.0055 ms`)**. Kept `FRAGMENT`-only `depthTex`.
   - **Vertex varying hoisting (`v3_vs_hoist`):** 10 extra interpolated varying floats across `3.68M` `1440p` fragments regressed Metal 3 fragment throughput vs `0`-varying `@vertex`.
   - **`discard;` on `depth <= 1e-6` sky pixels (`ablate-tw-r6.mjs`):** regressed `+0.78%..+1.74%` paired across all 4 scenes including `1440p_dawn_sky50` (`+1.74%`).
   - **`heightAvg` `if/else` branch & `sunDir` normalization removal:** X-ray (`ablate-tw-r5.mjs`) confirmed `exp()` is latency-hidden (`pSpec_vs_xNoExp` = `-0.32%` / `-0.02%` paired), while branching around `exp()` showed zero consistent gain.

## Final Measurements (`verify-tw-final.mjs`, Apple Metal 3 vs `origin/main`)

`N=8` draws/CB, `6`-draw pre-warm, `24` paired Fwd/Rev ABBA rounds, `errors: []`:

| Scene | `specConstants` (`M/D/W`) | Baseline (ms) | Final (ms) | Median Delta | Paired Delta | `bitDiffs` / `gt1Lsb` (`rgba16float`) |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `1440p_dawn_ground` | `1 / 1 / 0` | `0.4413` | `0.4272` | **`-3.20%`** | **`-0.77%`** | `5` / `0` (`maxAbs=0.000061`) |
| `1440p_dusk_calm` | `1 / 0 / 0` | `0.3670` | `0.3524` | **`-3.98%`** | **`-1.68%`** | `0` / `0` (`maxAbs=0`) |
| `1440p_dusk_squall` | `1 / 0 / 1` | `0.4699` | `0.4846` | `+3.12%` | `+0.11%` | `0` / `0` (`maxAbs=0`) |
| `1440p_dew_only` | `0 / 1 / 0` | `0.2557` | `0.2350` | **`-8.08%`** | **`-2.70%`** | `0` / `0` (`maxAbs=0`) |
| `1440p_dawn_sky50` | `1 / 1 / 0` | `0.2526` | `0.2562` | `+1.43%` | **`-0.57%`** | `0` / `0` (`maxAbs=0`) |
| `1080p_dawn_ground` | `1 / 1 / 0` | `0.2299` | `0.2166` | **`-5.78%`** | **`-2.00%`** | `7` / `0` (`maxAbs=0.000031`) |

- **SwiftShader software adapter parity (`verify-tw-final.mjs --swift`):** `errors: []`, **`bitDiffs: 0` / `gt1e3: 0` / `gt1Lsb: 0` / `maxAbs: 0`** across all 6 scenes.

## Verification

- `npx biome check packages/render/src/weather-terminator/pass.ts packages/render/src/weather-terminator/pass.test.ts` — `PASS` (`0` errors)
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json` — `PASS` (`0` errors)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node --maxWorkers=1 src/weather-terminator/` — `3/3` files, `8/8` tests `PASS`
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --maxWorkers=1 src/weather-terminator/pass.browser.test.ts` — `1/1` file, `4/4` tests `PASS` (`[weather-terminator] warm frame CPU best=0.205 ms`, budget `0.5 ms`)
- `node tools/check/src/cli.ts` — `repo checks passed`
- `pnpm --filter @arcward/web build` — `PASS`
