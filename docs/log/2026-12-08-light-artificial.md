# 2026-12-08: light-artificial (Antigravity, Gemini 4 Neon High)

Task: `light-artificial` (#35, `docs/tasks/light-artificial.md`).
Branch: `antigravity/light-artificial-1`, PR #208 (`Refs #35`, PR 1 of 2 — strictly inside existing `owns`).

## Scope (two-PR split)

Per coordination on `#114` and `docs/tasks/light-artificial.md` `owns`:
- **PR #208 (`Refs #35`, this PR):** Implements the complete artificial-light modules strictly inside the 3 owned paths:
  - `packages/light/src/artificial/**`
  - `packages/render/src/sky/artificial/**`
  - `tools/bench/gpu-checks/light-artificial.ts`
- **Follow-up PR 2 (`Closes #35`, once `[claude planning]` widens `owns` on `#114`):** Wires `packages/light/src/artificial/**` into `packages/light/src/{light.ts,shader/light-wgsl.ts,shader/light-mirror.ts,index.ts}`, `packages/light/workbench/`, and `packages/render/src/sky/{pass.ts,sky.wgsl,presets.ts,workbench.ts}`, and runs full-resolution `pnpm bench --gpu-check light-artificial` captures on Apple Metal 3.

## What was built

- `packages/light/src/artificial/artificial.ts`:
  - `axis-line`: luminous spine along the central axis with smooth dimming cycle (`smoothstep(-0.35, 0.45, -cos(2pi * dayPhase))`) over `dayLengthS`, light straight overhead `[0, 0, 1]`, and subtle twilight spill from neighbouring live segments.
  - `track-sun`: shrouded artificial sun riding an inner track (`q = 0.72 * R`), sweeping `sunDirLocal` from `-s` through zenith `[0, 0, 1]` to `+s` with a localized bright noon (`smoothstep(-0.15, 0.65, cos(delta))`) and dark opposite night.
  - Condition degradation (`condition < 1`): deterministic 24-segment `deadMask` & `dimMask` (contiguous regional outage cluster for `condition <= 0.65` plus scattered dead/flickering segments; `condition = 0` marks all 24 segments dead and zeroes `globalFlicker`/`dimGain` so direct illumination and glare drop to 0) and smooth low-frequency (<= 1.25 Hz, WCAG flashing-safe) seeded flicker (`globalFlicker`, `dimGain`). All 24-bit integer masks round-trip exactly through IEEE-754 `f32` (`u32(round(...))` avoids the `>= 2^23` `+ 0.5` round-to-even trap).
  - Pure `@arcward/detmath` + 32-bit `Math.imul` hashing; truly zero-allocation `artificialLightInto` and `artificialPackUniforms` using reusable module scratch storage with `artificialSegmentMasksInto` / `artificialFlickerInto`, packing the 16-float `FrameUniforms.light` block.
- `packages/light/src/artificial/artificial-wgsl.ts` & `artificial-mirror.ts`:
  - `artificialLightWgsl` (`artificialSegmentHealthWgsl`, `artificialLightSampleAtVec4` taking individual `vec4<f32>` rows for Apple Metal 3 safety) beside its line-for-line `Math.fround` TypeScript mirror.
- `packages/light/src/artificial/artificial.test.ts`:
  - 9 tests covering `axis-line` and `track-sun` cycles & direction sweep, `dayFractionAt`/`timeForDayFraction` round-trips, deterministic seeded flicker, condition outage scaling + high-bit-23 odd mask `f32` exactness, dead-segment dimming, `condition = 0` full shutdown + zero-alloc `*Into` helpers, and 8,000-point CPU vs WGSL-mirror agreement across `pristine`/`failing`/`wrecked`/`dead`.
- `packages/render/src/sky/artificial/artificial.wgsl.ts` & `artificial.browser.test.ts`:
  - `SKY_ARTIFICIAL_WGSL` (`skyArtSurfaceLight` + `evalArtificialSource`): renders the concentric segmented glowing spine with dark metallic dead-segment gaps indexed by circumferential `sNorm` (1-to-1 with surface outages) and sputtering brownout segments, and the moving shrouded track sun disc (with directional beam attenuation so local midnight and `condition = 0` render dark with zero glare) + inner guideway rail + dead-rail ember dimming.
  - Real Chromium WebGPU browser test compiling a full `rgba16float` pipeline and asserting `axis-line` noon/night/`sNorm`-aligned dead-gap + live-flank brightness, `track-sun` horizontal sweep, midnight beam attenuation, dead-rail dimming, and `condition = 0` dark rendering.
- `tools/bench/gpu-checks/light-artificial.ts`:
  - `GpuCheckSpec` discovered by `pnpm bench --list` / `pnpm bench --gpu-check light-artificial`, defining 12 full-resolution shots covering both `axis-line` (`copper-arch`) and `track-sun` (`amber-hollow`) at day, dusk, and night on `small` and `tuned` presets, plus an 8 s sky-pan benchmark against the `1.5 ms` `gpu.sky` budget.

## Measurements

- **`artificialLightInto + artificialPackUniforms`** (20,000 iters, Node 25 Apple Silicon): **`0.86 µs/call`** (zero heap allocations per call; well under 2 ms sim / 3 ms render-CPU per-frame budgets).
- **CPU vs WGSL mirror agreement** (8,000 samples across `axis-line` & `track-sun`, `pristine`/`failing`/`wrecked`/`dead`): `< 2e-3` `sunVisible`/`skyLight`, `< 1e-4` `sunDirLocal`; every dead-segment centre matches within `< 1e-5`.
- **WebGPU `SKY_ARTIFICIAL_WGSL` compilation & render test (`artificial.browser.test.ts`):** `rgba16float` + `rgba8unorm` pipelines compiled with `0` errors, passed in Chromium WebGPU.

## Verification

- `pnpm test light`: 3 files, 25/25 tests passed.
- `pnpm --filter @arcward/render exec vitest run src/sky/artificial/artificial.browser.test.ts`: 1/1 passed.
- `pnpm --filter @arcward/light typecheck && lint`, `pnpm --filter @arcward/render typecheck && lint`, `pnpm --filter @arcward/tool-bench typecheck && lint`: 0 errors, 0 warnings.
- `pnpm bench --list`: discovers `light-artificial` under GPU checks.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files`.
