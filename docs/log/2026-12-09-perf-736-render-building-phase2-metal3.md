# Log: BuildingPass Phase 2 Apple Metal 3 Optimization (`Refs #736, #2280`)

**Date:** 2026-12-09  
**Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`, `@render-post`)  
**Branch:** `antigravity/perf-736-render-building-phase2-metal3`  
**Task / Scope:** Profile and optimize `BuildingPass` (`packages/render/src/building/{building.wgsl,pass.ts,building.test.ts}`) on Apple Metal 3 and SwiftShader with pipeline `override` specialization constants and bit-safe algebraic optimizations.

## Summary of Changes

1. **`packages/render/src/building/building.wgsl`**
   - Added 6 WGSL pipeline specialization constants:
     - `override BLDG_HAS_AMBIENT: bool = true;` (`fsBuilding`) — dead-code-eliminates `upsampleAmbientPacked` (`textureDimensions`, 4x `textureLoad`, `unpack2x16float`, `exp2`) and `distM` `sqrt()` when `AmbientResources.gtaoStrength <= 0`.
     - `override BLDG_HAS_WEATHERING: bool = true;` (`fsBuilding`) — dead-code-eliminates weathering `floor()` / `sin()` / `smoothstep()` noise when all visible parts have `weather <= 1e-4`.
     - `override BLDG_HAS_BEACON: bool = true;` (`vsBuilding` & `fsBuilding`) — eliminates `kindId == 4` core glow check and `hearth` add when no `shelter-beacon` (`partCounts[4] === 0`) is visible.
     - `override BLDG_HAS_PITCH: bool = true;` (`vsBuilding`) — eliminates `cos(pitch)` / `sin(pitch)` and 8 rotation multiplies when all visible parts have `pitch == 0`.
     - `override BLDG_UNIFORM_SCALE: bool = false;` (`vsBuilding`) — defaults conservative `false` for safety; specialized `true` when `sx == sy == sz`, eliminating `vec3(1.0) / max(scale)` and both normal `inverseSqrt` normalizations per vertex.
     - `override BLDG_LARGE_RING: bool = false;` (`vsBuilding`) — defaults `false` for safety; specialized `true` when `ring.radiusM >= 1e6 && drawDist <= 1000`, removing the `if (ax < 1e-2)` + `sin(x) / x` branch from `sincSafe(theta)` / `sincSafe(halfTheta)`.
   - Added squared-distance inner-88% early path (`approxDistSq < fadeStart * fadeStart` skips `sqrt()` + `smoothstep()`, and `approxDistSq >= drawDist * drawDist` culls without `sqrt()`), kept `distSq < 67600.0` before `sqrt()` for `ambientAt`, gated `sunLen2`/`L`/`V`/`hv` behind `if (sunVis > 1e-5)` (`night_1440` win), and deferred `invDist` + `V` on `ndotl > 0.0` until `sh > 0.0`.
   - Retained `f32` and the 4-location `VOut` layout after Metal 3 ablation rejected `V3_flat` (`+22..+28%`), `V4_f16` (`+5.22%` on `night_1440` + `811k..2.36M` `bitDiffs`), and `V7_pack3` (`+0.24%` head-to-head vs 4-location `VOut`).

2. **`packages/render/src/building/pass.ts`**
   - Added 64-slot non-blocking lazy `createRenderPipelineAsync` specialization cache (`#specPipes`, `#specPending`, `DEFAULT_SPEC_KEY = 15`) with pre-cached shared vertex/color/primitive/depthStencil descriptors, synchronous `#pipeline` fallback for first frames or sync-only devices, `#initToken` + `#destroyed` preemption guards, and full cache clearing in `destroy()`.
   - Added `#resolvePipeline(visible, fallback)` with `O(1)` fast paths when optional `pitchRad`, `scaleX/Y/Z`, or `patina`/`weathering` buffers are absent, early-exit scan over `#scratch.instanceData` when present, `0` steady-state per-frame `encode()` heap allocations, and `#5060` read-only depth isolation preserved (`!hifi.prepassRan && hifi.sharedColorPass?.hasDepth`).

3. **`packages/render/src/building/building.test.ts`**
   - Added WGSL override / `approxDistSq` invariants and lazy specialization tests verifying `building-s16`, `building-s47`, `BLDG_LARGE_RING` toggle between small rings (`50_000 m`) and `debugRing()` / `1.5e7 m` rings, deduplication across repeated frames, and `#initToken` cancellation across `destroy()`.

## Real Apple Metal 3 Profiling & Ablation Findings

### X-ray & Rejected Ablations (`ablate-building-r1.mjs`, `ablate-building-xray.mjs`, `ablate-building-vs.mjs`)
- **X-ray (`ablate-building-xray.mjs`, `batchCount=12`, active 4-cascade shadows + GTAO, `self_12x` `pairedPct = 0%`):**
  - `base_vs_stubFs`: `0.4566 -> 0.3831 ms` (`-16.74%` paired), establishing that **`~83%` of `BuildingPass` GPU time is `vsBuilding` + geometry rasterization** (`122k` instanced triangles * 12 batches) and `~17%` is `fsBuilding`.
- **Rejected `V3_flat` (moving `L`, `hemiGround`, `hemiSpan` into `vsBuilding` via `@interpolate(flat)` `@location(4..6)`):** Rejected (`+22%..+28%` slower across all 5 Round 1 scenes due to interpolator/varying pressure).
- **Rejected `V4_f16` (`enable f16;` fragment lighting):** Rejected (`+5.22%` slower on `night_1440` with `811,688..2,359,147` `bitDiffs`).
- **Rejected `V7_pack3` (3-location packed `VOut`):** Head-to-head ABBA against 4-location `VOut` (`ablate-building-vs.mjs`) measured `+0.24%` paired (`0.3381 -> 0.3395 ms`), so the cleaner 4-location `VOut` was retained.

### Final End-to-End Verification (`verify-building-final.mjs`, `origin/main` vs live `HEAD`, `n = 20`, `batchCount = 12`, `gpuErrors = []`)
- **Compile Discipline:** `compileCountAfterWarm = 4`, `compileCountSteady = 4` (`0` steady-state recompiles).
- **Apple Metal 3 `rgba16float` Pixel Parity (`0` `bitDiffs`, `0` `gt1e3`, `0` `gt1Lsb`, `maxAbs = 0` across ALL 6 scenes):**
  - `settlement_amb_1440`: `drawnPx = 528,368`, `bitDiffs = 0`
  - `settlement_noAmb_1440`: `drawnPx = 528,368`, `bitDiffs = 0`
  - `settlement_1080`: `drawnPx = 297,867`, `bitDiffs = 0`
  - `clean_1440`: `drawnPx = 1,340,187`, `bitDiffs = 0`
  - `night_1440`: `drawnPx = 604,076`, `bitDiffs = 0`
  - `pitched_nonUniform_1440`: `drawnPx = 323,624`, `bitDiffs = 0`
- **Apple Metal 3 Timings (`origin/main` -> `HEAD`, `n = 20`; initial `selfHead`: `0.5536 -> 0.5461 ms`, `medPct -1.34%`):**
  - `settlement_amb_1440`: `0.4053 -> 0.3977 ms` (`medPct -1.87%`, `pairedPct -2.20%`)
  - `settlement_noAmb_1440`: `0.3676 -> 0.3600 ms` (`medPct -2.07%`, `pairedPct -2.52%`)
  - `settlement_1080`: `0.3421 -> 0.3366 ms` (`medPct -1.61%`, `pairedPct -1.46%`)
  - `clean_1440`: `0.3624 -> 0.3565 ms` (`medPct -1.63%`, `pairedPct -2.10%`)
  - `night_1440`: `0.4043 -> 0.3950 ms` (`medPct -2.30%`, `pairedPct -4.68%`)
  - `pitched_nonUniform_1440`: `0.1684 -> 0.1656 ms` (`medPct -1.67%`, `pairedPct -1.39%`)
- **SwiftShader Parity (`verify-building-final.mjs --swift`, `gpuErrors = []`):**
  - `0` `gt1e3`, `0` `gt1Lsb` across all 6 scenes (`maxAbs = 0.000031` on `settlement_amb_1440`/`settlement_noAmb_1440`/`settlement_1080`, `bitDiffs = 0` on `clean_1440`/`night_1440`/`pitched_nonUniform_1440`).

## Checks

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/building/pass.browser.test.ts` -> `1/1` file, `3/3` tests PASS (`299ms`; laptop 1080p `p50=0.0512 ms p95=0.0628 ms`; hero 1440p `p50=0.1043 ms p95=0.2933 ms`; CPU `0.2200 ms`).
- Final Node Vitest, `tsc --noEmit`, `biome check`, `node tools/check/src/cli.ts`, and `@arcward/web run build` verified cleanly after writing this log.
