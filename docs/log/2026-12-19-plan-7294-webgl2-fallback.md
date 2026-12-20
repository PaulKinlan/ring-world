# 2026-12-19 — Non-WebGPU Mobile Fallback Architecture & Task Plan (#7294)

- Tool / role: antigravity (webgl2-architect)
- Issue: `#7294`
- Branch: `antigravity/plan-7294-webgl2-mobile-fallback`

## Summary

Completed the architecture audit, options comparison, proposed decision record, clickable question
for Paul, and Wave 61–64 task specs for `#7294` without dispatching or writing implementation code
(respecting the `no-auto` hold until Paul decides).

## Codebase & Evidence Inspected

- `docs/reviews/2026-12-19-android-webgpu.md` and issues `#7279`, `#7280`, `#7282`, `#7294`
- `docs/design/50-reach-more-machines.md`, `docs/questions/2026-12-18-compat-level.md`,
  `docs/design/06-open-decisions.md` (D5, D7), `docs/design/README.md`
- Render worker boundary and data contracts:
  - `packages/core/src/messages.ts`, `packages/core/src/frame-uniforms.ts`,
    `packages/core/src/worldgen.ts`, `packages/core/src/quality.ts`, `packages/core/src/budgets.ts`
  - `packages/render/src/worker.ts`, `packages/render/src/device/device.ts`,
    `packages/render/src/frame/renderer.ts`, `packages/render/src/frame/camera.ts`,
    `packages/render/src/terrain/cache.ts`, `packages/render/src/terrain/materials.ts`
- Web boot, fallback, chunking, and bridge wiring:
  - `apps/web/src/app.ts`, `apps/web/src/workers/render.ts`, `apps/web/src/workers/render-boot.ts`,
    `apps/web/src/workers/render-bridges-lazy.ts`, `apps/web/src/integration/worldgen-link.ts`,
    `apps/web/src/building/render-bridge.ts`
  - `apps/web/src/fallback/boot.ts`, `apps/web/src/gpu-help/classify.ts`,
    `apps/web/src/gpu-help/panel.ts`, `apps/web/src/mobile/quality/classify-fatal.ts`,
    `apps/web/src/mobile/quality/unsupported.ts`, `apps/web/src/compat-request/probe.ts`
  - `apps/web/dev/rolldown-chunks.ts`, `tools/check/src/layers.ts`, `tools/check/src/tasks.ts`,
    `tools/check/src/decisions.ts`, `tools/check/src/no-model-names.ts`

## Key Architectural Findings

1. **Zero duplicated simulation/worldgen**: `@arcward/sim`, `@arcward/worldgen`, `@arcward/audio`,
   `@arcward/input`, `@arcward/ui`, shared-world sync, and storage are already decoupled from
   WebGPU behind `MainToRender`/`RenderToMain`, `SnapshotBuffers`, `JobPool<GenJob, GenResult>`,
   and `BuildingRenderBatchPayload`.
2. **Byte-for-byte `FrameUniforms` UBO parity**: `FrameUniforms` (560 bytes / 140 floats of
   `mat4` and `vec4`) matches GLSL ES 3.00 `layout(std140)` directly.
3. **Sibling layer-6 package (`packages/render-webgl2`) guarantees 0 B WebGPU overhead**: Keeping
   WebGL2 out of `packages/render` prevents matching `render-core-shared`/`render-shared` chunk
   rules in `apps/web/dev/rolldown-chunks.ts` and avoids churning `packages/render`'s WebGPU browser
   test suite.
4. **HTML Canvas context-exclusivity split**: Pre-context failures (`!navigator.gpu`,
   `requestAdapter() === null`, `requestDevice()` rejection) happen before
   `offscreen.getContext('webgpu')`, so the same `OffscreenCanvas` can bind `'webgl2'` directly
   inside the render worker without restarting `sim`/`worldgen`. Post-context `device-lost`
   requires a fresh `<canvas>` / `?renderer=webgl2` remount.
5. **Core WebGL2 only (zero extensions)**: `R32F` heights sampled via vertex-stage `texelFetch`
   plus `RGBA8` baked material and `RG8_SNORM` slopes fit 64 tile slots in ~2.8 MB VRAM without
   requiring `OES_texture_float_linear`.

## Deliverables Written

- `docs/design/78-non-webgpu-mobile-fallback.md` (registered in `docs/design/README.md`)
- `docs/decisions/2026-12-19-non-webgpu-mobile-fallback.md` (`Status: proposed`)
- `docs/questions/2026-12-19-non-webgpu-mobile-fallback.md` (`Status: open`, options a/b/c for Paul)
- `docs/tasks/contract-webgl2-backend.md` (Wave 61, S)
- `docs/tasks/webgl2-backend-core.md` (Wave 62, M)
- `docs/tasks/webgl2-terrain-sky.md` (Wave 63, M)
- `docs/tasks/webgl2-props-water.md` (Wave 63, M)
- `docs/tasks/webgl2-web-fallback-wiring.md` (Wave 64, M)

## Verification

- `pnpm tasks`: verified Waves 61–64 dependency DAG renders cleanly with zero schema errors or cycles.
- `pnpm check`: verified all repo checks (`layers`, `imports`, `determinism`, `task files`, `decisions`, `no-model-names`, `pr-quality-guards`, `ratchets`, etc.) and affected checks pass on the committed head (exact commit SHA and elapsed line recorded in the PR check comment).

## 2026-12-20 Ratification Update

- Paul Kinlan ratified **Option A** (scoped lazy-loaded raw WebGL2 traversal renderer in
  `@arcward/render-webgl2`, Waves 61–64) on 2026-12-20.
- Updated `docs/decisions/2026-12-19-non-webgpu-mobile-fallback.md` to `Status: accepted`,
  `docs/questions/2026-12-19-non-webgpu-mobile-fallback.md` to `Status: answered`, aligned
  `docs/design/78-non-webgpu-mobile-fallback.md`, `docs/design/README.md`,
  `docs/design/06-open-decisions.md` (D5 narrow fallback amendment), and lifted the pre-decision
  hold notes across the 5 Wave 61–64 task files.
