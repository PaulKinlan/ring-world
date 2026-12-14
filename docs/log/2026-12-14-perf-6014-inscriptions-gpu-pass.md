# Optimize `InscriptionPass` (`gpu.inscriptions`) for `1440p` High (#6014)

- **Date:** 2026-12-14
- **Issue:** `#6014`
- **Owner:** `@render-post` (`[antigravity gemini-4-hydrogen]`)
- **Design refs:** [08-performance-and-observability](../design/08-performance-and-observability.md), [28-lore-and-discovery](../design/28-lore-and-discovery.md), [34-rendering-pipeline](../design/34-rendering-pipeline.md)

## Root Cause

`InscriptionPass` (`order = 255`, between `fauna` `250` and `sky` `260`) previously always opened a standalone `beginRenderPass` (`loadOp: 'load'`, `storeOp: 'store'`, `depthReadOnly: true`). Because `order 255` sits inside the `[OPAQUE_SKY_COALESCE_START_ORDER, PASS_ORDER.sceneCopy)` coalesced band, every frame with active inscriptions (`4+` nearby plaques on bare `1440p` High starts since `lore-decoder` became default-on):

1. Flushed the active `ColorPassCoalescer` TBDR tile pass (`2429x1518` `rgba16float` stored to DRAM).
2. Opened a standalone full-screen load/store render pass (`gpu.inscriptions` `1.52–2.03 ms p50`, up to `3.00 ms p95`), forcing `sky` (`260`) to reload color and depth targets again right afterward.
3. Packed and drew all decals within `180 m` regardless of camera view frustum, opening/drawing even when all nearby inscriptions lay behind the camera or outside the viewport.

## Changes

1. **`ColorPassCoalescer` TBDR Coalescing (`packages/render/src/inscriptions/pass.ts`):**
   - When `hifiCtx.sharedColorPass` is active with `shared.hasDepth && shared.hasReadOnlyDepth === true` (High quality with `prepassRan === true`), `InscriptionPass.encode()` now draws directly into `shared.encoder` via `applySharedColorViewport(...)`, eliminating the standalone `rgba16float` + `depth32float` load/store pass break.
   - Added `lastCoalesced` diagnostic property (`false` when falling back to standalone `depthReadOnly: true` render pass if `sharedColorPass` is absent, depthless, or writable-depth so WebGPU never pairs `depthTex` in `@group(0)` with a writable depth attachment).
2. **Zero-Allocation CPU Frustum Culling (`packages/render/src/inscriptions/batch.ts`, `pass.ts`):**
   - Added `InscriptionFrustum`, `createInscriptionFrustum()`, and `updateInscriptionFrustum(...)` matching `packages/render/src/frame/camera.ts:viewProjection` (plus `0.02` tan-padding for TAA jitter safety) and exact bounding-sphere plane margin `boundR * hypot(1, tanHalf)`.
   - Added optional `frustum` parameter to `packVisibleInscriptionsInto(...)` (backward-compatible for callers omitting `frustum`) and `spreadHalfAngleRad` optional parameter to `generateProceduralInscriptions(...)`.
   - When all nearby inscriptions fall outside the camera frustum, `encode()` skips buffer uploads and draw calls completely (`lastVisibleCount = 0`, `lastDrawCalls = 0`).
3. **Tests (`packages/render/src/inscriptions/{inscriptions.test.ts,pass.browser.test.ts}`):**
   - Added unit coverage for read-only-depth `sharedColorPass` coalescing, writable/depthless `sharedColorPass` fallback, frustum culling (including near-plane straddling zero-false-cull coverage and behind-camera skip), and browser WebGPU `sharedColorPass` coalesced rendering + behind-camera `0`-draw check.

## Measurements

### Off-GPU Checks (`--browser=none`)

- Pending full `pnpm check --strict --browser=none` run after log commit.

### Real Apple Metal 3 `1440p` High `ABBA` Verification

- Pending `[chromium-slot]` real Metal 3 `ABBA` capture on `macbook-great-bare-high` / `/r/amber-hollow?class=great&q=high` (`2560x1440` High) and `@arcward/render` `pass.browser.test.ts` timestamps.
