# 78. Non-WebGPU Mobile Fallback Renderer (Architecture & Task Plan)

Status: **accepted (Option A ratified by Paul Kinlan on 2026-12-20)** — issue `#7294`,
answered question `docs/questions/2026-12-19-non-webgpu-mobile-fallback.md`, accepted decision
`docs/decisions/2026-12-19-non-webgpu-mobile-fallback.md`. Waves 61–64 are ready for
implementation behind `?flags=webgl2-fallback`.

Builds on: `04-rendering.md`, `05-architecture.md`, `06-open-decisions.md` (D5, D7),
`14-threads-and-workers.md`, `30-accessibility.md`, `32-telemetry-privacy.md`,
`34-rendering-pipeline.md`, `50-reach-more-machines.md`, `67-ui-house-style.md`.
Evidence behind it: `docs/reviews/2026-12-19-android-webgpu.md`,
`docs/questions/2026-12-18-compat-level.md`, issues `#7279`, `#7280`, `#7282`, `#7294`.

---

## 1. Problem & Confirmed Evidence

Real-device testing and production diagnostics exposed a gap that WebGPU-only hardening cannot close:

1. **Adapter-null Android Chrome devices (`#7279`, `#7280`).** On Paul's Samsung Android
   device running Chrome 159, `navigator.gpu` is present in both the page and the render
   worker, yet `requestAdapter()` returns `null` across all four option sets
   (`powerPreference: 'high-performance'`, `{}`, `powerPreference: 'low-power'`, and
   `forceFallbackAdapter: true`).
2. **Upstream browser blocklists & OS floors (`docs/reviews/2026-12-19-android-webgpu.md`).**
   Chromium explicitly blocklists Samsung Xclipse GPUs in `webgpu_blocklist_impl.cc`, and
   enforces an Android 12 Vulkan floor for Arm Mali and Qualcomm Adreno. Samsung Internet and
   Android WebView embedders also vary widely in whether WebGPU adapters are exposed.
3. **WebGPU Compatibility Mode rescued zero visitors (`docs/questions/2026-12-18-compat-level.md`).**
   A full week of `web.gpu.compat` probing (`apps/web/src/compat-request/probe.ts`) recorded
   12 visitors with no WebGPU adapter and `0` with `found: true` under
   `featureLevel: 'compatibility'`.
4. **Current non-WebGPU UX is non-playable.** Issue `#7282` made startup failures honest and
   actionable (`apps/web/src/gpu-help/`, `apps/web/src/mobile/quality/unsupported.ts`), and
   `?flags=preview-fallback` (`apps/web/src/fallback/boot.ts`) provides a standalone Canvas2D
   horizon + Web Audio postcard. Neither lets a visitor on an affected phone walk, fly,
   survey, view shared links in 3D, or enter shared worlds.

Meanwhile, Arcward's thread architecture (`14-threads-and-workers.md`) already isolates
simulation (`@arcward/sim`), procedural worldgen (`@arcward/worldgen`), audio
(`@arcward/audio`), input (`@arcward/input`), and DOM HUD (`@arcward/ui`) from WebGPU. Only
the render worker (`apps/web/src/workers/render.ts` -> `@arcward/render`) speaks WebGPU.

---

## 2. Architecture Options Comparison

Issue `#7294` asks for a direct, honest comparison of three paths before committing
engineering time. None of these promises visual parity with the 16-pass M1.5 WebGPU stack
(`34-rendering-pipeline.md`), and none introduces a third-party 3D engine.

| Dimension | Option A (Recommended): Scoped Lazy-Loaded Raw WebGL2 Traversal Renderer | Option B: Expanded 2D/Canvas Atlas & Photo-Preview Fallback | Option C: Explicit Unsupported Hardware Mode + Actionable Guidance |
| --- | --- | --- | --- |
| **Player experience** | Real 3D first-person traversal (walk, fly, survey, shared links, shared worlds, modular buildings, touch controls, full audio & HUD) at a reduced 30 fps mobile tier. | Interactive 2D ring atlas, coordinate explorer, panoramic horizon postcard (`apps/web/src/fallback/`), ring soundscape, and link sharing. No 3D movement or gameplay. | Clear, honest error card (`apps/web/src/gpu-help/`, `apps/web/src/mobile/quality/unsupported.ts`) with platform guidance and copy-link actions (status quo from `#7282`). |
| **Estimated size & timeline** | **Size L** (5 PRs across Waves 61–64: 1×S + 4×M, ~1.5–2 weeks across parallel agents + real-Android sign-off). | **Size M** (2–3 PRs, ~3–5 days). | **Size S / 0** (already shipped in `#7282`; minor copy updates only). |
| **Visual bar** | Honest low-tier 3D: curved ring arch & day/night sky, heightmapped biome-tinted terrain with horizon fog, ocean/inland water surface, simplified instanced buildings/landmarks. Clearly badged `Compatibility 3D (WebGL2)`. | Clean 2D graphic postcard + top-down atlas; avoids any low-fi 3D look entirely. | No world rendering; error/help card only. |
| **Bundle impact on WebGPU users** | **0 B** on WebGPU cold boot and render worker (`@arcward/render-webgl2` is a separate workspace package loaded via dynamic `import()` only on fallback or `?renderer=webgl2`). | **0 B** on WebGPU cold boot (lazy-imported like `apps/web/src/fallback/boot.ts`). | **0 B**. |
| **Maintainability & blast radius** | Contained to a small 4-pass sibling package (`packages/render-webgl2`, ~2–3k LOC) consuming frozen `@arcward/core` contracts (`MainToRender`, `FrameUniforms`, `TileData`, `OverviewData`, `BuildingRenderBatchPayload`). Zero edits to WebGPU passes; zero coupling to `packages/render` browser test suite. | Very low (~500–800 LOC in `apps/web/src/fallback/`). | Near zero. |
| **Alignment with D5 (`0012`)** | **Amends D5 cleanly**: keeps raw WebGPU as the primary renderer and preserves zero third-party rendering engines; adds a strictly scoped in-house raw WebGL2 fallback only when WebGPU cannot start. | Keeps D5 strictly WebGPU-only for 3D. | Keeps D5 strictly WebGPU-only. |
| **Reversibility** | High: gated behind `?flags=webgl2-fallback` / `?renderer=webgl2` until real-Android sign-off; removable by deleting one package + one flag + one worker boot hook. | High: isolated in `apps/web/src/fallback/`. | Already live. |

### Recommendation

**Choose Option A (Scoped Lazy-Loaded Raw WebGL2 Traversal Renderer).**

- Option C leaves Samsung Xclipse and adapter-null Android visitors with a dead end even when
  their device has a fast hardware WebGL2 GPU (GLES 3.0+).
- Option B improves the non-WebGPU landing experience, yet still cannot answer the core
  problem in `#7294`: making Arcward *playable* on phones where `requestAdapter()` returns
  `null`. (Note: existing `?flags=preview-fallback` remains as the last-resort fallback if a
  device lacks *both* WebGPU and WebGL2.)
- Option A reuses 100% of `@arcward/sim`, `@arcward/worldgen`, `@arcward/audio`,
  `@arcward/input`, `@arcward/ui`, shared-world sync, and storage with **0 B** added to
  WebGPU users, while staying strictly bounded to 4 minimal GLSL ES 3.00 passes so it never
  becomes a parallel clone of the 160-pass WebGPU renderer.

---

## 3. Option A Architecture & Technical Contract

### 3.1 Package & Layer Isolation (`@arcward/render-webgl2`, Layer 6)

The WebGL2 backend lives in a dedicated sibling workspace package,
**`packages/render-webgl2`** (`@arcward/render-webgl2`), at **layer 6** — the same layer as
`@arcward/render` (`tools/check/src/layers.ts`):

- **Allowed dependencies**: `@arcward/core`, `@arcward/transport`, `@arcward/obs`,
  `@arcward/content`, `@arcward/ringspec`, `@arcward/light` (layers 0–5 only).
- **Forbidden dependencies**: NEVER imports `@arcward/render` (same layer 6) and NEVER
  imports `@arcward/worldgen` or `@arcward/sim`.
- **Single package export**: `"exports": { ".": "./src/index.ts" }`, `"sideEffects": false`
  (satisfying `tools/check/src/layers.ts`).
- **Zero third-party libraries**: Raw WebGL2 (`WebGL2RenderingContext`) and GLSL ES 3.00
  shaders only.

**Why a sibling package instead of `packages/render/src/webgl2/**`:**

1. **Zero blast radius on `packages/render` browser tests.** Under `pnpm check`, browser
   tests run per modified package. Isolating WebGL2 in `packages/render-webgl2` keeps
   WebGL2 PRs out of `packages/render`'s heavy WebGPU test suite and keeps WebGPU PRs from
   re-running WebGL2 tests.
2. **Guaranteed Rolldown chunk isolation (`apps/web/dev/rolldown-chunks.ts`).** Existing
   worker chunk regexes match `packages/render/src/**` into `render-core-shared`,
   `render-shared`, and `render-stage2-shared`. A separate package cannot accidentally match
   those groups or leak bytes into WebGPU cold boot.
3. **Clean parallel `owns`.** Each implementation wave owns disjoint subdirectories under
   `packages/render-webgl2/src/**`.

### 3.2 Zero-KB Dynamic Chunk Boundary & Capability Detection

WebGPU users must pay **0 B** (network transfer, parse, and memory) for WebGL2 code.

```text
apps/web/src/app.ts
  │
  ├─ Check URL override (?renderer=webgl2 | ?renderer=webgpu) & flag (?flags=webgl2-fallback)
  ├─ If !navigator.gpu AND webgl2-fallback enabled:
  │     boot render worker with RenderInit.backend = 'webgl2'
  └─ Else:
        boot render worker with RenderInit.backend = 'auto' (if flag enabled) or 'webgpu'
            │
            ▼
apps/web/src/workers/render.ts
  ├─ backend === 'webgl2'  ──► dynamic import('./render-webgl2-boot.ts')  ──► @arcward/render-webgl2
  └─ backend === 'webgpu' | 'auto'
        └─ dynamic import('./render-boot.ts')  ──► @arcward/render (WebGPU)
              ├─ createGpu() succeeds ──► normal WebGPU path (0 B of WebGL2 loaded)
              └─ createGpu() fails BEFORE offscreen.getContext('webgpu')
                    (NoWebGpuError: worker-unavailable | no-adapter | adapter-request | device-create)
                    └─ If backend === 'auto':
                          dynamic import('./render-webgl2-boot.ts') on the SAME untouched OffscreenCanvas!
```

#### Critical HTML Canvas Context-Exclusivity Constraint

Per the HTML Canvas specification, once `offscreen.getContext('webgpu')` returns a non-null
context, that `OffscreenCanvas` can **never** later return a `'webgl2'` context (subsequent
calls return `null`). Therefore fallback triggers split into two distinct paths:

1. **Pre-context failure (primary Android case — `!navigator.gpu`, `requestAdapter() === null`,
   `requestAdapter` rejection, or `requestDevice` rejection):**
   - `packages/render/src/device/device.ts` (`createGpu()`) runs **before**
     `offscreen.getContext('webgpu')` is invoked in `packages/render/src/frame/output.ts`.
   - Because no context has been bound to `OffscreenCanvas` yet, `render.ts` catches the
     pre-context failure, tears down the partial WebGPU state, dynamically imports
     `./render-webgl2-boot.ts`, binds `offscreen.getContext('webgl2', ...)`, and replays the
     initial `RenderInit` + `setRing` + `worldgen` ports without restarting `sim` or
     `worldgen` workers.
2. **Post-context failure (`canvas-context` configure failure or unrecoverable `device-lost`
   after `getContext('webgpu')` succeeded):**
   - The transferred `OffscreenCanvas` is permanently tied to WebGPU.
   - The render worker posts `fatal` as today. When `webgl2-fallback` is enabled, `app.ts`
     either offers a one-tap `"Continue in Compatibility 3D (WebGL2)"` action (re-navigating
     with `?renderer=webgl2` or replacing `<canvas id="game">` with a fresh DOM `<canvas>`,
     transferring a new `OffscreenCanvas`, and spawning the WebGL2 render worker while
     keeping `sim` alive).
3. **Double failure (`webgl2` context also unavailable or lost unrecoverably):**
   - Emits `obs.event('render.backend', { backend: 'none', trigger: 'webgl2-unavailable', ... })`
     and falls back cleanly to the existing `#7282` unsupported/help card (`apps/web/src/gpu-help/`
     / `apps/web/src/mobile/quality/unsupported.ts`) with a link to `?flags=preview-fallback`.

### 3.3 Shared Worker Protocol & Data Flow (Zero Duplicated Sim/Worldgen)

The WebGL2 worker implements the **exact same `WorkerScope` protocol** as `@arcward/render`:

- **Additive `@arcward/core` contract (`contract-webgl2-backend`)**:
  - `RenderInit`: optional `backend?: 'auto' | 'webgpu' | 'webgl2'` (absent defaults to `'webgpu'`).
  - `RenderToMain` (`'ready'`): optional `backend?: 'webgpu' | 'webgl2'` and
    `fallbackReason?: 'forced' | 'no-webgpu' | 'no-adapter' | 'adapter-request' | 'device-create' | 'device-lost'`.
  - `RenderBackend` union type and `RENDER_BACKEND_EVENT = 'render.backend'` telemetry name.
- **View & Input Snapshots**: Reads `SnapshotBuffers` (`SharedArrayBuffer` or `MessagePort`
  copy fallback) through `@arcward/transport` `SnapshotReader` identically to
  `packages/render/src/worker.ts`.
- **Worldgen Streaming**: Reuses `apps/web/src/integration/worldgen-link.ts` (`linkWorldgen`)
  unmodified! The WebGL2 renderer exposes pass duck-types that `linkWorldgen` already checks:
  - Terrain pass implements `setJobPool(pool)` and `sampleResidentHeight(...)`.
  - Sky pass implements `uploadOverview(data: OverviewData)`.
  - Water pass implements `setWaterTile(...)` / `clearWaterTiles()`.
  - Building pass implements `setBuildingBatch(batch: BuildingRenderBatchPayload | null)` so
    `apps/web/src/building/render-bridge.ts` works with zero changes.
- **Frame Uniforms (`@arcward/core/src/frame-uniforms.ts`)**:
  - `FrameUniforms` is 560 bytes (`140` floats), composed exclusively of `mat4x4<f32>` and
    `vec4<f32>` fields — **byte-for-byte identical to GLSL ES 3.00 `layout(std140)`**!
  - `writeFrameUniforms(values, scratchF32)` writes directly into a single WebGL2 UBO
    (`gl.bufferSubData(gl.UNIFORM_BUFFER, 0, scratchF32)`), bound to binding point `0` across
    all 4 passes.
  - **Depth convention difference**: WebGPU uses reversed-Z infinite far (`NEAR_M = 0.05`,
    NDC Z `[0, 1]`). WebGL2 on mobile GLES 3.0 uses standard NDC Z `[-1, 1]` with a 24-bit
    depth buffer (`DEPTH_COMPONENT24`). The WebGL2 camera helper builds a standard-Z
    perspective matrix (`NEAR_M = 0.25`, `FAR_M = 65_536`) in camera-relative local coordinates
    (`x = +s`, `y = +u`, `z = +h`) matching `packages/render/src/frame/camera.ts`'s handedness
    and yaw/pitch conventions (`frontFace = gl.CW` with `gl.CULL_FACE` matching decision
    `2026-12-08-render-pass-conventions`).
- **Material Palette (`@arcward/content`)**:
  - Reads `materials` from `@arcward/content` directly and bakes the exact same 256-entry
    sRGB albedo + linear roughness palette (`packTerrainMaterialsRgba8Srgb` equivalent).

### 3.4 Scoped 4-Pass Mobile WebGL2 Pipeline

To keep code small, maintainable, and fast on mid-tier Android GPUs (Adreno, Mali, Xclipse)
and SwiftShader, the WebGL2 renderer contains **only 4 passes** and requires **zero optional
WebGL2 extensions** (pure WebGL2 / GLES 3.00 core):

1. **Pass 1 — Sky, Star & Curved Ring Arch (`packages/render-webgl2/src/sky/`)**
   - Fullscreen triangle (`gl.drawArrays(gl.TRIANGLES, 0, 3)`), depth test OFF, depth write OFF.
   - Samples `OverviewData` uploaded as an `RGBA8` albedo+water-mask `TEXTURE_2D` (`LINEAR`
     wrap along `s`, clamp along `u`) plus an `R32F` height `TEXTURE_2D` (`NEAREST` / `texelFetch`).
   - Evaluates the analytic cylindrical ring intersection in camera-relative space using
     `FrameUniforms.ring`, `cameraRing`, `sunDir`, `sunColor`, and `light[4]` (`@arcward/light`
     Schemes A/B/C), drawing the overhead ring arch, star disc, Rayleigh/Mie horizon gradient,
     and day/night terminator. Because sky+arch is depthless, the arch renders cleanly out to
     `10^8 m` with zero 24-bit depth precision issues.
2. **Pass 2 — Curved-Ring Terrain Tiles (`packages/render-webgl2/src/terrain/`)**
   - Depth test ON (`gl.LEQUAL`), depth write ON, back-face culling ON.
   - **Fixed-capacity 64-slot LRU `TEXTURE_2D_ARRAY` tile cache** (~2.8 MB VRAM total):
     - Height array: `67×67×64` `R32F` (`NEAREST`, sampled in vertex shader via core WebGL2
       `texelFetch` — requires zero float-filtering extensions!).
     - Baked material array: `65×65×64` `SRGB8_ALPHA8` (or `RGBA8` with manual sRGB decode),
       hardware `LINEAR` filtered, storing `@arcward/content` albedo + roughness.
     - Slope array: `65×65×64` `RG8_SNORM` (dimensionless `dh/ds`, `dh/du` baked on tile
       upload for crisp per-pixel normals without 4× fragment height fetches).
   - **Geometry**: One shared static indexed grid VBO/IBO (`33×33` vertices for distant LODs,
     `65×65` for immediate LOD0 ring around the camera) with skirt vertices to hide T-junction
     cracks between LODs.
   - **Shading**: Camera-relative ring curvature displacement in vertex shader (`dTheta = dx / R`),
     directional sun N·L + hemisphere sky/ground ambient + subtle season tint (`FrameUniforms.season`)
     + exponential distance horizon fog matching Pass 1's horizon colour so the `8–16 km`
     terrain draw radius blends smoothly into the sky/arch.
3. **Pass 3 — Ocean & Inland Water Surface (`packages/render-webgl2/src/water/`)**
   - Depth test ON, depth write OFF, alpha blending ON (`SRC_ALPHA, ONE_MINUS_SRC_ALPHA`).
   - Draws wet tiles from `TileData.waterSurface` / `TileData.waterKind` plus a lightweight
     curved datum ocean ring (`h = WATER_LEVEL_M`) extending to the fog horizon.
   - Analytic water shading: animated 2-octave procedural ripple normal, Schlick Fresnel
     blending deep/shallow water tint with sky horizon colour, directional sun specular
     highlight, and horizon fog.
4. **Pass 4 — Simplified Instanced Props & Modular Buildings (`packages/render-webgl2/src/props/`)**
   - Depth test ON, depth write ON.
   - Consumes `BuildingRenderBatchPayload` via `attachBuildingRenderBridge` (`setBuildingBatch`)
     and notable landmark/cairn beacons.
   - Renders catalogued building part archetypes and landmark beacons via low-poly unit
     meshes + `gl.drawElementsInstanced` (hard cap `1,024` instances per frame, per-instance
     camera-relative transform + material tint + enclosed/patina attribute).

### 3.5 Explicit Feature Exclusions (Non-Goals & Honest Tier)

The WebGL2 backend will **never** try to mirror the full M1.5 WebGPU stack. The following are
explicitly excluded from Option A:

- **Excluded visual passes**: Volumetric clouds & cloud shadows, cascaded shadow maps,
  screen-space contact shadows, GTAO, screen-space reflections (SSR), planar water
  reflections, water caustics, waterfall spray particles, TAA/temporal upscaling, RCAS,
  bloom, film grain, HDR extended output (`42-hdr-sky.md`), HTML-in-Canvas glass HUD
  (`66-html-in-canvas-glass-hud.md`), high-density instanced foliage/grass/trees, fauna
  flocks, atmospheric sunbeams, aurora/volcanic/sky-delighter passes, and underground cave
  raymarching.
- **Excluded debug/capture passes (v1)**: `shader-debug` (`probeShaderDebug` returns `null`),
  `captureForSidekick` / `captureSidekickBuild` (returns `null` gracefully so sidekick
  vision degrades cleanly without hanging). `captureFrame` (photo postcard export) may use
  `gl.readPixels` only when explicitly requested.
- **Quality selector behavior**: While on WebGL2, the Options quality selector displays
  `Compatibility 3D (WebGL2)` (locked low tier; switching desktop presets `medium`/`high`/`ultra`
  is disabled with an accessible explanation rather than silently ignored).

### 3.6 Shared Worlds, Storage, UI, Controls, Telemetry & Accessibility

- **Shared worlds (`/w/<ring>/...`) & world addresses (`/r/...`)**: 100% compatible.
  Multiplayer presence, chat, building sync, atlas discoveries, and ring-of-the-day work
  unchanged because they run on main/sim/transport.
- **Storage**: OPFS tile cache and IndexedDB saves (`48-keep-your-world.md`) are unchanged
  and fully interoperable when switching between a WebGL2 phone and a WebGPU desktop.
- **Controls & Audio**: Touch virtual stick + drag-to-look (`input-touch-and-drag-look`),
  keyboard/mouse, gamepad, and `@arcward/audio` work unchanged.
- **Honest UI badge & Accessibility (`30-accessibility.md`, `67-ui-house-style.md`)**:
  - When WebGL2 fallback is active, mount a compact, dismissible status pill
    (`Compatibility 3D`) using `--aw-*` tokens, `document.createElement` + `textContent`
    only (zero `innerHTML`), `>= 44×44 px` tap target, WCAG 2.2 AA contrast,
    `@media (forced-colors: active)`, and a one-time `aria-live="polite"` announcement
    explaining that reduced 3D graphics are active because WebGPU is unavailable.
  - Clicking the pill opens a short accessible disclosure explaining what is simplified and
    linking to `/help/webgpu.html`.
- **Telemetry & Privacy (`32-telemetry-privacy.md`)**:
  - Emit one `obs.event('render.backend', ...)` per boot:
    `{ backend: 'webgpu' | 'webgl2' | 'none', trigger, glVendorGroup, maxTextureSize, dpr, internalW, internalH }`.
  - **Privacy hard rule**: Map WebGL vendor/renderer strictly through a coarse allow-listed
    bucket (`arm | qualcomm | samsung | apple | intel | amd | nvidia | software | other`).
    **NEVER** send raw `WEBGL_debug_renderer_info` (`UNMASKED_VENDOR_WEBGL` /
    `UNMASKED_RENDERER_WEBGL`) strings over telemetry!

### 3.7 Performance, Memory & Bundle Budgets

| Metric | Budget (WebGL2 Mobile Tier) | How Measured |
| --- | --- | --- |
| **Target frame rate** | **30 fps** (`<= 33.3 ms` frame interval via `FramePacingController`) | `FrameIntervalMeter` + mobile bench |
| **Render worker CPU time** | `<= 6.0 ms` p95 per frame | `render.frame` histogram |
| **GPU frame time (real Android)** | `<= 16.0 ms` p95 at capped resolution | Real-device telemetry / Chrome trace |
| **Internal backing resolution** | DPR capped `<= 1.25`; pixel count capped `<= 518,400` (~`960×540` landscape / `540×960` portrait) | Unit test + `render.size` event |
| **Draw calls per frame** | `<= 80` total (`1` sky/arch + `<= 64` terrain + `<= 8` water + `<= 7` props/buildings) | Automated WebGL2 call-counter test |
| **GPU memory (VRAM estimate)** | `<= 32 MB` total (`~2.8 MB` terrain arrays + `~2 MB` overview + `~4 MB` meshes/instances + `~6 MB` swapchain/depth) | Built-in WebGL2 memory tracker |
| **WebGPU initial bundle delta** | **`0 B`** added to `boot-shell`, `render-boot`, `render-core-shared`, `render-shared` | Build manifest assertion in `apps/web` test |
| **WebGL2 lazy chunk size** | `<= 45 KiB` gzipped total for `@arcward/render-webgl2` + `render-webgl2-boot` | Vite build output size check |
| **First-frame time (warm cache)** | `<= 4,000 ms` on mid-tier Android | `first-frame` telemetry |

### 3.8 Reversible Feature Flag & Rollout Plan

- **Feature flag**: `?flags=webgl2-fallback` (`apps/web/src/flags/webgl2-fallback.ts`).
- **Explicit override**: `?renderer=webgl2` (forces WebGL2 even on WebGPU machines for
  testing/QA) and `?renderer=webgpu` (forces WebGPU-only with no auto-fallback).
- **Rollout gates**:
  1. **Decision gate (done 2026-12-20)**: Paul ratified Option A (`docs/decisions/2026-12-19-non-webgpu-mobile-fallback.md`).
  2. **Behind flag (Waves 61–64)**: Implement and merge behind `?flags=webgl2-fallback`
     (default OFF on `main`). WebGPU default behavior is 100% unchanged.
  3. **Real-hardware sign-off**: Verify on Paul's Samsung Android Chrome/159 device plus the
     matrix below, confirming `>= 30 fps`, `< 32 MB` VRAM, non-blank terrain/arch/water/buildings,
     and clean touch traversal.
  4. **Default-on fallback flip**: Separate small PR enabling auto-fallback by default when
     WebGPU is absent or `requestAdapter()` returns `null`.

### 3.9 Test Matrix & Mobile Hardware Evidence Plan

#### Automated (CI / Local `pnpm check`)

1. **Node unit tests (`packages/render-webgl2`, `packages/core`, `apps/web`)**:
   - `FrameUniforms` byte offset parity between `FRAME_UNIFORM_OFFSETS` and GLSL `std140` block.
   - Standard-Z WebGL2 camera projection (`NEAR_M = 0.25`, `FAR_M = 65_536`), frustum, and handedness parity with `@arcward/render`.
   - 64-slot LRU terrain tile pool eviction, upload budget throttling, and slope/material packing.
   - Context-loss (`webglcontextlost` / `webglcontextrestored`) resource re-creation state machine.
   - Fallback trigger matrix: `!navigator.gpu`, `requestAdapter() => null`, `requestAdapter()` rejects, `requestDevice()` rejects, post-context `device-lost`, and double failure (`webgl2` unavailable -> `#7282` help card).
   - Privacy scrubber test asserting raw `UNMASKED_RENDERER_WEBGL` strings never appear in `obs` events.
   - Bundle-isolation test verifying `0 B` of `@arcward/render-webgl2` is imported by `boot-shell` or `render-boot`.
2. **Chromium browser tests (Playwright / SwiftShader)**:
   - Boot `packages/render-webgl2` on an `OffscreenCanvas` in a worker under SwiftShader WebGL2: assert zero GL errors (`gl.getError() === 0`), draw call count `<= 80`, non-blank sky/arch + terrain + water + instanced building pixels, and clean `stopAsync()` disposal.
   - Boot `apps/web` with mocked `requestAdapter: () => Promise.resolve(null)` and `?flags=webgl2-fallback`: assert automatic switch to WebGL2, `firstFrame` resolves, `Compatibility 3D` badge mounts with WCAG AA attributes, and camera input moves the rendered scene.

#### Real Mobile Hardware Sign-Off Matrix (Required Before Default-On)

| Device / Browser Target | Expected WebGPU Status | Required WebGL2 Evidence |
| --- | --- | --- |
| Samsung Galaxy Android (Chrome 159, Exynos/Xclipse — Paul's repro device `#7279`) | `navigator.gpu` present, `requestAdapter()` returns `null` | Auto-falls back to WebGL2 without error screen; `>= 30 fps` walk/fly; curved arch + terrain + ocean + building visible; `render.backend` logged cleanly |
| Android 12+ Snapdragon/Adreno (Chrome stable) | WebGPU succeeds | `0 B` WebGL2 chunk fetched; `?renderer=webgl2` manual override renders cleanly at `>= 30 fps` |
| Android 11 or Mali/Exynos blocked device (Chrome / Samsung Internet) | WebGPU absent or `null` adapter | Auto-falls back to WebGL2; touch controls, audio, and shared world `/w/` link work |
| Android WebView (in-app browser) | Varies | Either WebGPU or WebGL2 boots; if `OffscreenCanvas` WebGL2 is unavailable, degrades cleanly to `#7282` help card + preview postcard |
| Desktop Chromium (`?renderer=webgl2`) | WebGPU available | Visual sanity check against WebGPU low tier; zero console/GL errors |

---

## 4. Implementation Wave Breakdown (Waves 61–64)

Each task is scoped for a single agent with non-overlapping `owns` so Waves 61–64 execute
cleanly once Paul ratifies Option A:

| Wave | Task ID | Package | Size | Critical Path | Depends On | Owns (Summary) |
| --- | --- | --- | --- | --- | --- | --- |
| 61 | `contract-webgl2-backend` | `packages/core` | S | Yes | — | `packages/core/src/render-backend/**`, additive `RenderInit` / `RenderToMain` fields in `packages/core/src/messages.ts` |
| 62 | `webgl2-backend-core` | `packages/render-webgl2` | M | Yes | `contract-webgl2-backend` | Package scaffold (`package.json`, `tsconfig.json`, `vitest.config.ts`) + `src/index.ts`, `src/worker.ts`, `src/context/**`, `src/frame/**` |
| 63 | `webgl2-terrain-sky` | `packages/render-webgl2` | M | Yes | `webgl2-backend-core` | `packages/render-webgl2/src/sky/**`, `packages/render-webgl2/src/terrain/**` |
| 63 | `webgl2-props-water` | `packages/render-webgl2` | M | No | `webgl2-backend-core` | `packages/render-webgl2/src/water/**`, `packages/render-webgl2/src/props/**` |
| 64 | `webgl2-web-fallback-wiring` | `apps/web` | M | Yes | `webgl2-terrain-sky`, `webgl2-props-water` | `apps/web/src/workers/render-webgl2-boot.ts`, `apps/web/src/webgl2-fallback/**`, `apps/web/src/flags/webgl2-fallback.ts`, wiring in `workers/render.ts`, `app.ts`, `dev/rolldown-chunks.ts` |

*(Waves 63's two tasks run in parallel once Wave 62 lands.)*
