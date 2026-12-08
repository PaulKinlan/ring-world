# 2026-12-08 — Perf #736: Apple Metal 3 WGSL optimization for `packages/render/src/reflections/*.wgsl`

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Issue:** `Refs #736` (WGSL-only slice strictly disjoint from open PR #720 which owns `reflections/*.ts`)
- **Branch:** `antigravity/perf-736-render-reflections-wgsl`

## What changed

1. **`packages/render/src/reflections/ssr.wgsl`:**
   - Replaced world-space exponential marching (`viewProj` `mat4x4` multiply + perspective divide per step, which clustered sub-pixel samples near the origin and stalled on the vanishing point at infinity) with **projective screen-space linear `(u, v, reversedZ)` raymarching**:
     - Projects ray endpoints once (`clip0`, `clip1`) with near-plane clipping (`clip.w >= 0.05`) and exact `[0.0001, 0.9999]^2` screen-box clipping (`aMax`), removing per-step `mat4x4` multiplies, divisions, and bounds checks inside the march and binary-refinement loops.
     - Scales step count to actual screen-space pixel span (`effSteps = clamp(ceil(pxLen * 0.5), 1, steps)`).
     - Tests conservative `1/4`-res `hizMip1` on every step when enabled (`useHiZ`), avoiding full-resolution `depth32float` loads across empty sky and in-front-of-occluder cells.
     - Compares reversed-Z depth directly (`sCur.z <= sceneDepth` and `mid.z <= md`) before computing `linearDepthFromReversedZ`, and retains `hitDepth = md` from binary refinement (removing a redundant post-refine depth load).
     - Inverts `aHit` projectively once on hit to compute exact 3D travel distance `hitT` for `distFade`.
   - **`csWaterSsr`:** eliminated redundant second `unprojectReversedZ(ndc, 1.0, ...)` when `waterDepthTex` hits; capped temporal-jittered march to `12` coarse + `3` binary steps (preserving full `32` + `6` when temporal resolve is inactive); skipped `sampleProbe` when `hit.z >= 0.999`.
   - **`csWetOpaqueSsr`:** replaced `pow(1.0 - ndv, 5.0)` with squaring; moved Fresnel/wetness early-out (`scale <= 0.002`) before `traceSsr`; biased origin along surface normal to clear the pixel's own `4x4` Hi-Z cell; scaled march steps (`10..6`) by roughness with `2` binary steps and disabled frame jitter (`useJitter = false`) since `wetTex` is not temporally resolved; skipped `sampleProbe` when `hit.z >= 0.999`.
2. **`packages/render/src/reflections/hiz.wgsl`:** replaced `clamp(base + ..., vec2(0), maxCoord)` with `min(base + ..., maxCoord)` since `base = vec2<i32>(gid.xy) * 2` is non-negative.
3. **`packages/render/src/reflections/probe.wgsl`:** replaced `pow(mu, 16.0)` with 4 squarings and factored common `max(skyLight, 0.05)` scale.
4. **`packages/render/src/reflections/reflection-sample.wgsl`:** skipped `sampleReflectionProbe` when `weight >= 0.999`.

## Real Apple Metal 3 GPU measurements

Measured with `node tools/bench/gpu-checks/render-reflections.ts --headless --no-shots --seconds=3` on macOS arm64, Chrome `159.0.8154.6`, adapter `apple metal-3` (`0` probe rebuilds delta, `0` errors):

| Tier | Budget ms | Before p50 / p95 ms | After p50 / p95 ms | p50 delta | p95 delta |
| --- | ---: | ---: | ---: | ---: | ---: |
| laptop (`1920x1080`, 1/2 res) | 0.20 | `0.831 / 1.216` | `0.462 / 1.012` | **-44.4%** | **-16.8%** |
| hero (`2560x1440`, full res) | 0.50 | `3.692 / 4.992` | `1.425 / 2.348` | **-61.4%** | **-53.0%** |
| hero wet-shore (`2560x1440`) | 0.50 | `8.663 / 12.367` | `4.949 / 8.175` | **-42.9%** | **-33.9%** |

Visual screenshots (`ref-first-light-on.jpg`, `flat-mirror-on.jpg`, `wet-shore-on.jpg`) were captured and inspected with zero visual regressions (pixel-accurate flat mirror monolith reflections, clean banded ridge & arch reflections, smooth glossy wet-shore reflections).

Note: remaining hero/wet-shore cost is dominated by full-resolution `csResolve` (9-tap `3x3` neighborhood clamp over `2560x1440` `rgba16float`) and `encodeWetComposite` full-screen additive render pass in `ssr.ts` (owned by open PR #720; eligible for follow-up once PR #720 lands).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS (`311` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/reflections/`: **3/3** files, **12/12** tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/reflections/pass.browser.test.ts`: **1/1** file, **3/3** WebGPU tests PASS (`528 ms`)
