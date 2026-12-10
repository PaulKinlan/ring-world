# 2026-12-10 — M4 Shared Worlds Wayfinder Markings Render Polish (`?flags=world-markings`)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/feat-render-world-markings-polish`
- **Scope:** Strictly inside `packages/render/src/world-markings/**` + this log file (zero edits to `packages/core`, `packages/sim`, `apps/`, or `pnpm-lock.yaml`).

## What changed

1. **Star-tinted mineral pigment relief, directional mica/chalk sheen & hue-safe HDR headroom (`packages/render/src/world-markings/decal.wgsl`):**
   - Added power-free native `wmf16`/`wmvec3` directional mineral sheen (`mineralSheen` via `ndoth^8` when `ndotl > 0 && sunVis > 0.001 && castShadow > 0`), modulated by `(1 - rough) * (1 - weather * 0.65)` so fresh trail wayfinders catch starlight while weathered paint flattens toward matte stone.
   - Star-tinted hemisphere ambient (`skyTint` mixed gently toward `frame.sunColor.rgb`), added stone-tooth crevice pigment relief (`pigmentRelief = mix(0.90, 1.10, grain)`), and clamped final HDR output with hue-preserving headroom (`hdrScale <= 3.0 / peak`) with zero `pow()`, zero derivatives, and strictly ordered `smoothstep(lo < hi)`.
2. **O'Neill Option B glass-strip exclusion & deterministic async pipeline settling (`packages/render/src/world-markings/pass.ts`):**
   - Exported `isWorldMarkingInOneillWindow(ring, pos, radiusM?)` normalizing both even (`bands: 6`) and odd (`bands: 3`) Option B cylinders via `windowBandPairCount(ring)` and `isOneillWindowStrip(ring, sNorm)` with a `(radiusM + 2 m) / circumferenceM` physical glass-edge pad.
   - Added backwards-compatible optional trailing `ring?: RingSpec | null` parameter to `packVisibleMarkingsInto(...)` so trail wayfinders stay strictly on habitable Land Strips on Option B cylinders (zero per-item cost on open rings / Option A).
   - Tracked in-flight `#warmSpecPipeline` promises in `#pendingSpecPromises` (cleaned in the same `.then` microtask), exposed `pendingSpecializedPipelineCount` and `async waitForPendingPipelines()` (woken cleanly on `destroy()`), and added defensive guards for `!ctx.frameUniforms`, `!ctx.encoder`, `!ctx.colorView`, `!ctx.depthView`, and `this.#ring ?? ctx.ring` with zero per-frame allocations in `encode()`.
3. **Tests (`packages/render/src/world-markings/pass.test.ts`, `packages/render/src/world-markings/pass.browser.test.ts`):**
   - Pinned `mineralSheen`/`pigmentRelief`/`hdrScale`, zero `pow()`/`dpdx`/`dpdy`/`fwidth` across `f32` and `f16` shaders, Option B even `6` & odd `3` glass-strip exclusion vs open-ring & Option A preservation, `pendingSpecializedPipelineCount` + `waitForPendingPipelines()` across resolve and mid-flight `destroy()`, and missing-resource skips.
   - Wired `await pass.waitForPendingPipelines()` and `f16` telemetry logging into the real Apple Metal 3 WebGPU browser suite.

## Verification & measurements

- `pnpm exec biome check packages/render/src/world-markings/`: **11 files checked, 0 issues**
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 checks PASS** (including `wgsl`, `perf-now`, `pr-quality-guards`)
- Node Vitest (`src/world-markings/{pass,atlas,wasm}.test.ts`, `src/frame/passes.test.ts`): **4/4 files, 19/19 PASS (`906 ms`, atlas build `1.04 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/world-markings/pass.browser.test.ts`): **2/2 PASS (`1,531 ms`, `0` GPU validation errors, `adapter=hardware`, `f16=true`, `ts=true`, `pendingSpecializedPipelineCount=0`)**
  - `1280×720` (HiFi, 64 decals): **`p50=0.122 ms`, `p95=0.126 ms`**
  - `1920×1080` (HiFi, 64 decals): **`p50=0.186 ms`, `p95=0.192 ms`**
  - `1280×720` (M1, 64 decals): **`p50=0.141 ms`, `p95=0.148 ms`**
  - `1920×1080` (M1, 64 decals): **`p50=0.226 ms`, `p95=0.234 ms`**
