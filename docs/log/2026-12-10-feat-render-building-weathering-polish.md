# 2026-12-10 — M5 Weathered Modular Shelter Rendering Polish (`?flags=building`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, `@bank-lip`)
- **Branch:** `antigravity/feat-render-building-weathering-polish`
- **Scope:** `packages/render/src/building/{building.wgsl,pass.ts,building.test.ts,pass.browser.test.ts}` + this log.

## Improvements
1. **World-Locked Object-Space Weathering Patina (`building.wgsl`):**
   - Fixed camera-relative weathering swimming (`floor(camRel.xy * 6.5)`) by passing scaled object-space architectural coordinates + deterministic instance seed via `@location(4) localMeta: vec4<f32>`.
   - Added foundation-grounding grime/moss gradient near wall bases, subtle architectural course-seam shadowing, and rain-streak weathering strictly gated by `BLDG_HAS_WEATHERING` and `weathering > 1e-4`.
2. **Warm Interior Shelter Bounce (`building.wgsl`):**
   - Added subtle non-flashing warm sheltered-interior bounce (`matMeta.w`) on enclosed modular shelter parts while preserving the guarded Blinn-Phong alloy specular highlight.
3. **Hardware `shader-f16`, Standalone HiFi-TAA Viewport, & Pipeline Settling (`pass.ts`):**
   - Added automatic `shader-f16` color-ALU mode (`buildBuildingShaderWgsl(useF16)`, `usingF16`) with `f32` fallback while keeping world/cylinder coordinates in `f32`.
   - Paired standalone `beginRenderPass` with `applySharedColorViewport(pass, fbW, fbH)` (`pr-quality-guards` clean, fixing scaled HiFi-TAA internal targets).
   - Added `waitForPendingPipelines()` so dynamic specialization settles cleanly without mid-capture races.

## Verification (Real Apple Metal 3 Hardware GPU)
- `biome check packages/render/src/building/`: **PASS (10 files, 0 issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `node tools/check/src/cli.ts`: **0 errors in `packages/render/src/building/**`** (`pr-quality-guards` clean)
- `@arcward/render` Node Vitest (`src/building/building.test.ts`, `src/building/wasm.test.ts`, `src/frame/passes.test.ts`): **PASS (3/3 files, 16/16 tests; `pack 1024 parts = 0.0382 ms`, `WASM pack 2048 parts = 0.0298 ms`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`src/building/pass.browser.test.ts`): **PASS (1/1 file, 3/3 tests, `1.99 s`, `0` GPU validation errors; `gpu.building 1080p 512 parts p50 = 0.1396 ms / p95 = 0.1442 ms`, `1440p 1024 parts p50 = 0.3046 ms`, `512 parts CPU frame = 0.1900 ms`, world-locked weathering patina visually verified)**
