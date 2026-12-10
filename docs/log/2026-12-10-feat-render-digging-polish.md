# 2026-12-10 — M3/M5 Digging Render Polish: Star-Tinted Excavation Fill, Overhang Crevice Bounce, Standalone HiFi-TAA Viewport & Pipeline Settling

- **Tool / Model:** Antigravity (`gemini-4-neon`, `@bank-lip`)
- **Branch:** `antigravity/feat-render-digging-polish`
- **Scope:** `packages/render/src/digging/{digging.wgsl,pass.ts,pass.test.ts}` + this log.

## Improvements
1. **Star-Tinted Excavation Skylight & Overhang Mineral Bounce (`digging.wgsl`):**
   - Tinted sculpted terrain `skyFillH` and `groundBounceH` smoothly with `frame.sunColor.rgb` (preserving neutral cool-blue night/vacuum baseline) so trenches and tunnels match amber/rose/blue host stars.
   - Added gentle warm mineral bounce (`warmCreviceH`) onto sculpted overhang ceilings (`Nh.z < 0`) in native `hf` (`f16` on Apple Metal 3).
2. **Standalone HiFi-TAA Viewport (`pass.ts`):**
   - Paired standalone `beginRenderPass` with `applySharedColorViewport(pass, fbW, fbH)` (`pr-quality-guards` clean, fixing scaled dynamic-resolution viewport mismatches when `prepassRan === false`).
3. **Deterministic Async Specialized Pipeline Settling (`pass.ts`):**
   - Tracked in-flight `#selectPrepassPipeline()` and `#selectLitPipeline()` promises in `#pendingSpecPromises` and exposed `async waitForPendingPipelines(): Promise<void>` (woken immediately on `destroy()` / `#releaseGpuResources()`).

## Verification (Real Apple Metal 3 Hardware GPU)
- `biome check packages/render/src/digging/`: **PASS (12 files, 0 issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `node tools/check/src/cli.ts`: **PASS (17/17 incl. `pr-quality-guards`)**
- `@arcward/render` Node Vitest (`pass.test.ts`, `atlas-pool.test.ts`, `surface-nets.test.ts`, `passes.test.ts`): **PASS (4/4 files, 32/32 tests; `32^3 noisy chunk best = 0.254 ms`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`src/digging/pass.browser.test.ts`): **PASS (1/1 file, 4/4 tests, `682 ms`, `0` GPU validation errors; `64-chunk warm frame CPU = 0.090 ms`)**
