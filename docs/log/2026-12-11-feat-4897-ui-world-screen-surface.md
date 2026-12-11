# 2026-12-11 — `ui-world-screen-surface` (#4897, W4 Screens in the world)

- **Agent:** `[antigravity gemini-pro]`
- **Issue:** `#4897` (`docs/tasks/ui-world-screen-surface.md`, design `docs/design/44-screens-in-the-world.md`)
- **Flag:** `?flags=world-screens` (`WORLD_SCREENS_FLAG`)
- **Owns:** `packages/ui/src/world-screens/**` (+ `@generated` export line in `packages/ui/src/index.ts` via `exports-cli.ts`)

## Step 1: HTML-in-Canvas Explainer & Origin Trial Findings

Checked against the live WICG explainer (`https://raw.githubusercontent.com/WICG/html-in-canvas/main/README.md`) and Chromium Origin Trial update notes (`https://developer.chrome.com/blog/html-in-canvas-ot-changes`, updated 2026-09-29 UTC; Origin Trial `HTMLInCanvas` extended through Chrome 160):

### Current API & Breaking Changes (Chrome 150 -> 155 -> 160+)
1. **Canvas Opt-In Attribute & Subtree Marking:**
   - **Pre-155 / compatibility:** `<canvas layoutsubtree>` (still tested in `packages/ui/src/panels/survey-callouts/html-in-canvas.ts`).
   - **Chrome 155+ current spec:** `<canvas content="drawable">` (`HTMLCanvasElement.prototype.content`, values `"fallback" | "drawable"`), plus `drawable` attribute on descendant subtrees so containers & nested controls render/isolate cleanly.
2. **Paint Synchronization:**
   - `canvas.onpaint` / `'paint'` event (`CanvasPaintEvent.changedElements`) fires during `update-the-rendering` immediately after layout/paint preparation, once DOM snapshots are locked.
   - `canvas.requestPaint()` forces a `paint` event during the next rendering opportunity.
3. **Worker / `OffscreenCanvas` Snapshot Route (`docs/design/14-threads-and-workers.md`):**
   - `const img = canvas.captureElementImage(element)` acquires a transferable **`ElementImage`** (`[Exposed=(Window,Worker), Transferable]`, `.close()`, natural grid size via `canvas.getElementImageDefaultSize(...)` / `offscreen.getElementImageDefaultSize(...)`).
   - Can be transferred via `worker.postMessage({ image }, [image])` to the Render Worker owning the `OffscreenCanvas` / `GPUDevice`.
4. **WebGPU Texture Upload Methods (evolution across Chrome milestones):**
   - **Pre-150:** `GPUQueue.copyElementImageToTexture(element, width, height, { texture })`
   - **Chrome 150–154:** `GPUQueue.copyElementImageToTexture({ source }, { destination: { texture }, width, height })`
   - **Chrome 155+ current spec:** **`GPUQueue.drawElementImageToTexture({ source, sourceX, sourceY, sourceWidth, sourceHeight }, { texture, size: { width, height } })`**, accepting either live `Element` (main-thread WebGPU) or transferred `ElementImage` (Render Worker WebGPU!).
   - **WebGL sibling:** `gl.texElementSubImage2D` (pre-allocated) replacing `texElementImage2D`.
   - **2D Context bridge fallback:** `ctx2d.drawElementImage(elementOrElementImage, dx, dy, dwidth, dheight)` (returns `void` in 155+, automatically updating 2D hit-testing unless `{ preserveElementGeometry: true }`).
5. **3D Hit-Testing & Accessibility Sync:**
   - Because 3D shaders warp quads arbitrarily, 3D WebGPU/WebGL contexts synchronize DOM hit-test geometry & accessibility bounds via `canvas.updateElementGeometry(el, { canvasTransform, canvasClip, preserveHitTestOrder })` / `offscreen.updateElementGeometry(elementImage, ...)` + `clearElementGeometry(...)`.

## Implementation Summary

- **`packages/ui/src/world-screens/types.ts`**: Public contracts (`WORLD_SCREENS_FLAG`, `WORLD_SCREEN_UPDATE_BUDGET_MS = 0.3`, `WorldScreenOptions`, `WorldScreenHandle`, `WorldScreenTextureSource`, `WorldScreenTransferFrame`, `WorldScreenRoute`).
- **`packages/ui/src/world-screens/worker.ts`**: Zero-DOM worker-safe WebGPU upload helper (`drawSourceToWebGpuTexture`, `uploadWorldScreenFrame`) supporting Chrome 155+ `drawElementImageToTexture`, Chrome 150–154 `copyElementImageToTexture` dict, legacy 4-arg fallback, and `ImageBitmap` `copyExternalImageToTexture` fallback.
- **`packages/ui/src/world-screens/html-in-canvas.ts`**: Confines all experimental HTML-in-canvas probes/bindings behind `probeWorldScreenSupport`, ref-counted `content="drawable"` / `layoutsubtree` attachment, `MutationObserver` + `'paint'` invalidation, `captureFrame()` (`ElementImage` or scratch `ImageBitmap`), and safe failure fallback.
- **`packages/ui/src/world-screens/pointer.ts`**: Pure + DOM `(u, v)` -> element hit resolution (`dispatchWorldScreenPointer`, `findFirstFocusable`) across both HTML-in-canvas and overlay panel layouts.
- **`packages/ui/src/world-screens/panel-fallback.ts`**: Accessible plain-panel host (`openAsPanel()`, zero `innerHTML`, zero `!important`, zero `.aw-ui[hidden]`, `>= 36×36 px` close button, `.aw-clean` / `prefers-reduced-motion` / `forced-colors` support) moving the exact same live `element`.
- **`packages/ui/src/world-screens/screen.ts`**: `createWorldScreen({ element, widthPx, heightPx, ... })` implementation.
- **`packages/ui/src/world-screens/workbench.html` & `workbench.ts`**: Spinning WebGPU 3D quad workbench showing a live `512 × 384` interactive card and measuring update cost.

## Empirical Chrome Verification & `512 × 384` Update Cost (Step 4 Gate)

Measured on real **Apple `metal-3` GPU** across all three local Chrome channels (`--enable-unsafe-webgpu`, `headless: true`, verifying `default`, `--enable-blink-features=CanvasDrawElement`, and `--enable-experimental-web-platform-features`):

| Channel | Version | Default Enabled | Main `drawElementImageToTexture` (`512×384`) | Dedicated Host `OffscreenCanvas` -> Worker `drawElementImageToTexture` while Presenting | Worker Device Lost / Errors |
| --- | --- | --- | --- | --- | --- |
| Google Chrome for Testing | `159.0.8154.6` (`159.0.0.0`) | Yes (`content="drawable"`, `onpaint`, `captureElementImage`, `drawElementImageToTexture`, `updateElementGeometry`) | **`p50 = 0.00 ms`, `p95 = 0.10 ms`** | `workerDrawOnly p50 = 0.10 ms`; roundtrip `p50 = 0.10 ms`, `p95 = 0.30 ms` | `0` (`workerPresentingOk = true`) |
| Google Chrome | `160.0.8195.20` (`160.0.0.0`) | Yes | **`p50 = 0.00 ms`, `p95 = 0.20 ms`** | `workerDrawOnly p50 = 0.10 ms`; roundtrip `p50 = 0.20 ms`, `p95 = 0.30 ms` | `0` (`workerPresentingOk = true`) |
| Google Chrome Canary | `161.0.8213.0` (`161.0.0.0`) | Yes | **`p50 = 0.10 ms`, `p95 = 0.10 ms`** | `workerDrawOnly p50 = 0.10 ms`; roundtrip `p50 = 0.20 ms`, `p95 = 0.40 ms` | `0` (`workerPresentingOk = true`) |

### Key Architecture & Step 4 Verdict (`<= 0.3 ms` Budget PASS)

1. **Worker transfer rule confirmed empirically:** `captureElementImage(el)` -> `postMessage([ElementImage])` -> Worker `GPUQueue.drawElementImageToTexture({ source: elementImage }, { texture, size })` succeeds cleanly with **zero device loss (`workerPresentingOk = true`)** when the host `<canvas content="drawable">` is transferred via `transferControlToOffscreen()` to the Render Worker and receives `hostOffscreen.getContext('webgpu')` on the worker's `GPUDevice`, and `captureElementImage` runs inside `onpaint`.
2. **Budget verdict:** **`0.10 ms` median GPU queue upload (`<= 0.3 ms` Step 4 gate PASS across Chrome 159/160/161)**, and **`0.10–0.20 ms` median full capture+transfer+draw**; workbench spinning-quad (`workbench.html?bench=1`, `60` frames) measured `p50 = 0.00 ms`, `p95 = 0.10 ms`, live HUD `update = 0.100–0.200 ms` (`route=webgpu-element-image`, `variant=chrome-155-draw`).
3. **`#4898` (`render-world-screens`) unblocked:** proceed with dedicated transferred host `OffscreenCanvas` + `uploadWorldScreenFrame` on Render Worker.
4. **Verified Workbench Screenshots (`docs/log/2026-12-11-feat-4897-ui-world-screen-surface/`):**
   - `workbench-ChromeForTesting-159-default.png`: live `512 × 384` interactive card textured onto 3D spinning WebGPU quad (`update=0.100 ms`).
   - `workbench-Chrome-160-default.png`: live `512 × 384` interactive card textured onto 3D spinning WebGPU quad (`update=0.200 ms`).
   - `workbench-ChromeCanary-161-default.png`: verified on Chrome Canary 161.
   - `workbench-fallback-panel.png`: tested under `--disable-blink-features=CanvasDrawElement` (`supported=false route=panel-fallback panelOpen=true`), confirming interactive controls (`Clicks: 1`) on the exact same live DOM node in the plain-panel fallback.
