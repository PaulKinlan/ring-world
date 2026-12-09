# CloudsPass Phase 3 Apple Metal 3 Study (`shader-f16` Ablation + Pipeline Specialization)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`player-controller`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-736-render-clouds-f16-phase3-metal3` (`Refs #736, #2280`)
- **Base:** `origin/main` @ `72b6fffd` (includes `#2524` `fitCloudLayerToRadius`)

## Scope (`owns`)

- `packages/render/src/clouds/pass.ts`
- `packages/render/src/clouds/lifecycle.test.ts`
- `docs/log/2026-12-09-perf-736-render-clouds-f16-phase3-metal3.md`

(`0` edits to `index.ts`, `public.ts`, `model.ts`, `noise.ts`, `shadowmap.ts`, `wgsl-common.ts`, `device/`, `packages/core`, lockfile, or workflows.)

## Empirical Apple Metal 3 Findings (`hasF16: true`, `hasTs: true`)

All candidates were profiled on native Chromium Apple Metal 3 (`channel: 'chromium'`, `--enable-unsafe-webgpu`) using clock-locked interleaved ABBA runs + full `rgba16float` readback parity against `origin/main`:

1. **Full `shader-f16` (`f16` on density/threshold/optical-depth/transmittance) — REJECTED:**
   - Converting `covReach`, `threshold = 1.0 - covReach`, `shapeVal * hp - threshold`, `od`, and `T` to `f16` hit catastrophic cancellation near `1.0 - covReach` and flipped `hitCoarse` / `dens > 0.002` branch boundaries, producing `maxAbs = 0.167..0.564` across day/storm scenes (`1.76M–3.27M` `gt1e3` elements in R1).
2. **Scoped `shader-f16` (`c2_phase3_f16L`: lighting/scattering/accum `L` in `f16`; `c3_phase3_f32L`: `ms/Ls` in `f16`, `L` in `f32`) — REJECTED:**
   - Even with geometry, ray length `t`, density thresholds, `od`, and `T` kept strictly in `f32`, Metal 3 showed `march` is texture-fetch / raymarch-loop bound rather than FP32 ALU bound:
     - `c2_phase3_f16L` regressed or was neutral on primary daytime scenes (`1440p_hero_day` `+2.02%` total / `+4.95%` march, `1440p_storm_overcast` `+5.51%` total / `+3.57%` march, `1080p_laptop_day` `+2.83%` total) while adding `3.18M–4.71M` `rgba16float` bit diffs (`maxAbs = 0.005859`, `maxRel = 0.003311`).
     - `c3_phase3_f32L` was within `-1.02%..+2.04%` noise on day/storm scenes while still adding `3.20M–4.60M` bit diffs (`maxAbs = 0.003906`).
   - Kept `CLOUD_MARCH_WGSL` and `CLOUD_COMPOSITE_WGSL` in pure `f32` (`0` `bitDiffs`).
3. **Alternate workgroup shapes & inside-loop lazy lighting — REJECTED:**
   - `@workgroup_size(8, 8, 1)` (`+0.2%..+4.31%` march) and `@workgroup_size(8, 4, 1)` (`+0.45%..+7.55%` march) regressed across all 5 scenes vs `(16, 4, 1)`.
   - Lazy lighting/phase initialization inside `loop {}` (`v2_lazy_alu`) regressed `+3.04%..+5.38%` across all 5 scenes due to extra live branch state inside the raymarch loop.
4. **Compile-time `CLOUD_USE_HIFI = 0` specialization — EXCLUDED:**
   - Introduced `5,919` `bitDiffs` (`maxAbs = 0.07373`) vs runtime `cu.hifi.x > 0.5` for `-0.81%` march noise in `1440p_hero_day`; left dynamic `cu.hifi.x > 0.5` intact.

## What Landed (`0` per-frame `encode()` allocations, `0` `bitDiffs`)

1. **`CLOUD_MARCH_WGSL` overrides & pre-loop solar gating (`packages/render/src/clouds/pass.ts`):**
   - Added `override CLOUD_USE_SUN: bool = true;`, `override CLOUD_USE_DETAIL: bool = true;`, and `override CLOUD_USE_FAR_DISSOLVE: bool = true;` preserving all existing defaults and `@workgroup_size(16, 4, 1)`.
   - Gated `sunRadBase` / `sunRadTop` (`hifiSampleTrans` LUT reads / `exp()`) and `ph0` / `ph1` / `ph2` (`6` `cloudHenyeyGreenstein` evaluations) behind `if (activeSunDay > 1e-4)` before `loop {}` while keeping `skyTop`, `groundBounce`, and `nightFill` hoisted (`0` `bitDiffs` in R5 `iso_only_hoist`, `-2.32%` march / `-3.61%` total).
2. **`CLOUD_COMPOSITE_WGSL` overlay specialization (`packages/render/src/clouds/pass.ts`):**
   - Added `override CLOUD_SHADOW_OVERLAY: bool = false;` to `fs`, compiling default `'clouds composite'` and `'clouds composite (ro-depth)'` pipelines with `CLOUD_SHADOW_OVERLAY: 0` (pruning the 220 px shadow-map debug inset branch and `shadowMapTex` access in all normal frames). Lazily builds `'clouds composite (overlay)'` / `'clouds composite (ro-depth, overlay)'` via `createRenderPipelineAsync` only when `shadowOverlay = true`.
3. **16-slot `#marchSpecPipes` async specialization cache (`packages/render/src/clouds/pass.ts`):**
   - Pre-populates default slots `7` (`laptop`, `SUN=1, DETAIL=1, DISSOLVE=1`) and `15` (`hero`, `SUN=1, DETAIL=1, DISSOLVE=1`) during `init()` for zero frame-1 stall.
   - Tracks `prepareFrameUniforms` (`#hasPreparedFrameInputs`) and `sunDirOverride` via `#resolveCpuSunActive()` so `CLOUD_USE_SUN: 0` specializes night/below-horizon views cleanly without ever misclassifying standalone `frameUniforms` tests.
   - Deduplicates async requests via `#marchSpecPendingMask` / `#marchSpecFailedMask` bitmasks and discards stale completions on `#initGen` bump / `destroy()`.
4. **Unit tests (`packages/render/src/clouds/lifecycle.test.ts`):**
   - Pinned `CLOUD_USE_*` / `CLOUD_SHADOW_OVERLAY` overrides, non-blocking specialization fallback + deduplication, `horizonDissolve === 0` (`CLOUD_USE_FAR_DISSOLVE: 0`) at eye-level `h: 1.7`, lazy `shadowOverlay = true` pipeline selection, and `destroy()` stale async cancellation.

## Verification & Measurements

### Isolated Metal 3 Specialization ABBA (`ablate-clouds-r6.mjs`, `c1_spec_hoist_f32` vs `base`)
- `1440p_hero_day`: `0.4154 -> 0.4081 ms` total (`-3.48%` paired), `bitDiffs: 0, maxAbs: 0`
- `1440p_fly_horizon`: `0.3644 -> 0.3629 ms` total (`+0.52%`), `bitDiffs: 0, maxAbs: 0`
- `1440p_storm_overcast`: `0.4318 -> 0.4489 ms` (`+0.38%`), `bitDiffs: 0, maxAbs: 0`
- `1440p_night`: `0.3548 -> 0.3382 ms` total (**`-4.69%` paired**, `-5.92%` march, `-3.55%` comp), `bitDiffs: 0, maxAbs: 0`
- `1080p_laptop_day`: `0.2010 -> 0.1957 ms` total (**`-2.57%` paired**, `-7.00%` comp), `bitDiffs: 0, maxAbs: 0`

### Post-Final-Rebase ABBA (`verify-clouds-final.mjs` vs `origin/main@72b6fffd` incl. `#2524`, `errors: []`)
- **Apple Metal 3 (`hasTs: true, hasF16: true`):**
  - `1440p_hero_day`: `0.6886 -> 0.5922 ms` (`-1.52%` paired total, **`-6.92%` comp**), `bitDiffs: 0, gt1e3Rel: 0, gt1Lsb: 0, maxAbs: 0`
  - `1440p_fly_horizon`: `0.3944 -> 0.3802 ms` (`-3.82%` paired total, **`-7.26%` comp**), `bitDiffs: 0, gt1e3Rel: 0, gt1Lsb: 0, maxAbs: 0`
  - `1440p_storm_overcast`: `0.4359 -> 0.4406 ms` (`-2.21%` paired total, **`-4.18%` comp**), `bitDiffs: 0, gt1e3Rel: 0, gt1Lsb: 0, maxAbs: 0`
  - `1440p_night`: `0.3944 -> 0.3906 ms` (`-1.11%` paired march; `comp` single-run `16.24%` jitter, `bitDiffs: 0, gt1e3Rel: 0, gt1Lsb: 0, maxAbs: 0`)
  - `1080p_laptop_day`: `0.1987 -> 0.1971 ms` (`+0.36%` total, `-0.87%` comp), `bitDiffs: 0, gt1e3Rel: 0, gt1Lsb: 0, maxAbs: 0`
  - `1080p_laptop_nodetail`: `0.1847 -> 0.1878 ms` (`-4.64%` comp), `bitDiffs: 0, gt1e3Rel: 0, gt1Lsb: 0, maxAbs: 0`
- **SwiftShader (`verify-clouds-final.mjs --swift`, `hasF16: false`, `errors: []`):**
  - `bitDiffs: 0, gt1e3Rel: 0, gt1Lsb: 0, maxAbs: 0, maxRel: 0` across all `6/6` scenes.

### Checks
- `pnpm exec biome check packages/render/src/clouds/pass.ts packages/render/src/clouds/lifecycle.test.ts`: PASS (`0` fixes)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/`: PASS (`4/4` files, `42/42` tests, `831ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/pass.browser.test.ts src/clouds/noise.browser.test.ts`: PASS (`2/2` files, `6/6` tests, `shadowRelErr=0.17%`, `encodeMs=0.090 ms`, `bakeShape 128^3 wall: 1.60 ms`)
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS (`1358` modules)
