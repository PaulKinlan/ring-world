# Additive WebGL2 backend contract (`contract-webgl2-backend`, #7294)

## What changed

Implemented the Wave 61 additive `@arcward/core` contract specified by
`docs/tasks/contract-webgl2-backend.md` and `docs/design/78-non-webgpu-mobile-fallback.md`
(Option A ratified by Paul for `#7294`):

- Added `packages/core/src/render-backend/index.ts` and unit tests
  (`packages/core/src/render-backend/index.test.ts`):
  - `RenderBackendPreference` (`'auto' | 'webgpu' | 'webgl2'`)
  - `ActiveRenderBackend` (`'webgpu' | 'webgl2' | 'none'`)
  - `RenderFallbackReason` (closed privacy-safe 9-value union)
  - `WebGl2Budgets` mobile-tier constants (`targetFps: 30`, `maxDpr: 1.25`,
    `maxPixels: 518_400`, `maxDrawCalls: 80`, `maxVramMb: 32`, `maxTileSlots: 64`,
    `maxPropInstances: 1024`, `nearM: 0.25`, `farM: 65_536`)
  - Runtime guards `isRenderBackendPreference`, `isActiveRenderBackend`,
    `isRenderFallbackReason`, and strict query override parser `parseRendererOverride`
    (`?renderer=webgl2|webgpu`, rejecting absent or invalid strings with `null`)
  - All top-level declarations in `render-backend/index.ts` are side-effect-free (plain
    object literal + pure functions, no top-level `new Set` or `Object.freeze`) so unused
    exports tree-shake to 0 B from `apps/web`'s cold-boot `boot-shell` bundle.
- Updated `packages/core/src/messages.ts` and `packages/core/src/messages.test.ts` with
  strictly additive optional fields:
  - `RenderInit.backend?: RenderBackendPreference` (omitted defaults to `'webgpu'`)
  - `RenderToMain` (`'ready'`): `backend?: ActiveRenderBackend`,
    `fallbackReason?: RenderFallbackReason`
- Registered `RENDER_BACKEND_EVENT = 'render.backend'` in
  `packages/core/src/metric-names.ts`, reserved `'backend'` in `renderPhaseMetric`, and
  excluded it from `classifyMetric` so the telemetry event never collides with render CPU
  phase histograms (verified in `packages/core/src/metric-names.test.ts`).
- Re-exported `./render-backend/index.ts` from `packages/core/src/index.ts`.

## Verification

- Pure `@arcward/core` contract library with no runtime rendering or visible page effect yet
  (visible fallback wiring lands in Wave 64 `webgl2-web-fallback-wiring`).
- All existing consumers (`packages/render`, `apps/web`, and downstream workspace packages)
  compile and pass tests without modification.
- Ran `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` on the latest commit.
