# 2026-12-10 — M3 Wildlife Herds & Flocks Render Polish (`?flags=fauna`)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/feat-render-fauna-polish`
- **Scope:** Strictly inside `packages/render/src/fauna/**` + this log file (zero edits to `packages/core`, `packages/sim`, `apps/`, or `pnpm-lock.yaml`).

## What changed

1. **Star-tinted rim, warm subsurface scattering, & hue-safe HDR headroom (`packages/render/src/fauna/fauna.wgsl`):**
   - Added power-free native `ff16`/`fvec3` backlit warm subsurface scattering (`subsurface`) and sunlit silhouette rim (`sunRim`) modulated by `shadowAt`, `sunVis`, and inverse construct glow so soaring glider membranes and grazing herds catch warm starlight while remaining 100% dark-neutral at night (preserving twilight/night province-tinted bioluminescence).
   - Star-tinted hemisphere `groundBounce` (`mix(neutral, sunWarmth, 0.55)`) and added a hue-safe HDR headroom cap (`hdrScale <= 3.0 / peak`) with zero `pow()` calls, zero screen-space derivatives, and strictly ordered `smoothstep(lo < hi)`.
2. **Standalone scaled-viewport parity, `usingF16` / `reducedMotion` telemetry, & defensive guards (`packages/render/src/fauna/pass.ts`):**
   - Exported `FAUNA_SHADER_F16_WGSL` and `FaunaPassOptions` (`{ reducedMotion?: boolean }`), plus `usingF16` and `reducedMotion` getters on `FaunaPass`.
   - Replaced manual coalesced-only `setViewport`/`setScissorRect` with `applySharedColorViewport(pass, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` on **both** coalesced and standalone `beginRenderPass` paths (fixing scaled HiFi-TAA dynamic resolution when `prepassRan === true` forces the standalone writable-depth pass).
   - Added defensive guards for missing `ctx.frameUniforms`, standalone `ctx.encoder`/`ctx.colorView`/`ctx.depthView`, and fallback `this.#ring ?? ctx.ring` while keeping `encode()` zero-allocation.
3. **Tests (`packages/render/src/fauna/fauna.test.ts`, `packages/render/src/fauna/pass.browser.test.ts`):**
   - Added Node unit tests pinning `FAUNA_SHADER_F16_WGSL`, star-tinted `subsurface`/`sunRim`/`hdrScale`, zero `pow()`/`dpdx`/`dpdy`/`fwidth`, `usingF16` & `reducedMotion` lifecycle, standalone scaled `applySharedColorViewport` under `prepassRan: true`, and missing-resource skips.
   - Updated WebGPU browser tests with `isSoftwareWebGpuAdapter` budget guarding, `pass.usingF16` telemetry check against `adapter.features.has('shader-f16')`, and exact `0`-pixel `reducedMotion` freeze over `+30 s`.

## Verification & measurements

- `pnpm exec biome check packages/render/src/fauna/`: **10 files checked, 0 issues**
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 checks PASS** (including `wgsl`, `perf-now`, `pr-quality-guards`)
- Node Vitest (`src/fauna/fauna.test.ts`, `src/fauna/wasm.test.ts`, `src/frame/passes.test.ts`): **3/3 files, 16/16 PASS** (`pack 1024 fauna = 0.0596 ms`, WASM `pack 2048 fauna = 0.0395 ms`)
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/fauna/pass.browser.test.ts`): **3/3 PASS (`717 ms`, `0` GPU validation errors, `f16=true`, `software=false`)**
  - 512 mixed fauna `render.frame` CPU: **`0.1550 ms`** (`normalised=0.1550 ms`, `drawn=269`, `calls=5`)
  - Standalone `gpu.fauna` laptop (`1920×1080`, `264` drawn, `5` calls): **`p50=0.1934 ms`, `p95=0.2019 ms`, `max=0.2019 ms`**
  - Standalone `gpu.fauna` hero (`2560×1440`, `517` drawn, `5` calls): **`p50=0.2726 ms`, `p95=0.2744 ms`, `max=0.2744 ms`**
  - `reducedMotion` freeze over `+30 s`: **exact `0` changed pixels**
