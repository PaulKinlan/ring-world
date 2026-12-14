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

### Real Apple Metal 3 Whole-Page `2560x1440` High `ABBA` (`/r/amber-hollow?class=great&t=0.35&q=high&flags=perf-profiler`)

- **Hardware & Target:** Apple `metal-3` (`isFallbackAdapter: false`, `hasShaderF16: true`, `hasTimestampQuery: true`), settled canvas `2560x1440` (`dynresScale: 1`), `300` frame samples per run in a single Chromium browser (`A1 -> B1 -> B2 -> A2`) serving identical static `vite build` bundles (`A = origin/main` `inscriptions`, `B = PR #6026`):

| Run | Variant | `inscriptions` Coalesced | `gpu.inscriptions` p50 / p95 (ms) | `gpu.terrain` p50 / p95 (ms) | `gpuSum` p50 / p95 (ms) | `gpuFrame` p50 / p95 (ms) | Errors |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| `A1` | `A` (`origin/main`) | `false` (hosted `hifi-sky`, `arch-optics`) | 2.70 / 3.83 | 3.03 / 4.02 | 13.14 / 17.51 | 9.54 / 13.06 | 0 |
| `B1` | `B` (`PR #6026`) | **`true`** (in `terrain`) | **0 (eliminated)** | 2.77 / 4.96 | **8.04 / 12.91** | **6.77 / 11.69** | 0 |
| `B2` | `B` (`PR #6026`) | **`true`** (in `terrain`) | **0 (eliminated)** | 3.65 / 4.34 | **10.29 / 12.66** | **8.58 / 10.30** | 0 |
| `A2` | `A` (`origin/main`) | `false` (hosted `hifi-sky`, `arch-optics`) | 2.88 / 4.25 | 3.30 / 4.89 | 12.65 / 17.35 | 10.53 / 15.51 | 0 |

- **Paired Means:**
  - `gpu.inscriptions` standalone pass: `2.79 ms p50 / 4.04 ms p95` -> **`0 ms` (coalesced into `terrain`'s `sharedColorPass`)**.
  - `gpuSum`: `12.90 / 17.43 ms` -> **`9.17 / 12.79 ms`** (**`-3.73 ms` (`-28.9%`) p50**, **`-4.65 ms` (`-26.7%`) p95**).
  - `gpuFrame`: `10.04 / 14.29 ms` -> **`7.68 / 11.00 ms`** (**`-2.36 ms` (`-23.5%`) p50**, **`-3.29 ms` (`-23.0%`) p95**).

### Isolated Metal 3 Pass Timestamps (`packages/render/src/inscriptions/pass.browser.test.ts`, `64` in-frustum OBBs)

- `1920x1080` (`laptop`, `f16=true`, `drawn=64`): **`p50 = 0.1545 ms`, `p95 = 0.1682 ms`** (`cpu/frame = 0.4165 ms`).
- `2560x1440` (`hero`, `f16=true`, `drawn=64`): **`p50 = 0.2375 ms`, `p95 = 0.2510 ms`** (`cpu/frame = 0.5392 ms`).
- Real WebGPU coalesced test (`ro-host` `depthReadOnly: true`): `lastCoalesced === true`, `coalescedGpuPasses['ro-host']` contains `'inscriptions'`, `0` validation errors; behind-camera view turn culls to `0` draw calls.
