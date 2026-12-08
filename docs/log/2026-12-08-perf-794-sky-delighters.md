# 2026-12-08 — Localize `SkyDelightersPass` to frustum-culled instanced quads (`Refs #794`)

- **Tool / model:** `[antigravity]` (`@render-taa`)
- **Branch:** `antigravity/perf-794-sky-delighters` (from `origin/main` `90017be`)
- **Scope:** `packages/render/src/sky-delighters/{bounds.ts,bounds.test.ts,delighters.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log (`0` edits outside `packages/render/src/sky-delighters/`).

## What changed

1. **`packages/render/src/sky-delighters/bounds.ts` + `bounds.test.ts`**
   - Added zero-allocation spherical-cap to clip/NDC bounding rectangle projection (`fillCameraFrustumBasis`, `projectConeNdcBounds`) using exact camera-space tangent-plane quadratic roots matching `frame/camera.ts` `viewProjection`, padded for sub-pixel TAA jitter and `2x2` derivative quads.
   - Strictly off-frustum or behind-camera delighters cull to `false` without drawing or launching a render pass.
2. **`packages/render/src/sky-delighters/delighters.wgsl` + `pass.ts`**
   - Replaced the monolithic fullscreen `draw(3)` triangle (which evaluated `archCoverage` plus up to 2 sister-ring, 4 meteor, 2 arch-storm, and 1 corona kernels per open-sky pixel across `1920x1080`) with a single instanced draw `draw(6, quadCount)` of tight frustum-projected quads (`<= 9` active visible quads) and viewport `setScissorRect` clipping (guarded when mock pass encoders omit `setScissorRect`).
   - Pre-transformed sister-ring centers and tangent axes into local coordinates on CPU, precomputed per-quad early-out bounds and `ortho` vectors on CPU, guarded `atan2(0, 0)` centers in `evalSisterQuad`/`evalCoronaQuad`, and skipped `archCoverage` completely for meteor and corona quads.
   - Skips `beginRenderPass` when `quadCount === 0` (daylight fast-path OR all active delighters off-frustum) and supports `ctx.sharedColorPass` (`hasDepth: true`) coalescing seamlessly.
   - Wrapped `init()` resource allocation in `try/catch { this.destroy(); throw err; }`.
3. **Tests**
   - `bounds.test.ts`: 3 unit tests covering forward-cone tightness, multi-aspect/pitch/yaw Monte Carlo enclosure, off-frustum culling, and non-finite fallback guards.
   - `pass.test.ts`: lifecycle, scissor clipping, off-frustum skip, and `ctx.sharedColorPass` coalescing tests.
   - `pass.browser.test.ts`: added off-frustum culling regression (`pitch = -pi/2 + 0.05` -> `lastDrawCalls === 0`, `sumRgb === 0`).

## Checks (post final edit)

- `pnpm --filter @arcward/render run lint`: **PASS** (`323 files`, `0 errors`)
- `pnpm --filter @arcward/render run typecheck`: **PASS**
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render exec vitest run --project node`: **PASS** (`83/83 files`, `496/496 tests` in `3.72 s`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-delighters/pass.browser.test.ts` (headless Chromium `apple · metal-3`): **PASS** (`1/1 file`, `2/2 tests` in `1.15 s`; `[sky-delighters] warm frame CPU median 0.080 ms`)

## Apple Metal 3 Measurements (`1920x1080`, `quality: 'high'`, 11 flags, `errors: []`)

| Scene | Before (`origin/main@5874776`) | After (`antigravity/perf-794-sky-delighters`) | Delta |
| --- | ---: | ---: | ---: |
| `under-the-plate-edge` (`great-dusk-climb`) | `1.524 / 2.140 ms` (`max 2.694`) | **`0.000 / 0.000 ms`** (`n=72`) | **`-100%`** |
| `ref-long-dusk` | `1.253 / 1.819 ms` (`max 1.986`) | `0.893 / 1.335 ms` (`max 1.706` pre-`sharedColorPass`) / `1.137 / 1.723 ms` (`n=65` standalone) | Remaining `~0.9–1.1 ms` is standalone `rgba16float` `loadOp:'load'` TBDR pass floor (`ColorPassCoalescer` in `renderer.ts` currently starts at `PASS_ORDER.water`) |
