# Log: SignalCairnsPass Phase 2 Apple Metal 3 Optimization (`Refs #736, #2280`)

**Date:** 2026-12-09  
**Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`, `@render-post`)  
**Branch:** `antigravity/perf-736-render-signal-cairns-phase2-metal3` (based on `origin/main@5ab6c915`)  
**Task / Scope:** Optimize `SignalCairnsPass` (`packages/render/src/signal-cairns/{cairns.wgsl,pass.ts,pass.test.ts}`) with real Apple Metal 3 ABBA profiling, pipeline specialization overrides, and Metal 3 + SwiftShader `rgba16float` parity verification.

## Summary of Changes

1. **`packages/render/src/signal-cairns/cairns.wgsl`**
   - Added WGSL pipeline specialization constants:
     - `override CAIRN_KIND_MODE: u32 = 0u;` (`0 = mixed`, `1 = cairn-only`, `2 = beacon-only`, used in `vs` and `fs`)
     - `override CAIRN_REDUCED_MOTION: bool = false;` (vertex-only `vs` breath animation guard)
     - `override CAIRN_HAS_CHARGE: bool = true;` (used in `vs` and `fs` to skip charged halo evaluation on uncharged batches)
   - Hoisted per-instance stone lighting (`stoneLitFade`: base stone + sun diffuse + sky ambient pre-multiplied by `distFade`) and lantern glow modulation (`glowFade`: `charge * breath * nightBoost * kindGain * distFade`, moving `sin(...)` breath trig out of every fragment) from `fs` into `vs`, packing `VOut` down from 6 varyings to 4 (`pos`, `uv`, `@interpolate(flat) metaGlowFade`, `@interpolate(flat) stoneLitFade`).
   - Replaced `4x`/`2x` `smoothstep(...)` calls per fragment with `stoneBoxEdge(...)` signed-distance box edges folded via `min(...)` before a single monotonic `1.0 - smoothstep(0.0, 0.025, minEdge)` evaluation.
   - Added early `discard;` on faded/empty/reversed-Z occluded fragments (preserving the `sceneDepth` load before `minEdge` evaluation) and on transparent halo/corner pixels (`minEdge >= 0.025 && (!CAIRN_HAS_CHARGE || r2 >= 1.0)`), avoiding empty premultiplied-alpha framebuffer blends.
   - Retained `f32` throughout after Metal 3 ablation proved `shader-f16` both slower (`0.3837 ms` / `0.4733 ms` vs `0.3786 ms` pure `f32`) and lossy (`gt1e3=366` / `36564`, `maxAbs=0.001953`).

2. **`packages/render/src/signal-cairns/pass.ts`**
   - Added 12-slot specialization cache (`#specPipes`, `#specPending`) indexed by `specKey = kindMode * 4 + (reducedMotion ? 2 : 0) + (hasCharge ? 1 : 0)`.
   - Pre-cached the default `(0, false, true)` (`specKey = 1`) depthless + read-only-depth pipeline pair in `init()` and reused `#basePair` as the seamless first-frame fallback while any newly encountered specialization warms asynchronously via `#warmSpecPair` (`createSharedColorPipelines`, guarded by `#initToken !== token`).
   - Kept steady-state `encode()` at zero heap allocations (`#uniforms` classification loop with early exit on `hasCairn && hasBeacon && hasCharge`, cached blend/primitive/layout descriptors). Passed `CAIRN_REDUCED_MOTION` strictly in `vertex.constants` (`CAIRN_KIND_MODE` & `CAIRN_HAS_CHARGE` in both `vertex.constants` and `fragment.constants`).
   - Cleared all specialization caches, module/layout refs, and bumped `#initToken` in `destroy()`.

3. **`packages/render/src/signal-cairns/pass.test.ts`**
   - Added specialization-constant invariants (`CAIRN_KIND_MODE`, `CAIRN_REDUCED_MOTION`, `CAIRN_HAS_CHARGE`, `stoneBoxEdge`, `metaGlowFade`, `stoneLitFade`) and tests verifying lazy `k1-r0-c1` / `k2-r1-c0` compilation, stage constant placement, standalone + `sharedColorPass` (`ro-depth`) pipeline switching, duplicate-schedule suppression, and `#initToken` cancellation across `destroy()`.

## Metal 3 Ablation Findings (`n = 24` ABBA, 4x 64-instance batch)

### Rejected Variants
- **`tightQuad` (tighter billboard UV crop in `vs`):** Rejected due to subpixel triangle-edge rasterization shifts (`gt1Lsb = 1,196`, `maxAbs = 0.100525`).
- **`shader-f16` (`C5_ovrF16_1440`, `C9_f16Safe_1440`):** Rejected on Metal 3 because `f32` (`C6_ovrDiscard_1440 = 0.3786 ms`) outperformed both `C5_ovrF16_1440` (`0.4733 ms`, `gt1e3 = 36,564`) and `C9_f16Safe_1440` (`0.3837 ms`, `gt1e3 = 366`, `maxAbs = 0.001953`) with higher precision (`gt1e3 = 0`, `gt1Lsb = 0`).
- **Pre-`sceneDepth` `earlyMask` discard ordering (`C9_earlyMask_1440`):** `0.3889 ms` (`-38.27%`) vs `sceneDepth`-first (`0.3786 ms`, `-39.76%`); keeping `sceneDepth` occlusion check first won.

### Final End-to-End Apple Metal 3 Verification (`verify-cairns-final.mjs`, `origin/main` vs live `HEAD`, `n = 24`, `gpuErrors = []`)
- **Warmup / Steady-State Compiles:** `compileCountAfterWarm = 10`, `compileCountSteady = 10` (base default + 4 specialized variants x 2 depth modes; zero steady-state recompiles).
- **Metal 3 `rgba16float` Pixel Parity (`0` `gt1e3`, `0` `gt1Lsb` across all 6 scenes):**
  - `mixed_1440` (`2560x1440`): `drawnPx = 1,244,163`, `bitDiffs = 57`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0.000977`
  - `mixed_1080` (`1920x1080`): `drawnPx = 699,810`, `bitDiffs = 39`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0.000977`
  - `cairn_1440` (`2560x1440`): `drawnPx = 303,476`, `bitDiffs = 26`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0.000488`
  - `beacon_1440` (`2560x1440`): `drawnPx = 1,885,387`, `bitDiffs = 74`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0.000977`
  - `reduced_1440` (`2560x1440`): `drawnPx = 1,241,662`, `bitDiffs = 64`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0.000977`
  - `uncharged_1440` (`2560x1440`): `drawnPx = 904,965`, `bitDiffs = 0`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0`
- **Metal 3 GPU Timings (`origin/main` -> `HEAD`):**
  - `mixed_1440`: `0.6294 ms -> 0.3840 ms` (**`-39.00%`**)
  - `mixed_1080`: `0.3715 ms -> 0.2278 ms` (**`-38.68%`**)
  - `cairn_1440`: `0.2139 ms -> 0.1206 ms` (**`-43.62%`**)
  - `beacon_1440`: `1.0515 ms -> 0.5435 ms` (**`-48.31%`**)
  - `reduced_1440`: `0.6290 ms -> 0.3855 ms` (**`-38.71%`**)
  - `uncharged_1440`: `0.6291 ms -> 0.3152 ms` (**`-49.90%`**)
- **SwiftShader Parity (`verify-cairns-final.mjs --swift`, `gpuErrors = []`):**
  - `mixed_1440`: `drawnPx = 1,244,425`, `bitDiffs = 191`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0.000977`
  - `mixed_1080`: `drawnPx = 699,978`, `bitDiffs = 111`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0.000977`
  - `cairn_1440`: `drawnPx = 303,543`, `bitDiffs = 66`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0.000488`
  - `beacon_1440`: `drawnPx = 1,885,827`, `bitDiffs = 285`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0.000977`
  - `reduced_1440`: `drawnPx = 1,241,906`, `bitDiffs = 174`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0.000488`
  - `uncharged_1440`: `drawnPx = 904,994`, `bitDiffs = 162`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0.000244`

## Checks

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/signal-cairns/pass.browser.test.ts` -> `1/1` file, `2/2` tests PASS (`[render-signal-cairns] frame CPU+submit: best=0.230 ms`).
- Final Node Vitest, `tsc --noEmit`, `biome check`, `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web run build` verified after this log write.
