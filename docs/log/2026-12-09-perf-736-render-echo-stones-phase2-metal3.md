# 2026-12-09 — Phase 2 Metal 3 Optimization (`EchoStonesPass`)

- **Tool / Model:** `light` (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/perf-736-render-echo-stones-phase2-metal3` (from `origin/main` `646978fa`)
- **Refs:** `#736`, `#2280`
- **Owned files modified:**
  - `packages/render/src/echo-stones/echo-stones.wgsl`
  - `packages/render/src/echo-stones/pass.ts`
  - `packages/render/src/echo-stones/pass.test.ts`

## What Changed

1. **Vertex hoisting + `@interpolate(flat)` (`echo-stones.wgsl`):**
   - `vsMonolith` -> `fsMonolith`: precomputed face-constant material colors (`albedo`, `emissive`) and specular parameters (`specParams = vec2<f32>(specPow, specScale)`) in `vsMonolith` (since `buildEchoStoneMesh()` generates constant `accent`/`rough` per face and instance `patina`/`activation`/`wave` are uniform per instance), replacing 5 per-fragment interpolated/flat varyings (`16 -> 14` varyings) and eliminating 20+ fragment ALU ops (`step`, `mix`, `brassColor`, `crystalDark`, `emissiveStrength`).
   - `vsPulseRing` -> `fsPulseRing`: precomputed `p1`, `p2`, `band1Scale`, `band2Scale`, and `preGlow = max(glow * actBoost * patinaFade * distFade, 0)` per quad vertex via `@interpolate(flat)` varyings, and early-returned on `dot(in.localUv, in.localUv) >= 1.0` in `fsPulseRing` to skip `sqrt()`, 3x `exp()`, and `smoothstep()` on the 21.5% quad-corner pixels outside the unit disc.
   - `fsMonolith`: skipped computing `-in.camRelPos * inverseSqrt(...)` (`V`) on back-facing or unlit (`ndotl <= 0.0 || sunVis <= 1e-5`) fragments and gated `sqrt(distSq)` strictly inside `if (ECHO_AMBIENT_SAMPLE && distSq < 32400.0)`.

2. **Pipeline `override` specialization (`echo-stones.wgsl` + `pass.ts`):**
   - Added `override ECHO_AMBIENT_SAMPLE: bool = true;` and `override ECHO_REDUCED_MOTION: bool = false;` to `echo-stones.wgsl`.
   - `EchoStonesPass.init()` compiles only the active default pair (`ECHO_AMBIENT_SAMPLE = 1`, `ECHO_REDUCED_MOTION = 0`), while `encode()` resolves specialized slots via `#resolveSpecializedPipeline(...)` (`4` monolith slots + `2` ring slots) asynchronously (`createRenderPipelineAsync`) after fast-skip checks (`visible <= 0`), guarded by `#initToken` + `#destroyed` and preserving `f32` precision (`0` steady-state per-frame `encode()` allocations).
   - Ablated `shader-f16` on Apple Metal 3 and rejected it: applying `f16` to `fsPulseRing` `exp()` introduced `44,487` `gt1e3` pixel diffs (`maxAbs = 0.00684`), while `f16` solely inside `fsMonolith` regressed `close_48_1080p` (`+32.2%`) and `reduced_48_1440p` (`+19.5%`) due to `f32 <-> f16` conversions. Pure `f32` specialized pipelines won every Metal 3 scenario with `gt1e3 = 0`.

## Measurements (Apple Metal 3 — Apple M4 Pro, Chromium `timestamp-query`, `rgba16float`)

Live `EchoStonesPass` E2E ABBA (`batch=10`, `quartets=5`) vs `origin/main` (`646978fa`), `48` visible Echo-Stones:

| Scenario | Baseline p50 (ms) | Branch p50 (ms) | Delta | P25 Delta | `rgba16float` Parity |
| --- | ---: | ---: | ---: | ---: | --- |
| `close_48_1440p` | 0.3541 | 0.2964 | **-16.30%** | -16.16% | `gt1e3 = 0`, `maxAbs = 0.000488` |
| `close_48_1080p` | 0.2573 | 0.1997 | **-22.36%** | -11.94% | `gt1e3 = 0`, `maxAbs = 0.000488` |
| `laptop_48_1080p` | 0.2446 | 0.1929 | **-21.15%** | -25.72% | `gt1e3 = 0`, `maxAbs = 0.000488` |
| `reduced_48_1440p` | 0.3552 | 0.3515 | **-1.06%** | — | `gt1e3 = 0`, `maxAbs = 0.000488` |

- `gpuErrs = []`
- `chromium-isolated` `src/echo-stones/pass.browser.test.ts`: `1/1` file, `3/3` tests PASS (`2.10s`, `[echo-stones] 48-instance frame best=0.180 ms`, real budget `0.30 ms`).
- SwiftShader E2E parity (`origin/main` vs live branch): `0` `gt1e3` (`maxAbs = 0.000488`) across all 4 scenarios (`laptop_48_1080p -20.89%`, `close_48_1080p -5.17%`, `close_48_1440p -0.77%`), `gpuErrs = []`.

## Verification

- `pnpm exec biome check --write packages/render/src/echo-stones/ docs/log/2026-12-09-perf-736-render-echo-stones-phase2-metal3.md`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/echo-stones/`
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/echo-stones/pass.browser.test.ts` (Apple Metal 3: `1/1`, `3/3` PASS)
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
