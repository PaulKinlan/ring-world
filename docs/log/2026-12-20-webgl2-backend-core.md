# WebGL2 Mobile Fallback Wave 62: `@arcward/render-webgl2` core (`webgl2-backend-core`, #7294)

## What changed

Scaffolded and implemented the isolated sibling workspace package `@arcward/render-webgl2`
(layer 6, zero third-party rendering libraries, zero optional WebGL2 extensions) per
`docs/tasks/webgl2-backend-core.md` and `docs/design/78-non-webgpu-mobile-fallback.md`:

- **Package scaffold**: `packages/render-webgl2/package.json` (layer 6, single export
  `".": "./src/index.ts"`, `"sideEffects": false`, depending only on layers 0–5),
  `tsconfig.json`, `vitest.config.ts`, plus workspace-only importer entry in `pnpm-lock.yaml`
  (zero external npm dependencies added; Linux CI optional binaries untouched).
- **Isolated contract mirror**: `packages/render-webgl2/src/context/contract-mirror.ts`
  mirrors the Wave 61 additive `@arcward/core` types staged in PR `#7338` (`WebGl2Budgets`,
  `RENDER_BACKEND_EVENT`, `RenderBackendPreference`, `ActiveRenderBackend`,
  `RenderFallbackReason`) so this branch stays disjoint from `packages/core/**` until `#7338`
  merges.
- **Context & safety (`src/context/`)**:
  - `clampBackingResolution` (`dpr <= 1.25`, `pixels <= 518_400`, axes `<= maxTextureSize`)
  - `classifyGlVendorString` & `classifyGlVendorGroup` (privacy-safe 9-value allow-list; raw
    `UNMASKED_VENDOR_WEBGL` / `UNMASKED_RENDERER_WEBGL` strings never leave the helper or
    reach `obs`)
  - `compileShader` & `compileProgram` (explicit diagnostics + leak-free shader deletion on
    both success and link failure)
  - `WebGl2Context` (`WEBGL2_CONTEXT_ATTRIBUTES`, `FrameUniforms` 560-byte UBO at binding
    `0`, draw-call counter, VRAM tracker, and `webglcontextlost`/`webglcontextrestored`
    re-creation lifecycle)
- **Frame & camera (`src/frame/`)**:
  - `webgl2ViewProjection`, `webgl2Invert`, `webgl2Transform` (standard-Z NDC `[-1, 1]`,
    `nearM = 0.25`, `farM = 65_536`, clockwise front-face handedness matching
    `@arcward/render`)
  - `FRAME_UNIFORMS_GLSL` (`#version 300 es` `layout(std140)` block matching
    `@arcward/core` `FRAME_UNIFORM_OFFSETS` byte-for-byte, 560 bytes total) +
    `WebGl2UniformWriter`
  - `WebGl2Pass` interface (`name`, `order`, `init`, `resize`, `setRing`, `draw`,
    `onContextLost`, `onContextRestored`, `destroy`)
  - `WebGl2Renderer` (ordered pass execution, resolution clamping, one-shot `gl.readPixels`
    `captureOneShot()` with vertical flip, graceful `null` returns for unsupported
    `probeShaderDebug`/`captureForSidekick`/`captureSidekickBuild`)
- **Worker (`src/worker.ts`)**:
  - `startWebGl2RenderWorker(scope, hooks)` matching `@arcward/render`'s `WorkerScope`
    protocol, 30 fps mobile frame pacing, `ready` (`backend: 'webgl2'`) + `firstFrame`,
    privacy-safe `render.backend` telemetry event, and clean `stopAsync()`.

## Verification

- `CI=true pnpm install --frozen-lockfile` passed.
- `pnpm --filter @arcward/render-webgl2 typecheck` passed (0 errors).
- `pnpm --filter @arcward/render-webgl2 lint` passed (0 errors, 0 warnings).
- `pnpm --filter @arcward/render-webgl2 test:node` passed (4 files, 12 tests).
- `pnpm --filter @arcward/render-webgl2 test:browser` (Chromium / SwiftShader WebGL2)
  passed (1 file, 1 test in 124 ms): verified GLSL ES 3.00 `UNIFORM_BLOCK_DATA_SIZE === 560`
  and exact `UNIFORM_OFFSET` parity for all 20 `FrameUniforms` fields on real WebGL2,
  non-blank rendered pixels via `captureOneShot()`, `gl.getError() === 0`, and clean
  `stopAsync()` teardown.
- Pure worker/renderer library; visible page wiring happens in Wave 64
  `webgl2-web-fallback-wiring`.

## 2026-12-21: mirror removed

PR #7338 (the Wave 61 contract) is on `main`. Deleted `context/contract-mirror.ts`; every
file now imports `WebGl2Budgets`, `RENDER_BACKEND_EVENT` and `RenderFallbackReason` from
`@arcward/core`, and the worker uses core's `RenderInit` and `RenderToMain` directly (the
`backend` and `fallbackReason` fields are now part of them).

The new workspace package raises two live-repo counts in tool tests: the public benchmark
export now covers 20 packages (was 19) and the dependency inventory sees 30 workspace packages
(was 29). Both tests updated.
