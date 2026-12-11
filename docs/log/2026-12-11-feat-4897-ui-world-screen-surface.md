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

## Empirical Chrome Verification & `512 × 384` Update Cost

- Local Chrome versions present:
  - `Google Chrome for Testing 159.0.8154.6` (Playwright chromium-1255)
  - `Google Chrome 160.0.8195.20`
  - `Google Chrome Canary 161.0.8213.0`
- Empirical runtime probe & `512 × 384` measurement (Chrome 159/160/161 + Render Worker transfer + spinning quad screenshot): *pending `[chromium-slot]` + `[gpu-lock]` turn (see next check).*
