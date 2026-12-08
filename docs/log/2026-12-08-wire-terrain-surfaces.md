# 2026-12-08 — Wire live `terrain-material.wgsl` (`@group(3)`) into `TerrainPass` behind `?flags=surfaces`

- **Tool / model:** Antigravity (`gemini-pro-next` / `auto`, worker `@render-post`)
- **Branch:** `antigravity/wire-terrain-surfaces-161` (branched from `origin/main` `5d263ef`)
- **Refs:** #152 (`render-hifi-integration`), #161 (`render-surface-materials`)

## What changed

Follow-up hook-binding wiring connecting `#161`'s colour-free hybrid terrain surface library (`createSurfaceLibrary`, `terrain-material.wgsl`, merged `c62e6e2`) into `TerrainPass` at its canonical `@group(3)` bind-group slot behind `?flags=surfaces` — keeping raw `packages/render/src/terrain/terrain.wgsl`, `packages/render/src/frame/renderer.ts`, `packages/core`, and `pnpm-lock.yaml` untouched:

- [`packages/render/src/terrain/pass.ts`](../../packages/render/src/terrain/pass.ts):
  - Composed `terrainMaterialWgsl(DEFAULT_SURFACE_BIND_GROUP)` (`@group(3)`) and small shared `classifyTerrainSurfaceId` / `terrainSurfaceMoisture` WGSL helpers inside `buildTerrainShaderWgsl()`, using explicit anchor checks (`TERRAIN_DETAIL_ANCHOR`, `TERRAIN_NORMAL_ANCHOR`) to skip M1 procedural `periodicNoiseGrad` when `surfaceMat.flags.x > 0.0`, capture `dpdx`/`dpdy` on `vec3(in.detailCoord, in.waterState.x)` in uniform fragment control flow, and evaluate `evaluateTerrainSurfaceGrad(...)` in both `fs` and `TERRAIN_PREPASS_WGSL`'s `fsPrepass`. When `surfaceMat.flags.x <= 0.0` (default / flag off), M1 pixels remain **bit-identical**.
  - Added an empty placeholder `GPUBindGroupLayout` / `GPUBindGroup` reserving `@group(2)` strictly for `AmbientResources` (`#158`, `PR #364`) so `@group(3)` matches the documented binding contract without renumbering.
  - Created `SurfaceLibrary` synchronously with `1×1` neutral placeholders during `init()` (zero network requests when disabled), acquiring `ShadowResources` before releasing any prior handle on re-init, binding groups `0..3` in `#drawGeometry()`, forwarding `ctx.quality` via `setQuality()`, lazily starting `startStreaming()` at most once per `SurfaceTier` (`1k` / `2k`) in `#prepareDraws()` only when enabled and `surfaceAutoStream !== false` (aborting in-flight streams when toggled off), exposing `surfaces`, `surfaceAutoStream`, `surfaceOptions`, `surfaceLibrary`, `setSurfacesEnabled(enabled)`, and `setSurfaceProvince(styleOrId)`, and destroying the library cleanly in `destroy()`.
- [`packages/render/src/surfaces/pass.ts`](../../packages/render/src/surfaces/pass.ts): tiny flag-gated activator pass (`export const flag = SURFACES_FLAG`, `order = PASS_ORDER.prepare = 20`) discovered by `discoverPasses()` whenever `?flags=surfaces` is set. Finds the active `TerrainPass` zero-alloc via `ctx.passes`, enables surfaces before both `prepass` (`150`) and `terrain` (`200`), guards `encode()` after `destroy()`, and disables surfaces cleanly on teardown (avoiding any edit to `renderer.ts` or `@arcward/core`).
- [`packages/render/src/terrain/surfaces-wiring.browser.test.ts`](../../packages/render/src/terrain/surfaces-wiring.browser.test.ts): verifies `@group(1)` `shadowU` and `@group(3)` `surfaceMat` composition, flag-gated discovery behind `?flags=surfaces` at `PASS_ORDER.prepare`, zero manifest fetches when disabled, visible province-tinted surface shading with `0` WebGPU validation errors when enabled, single fetch attempt per tier on 404 (no retry storm), bit-identical pixel restoration (`0` diffs) on `surfacesPass.destroy()`, and a single `2k` stream trigger when switching `low` → `high`.

## Separate follow-ups

- `AmbientResources` (`#158`, `PR #364`) will drop directly into the reserved `@group(2)` placeholder slot once `#158` merges.
- Static hosting / dev-middleware serving of the committed `84 MB` `assets/surfaces/` tree at `/assets/surfaces/` is tracked separately so `startStreaming()` downloads live `1k`/`2k` KTX2/PNG arrays in `apps/web` dev and preview (until wired, a single manifest 404 is logged cleanly via `obs.error` and terrain falls back smoothly to neutral province-tinted strata without retrying).

## Verified (`0` errors, `0` warnings)

- `pnpm exec biome check packages/render/src/terrain/pass.ts packages/render/src/terrain/surfaces-wiring.browser.test.ts packages/render/src/surfaces/pass.ts` — PASS (3 files).
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- Node Vitest `src/terrain/ src/frame/` — **13/13 files, 75/75 tests PASS (`421 ms`)**.
- Headless Apple Metal 3 WebGPU Vitest (`chromium-isolated`, **4/4 files, 26/26 tests PASS in `7.22 s`**):
  - `src/terrain/surfaces-wiring.browser.test.ts`: **2/2 PASS (`473 ms`)**
  - `src/shadows/lit-wiring.browser.test.ts`: **3/3 PASS (`500 ms`)**
  - `src/frame/hifi.browser.test.ts`: **4/4 PASS (`730 ms`)**
  - `src/terrain/pass.browser.test.ts`: **17/17 PASS (`5417 ms`; golden `8/9216`, seam `20/9216`, `terrainPass` CPU `0.225 ms`)**
